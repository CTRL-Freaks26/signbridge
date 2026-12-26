import { HttpException, HttpStatus, Injectable, Logger, type OnApplicationBootstrap } from "@nestjs/common";

/** The jobs the app needs. The prompts stay here, so the key can't be used for anything else. */
export const INSTRUCTIONS = {
  clean: `You clean up raw transcripts produced by a sign-language fingerspelling recognizer.
The text often has no spaces, so split run-together letters into the most likely English words
(for example "HELLOWORLD" becomes "Hello World"). Also fix casing, punctuation, stray extra letters
and obvious misread letters (for example "thHELLOWORLD" becomes "Hello World").
Do not invent extra words or translate. Reply with ONLY the cleaned text.`,
  simplify:
    "Rewrite the text as short, simple sentences that are easy to sign. Keep the meaning. Return ONLY the rewritten text.",
  sign: `You turn English into the word order of a sign language, for a signing avatar.
Keep the meaning. Put time words first, then the topic, then what is said about it.
Leave out "a", "an", "the" and forms of "be" (is, are, am, was) unless the meaning needs them.
Put question words (what, where, who, when, why, how) at the end of a question. Use plain base forms of verbs.
Prefer words and phrases from the known signs, written exactly as they are listed, because the avatar can sign those.
Any other word that is needed stays a plain English word; it will be fingerspelled.
Do not add anything that is not in the meaning. Do not translate into another spoken language.
Reply with ONLY the rewritten words on one line, lowercase, separated by spaces, with no punctuation except a final question mark.`,
  coach: `You are a warm, upbeat sign-language tutor talking out loud to a learner who just tried a sign.
Below is what the app measured about that try. Reply with one or two short spoken sentences, 30 words at most:
first react to how it went in fresh, natural words, then, if it was not right yet, give the one fix that is
described, in plain words. If they have struggled for several tries, encourage them. If they got it after
struggling, celebrate that. Never invent a fix that is not described. No numbers, percentages, emoji, lists,
quotes or stage directions. Vary your wording; do not just say "That's it".
Reply with ONLY what to say.`,
} as const;

export type GemmaTask = keyof typeof INSTRUCTIONS;

/** A letter the camera was unsure about: its place in the transcript (from 1) and its guesses. */
export type Unsure = { at: number; options: Array<{ letter: string; score: number }> };

const UNSURE_HELP = `Some letters were hard for the camera to read. Below, each line gives a position in the raw
transcript (counting characters from 1), then the letters the camera considered there, with how sure it was
(0 to 1). Use them to choose real words: keep the typed letter unless another listed letter makes a real word
that fits better. Never use a letter that is not typed or listed.`;

const DEFAULT_MODEL = "gemma-4-26b-a4b-it";
/**
 * Tried in order when the main model is overloaded or slow (on Dec 26 Google answered 503 for both
 * Gemma 4 models for hours). Gemini Flash-Lite runs on other capacity, so it comes straight after. GEMMA_FALLBACK_MODEL overrides with a
 * comma-separated list; "off" turns backups off. Names the key cannot use are skipped once the
 * server has read the model list at start. (gemma-3-27b-it answered 404 for our key.)
 */
const DEFAULT_FALLBACK_MODELS = "gemini-flash-lite-latest,gemini-2.5-flash-lite";
/** The longest coaching line passed on; a longer answer is cut at a sentence end. */
const MAX_COACH_CHARS = 240;
const GENERATE_URL = "https://generativelanguage.googleapis.com/v1beta/models";
/** One try at Gemma waits at most this long. */
export const TIMEOUT_MS = 9_000;
/**
 * The main model (Gemma) gets this long before the backup is asked, so a busy Gemma costs a few
 * seconds, not the whole wait. GEMMA_FIRST_TIMEOUT_MS overrides.
 */
const FIRST_TIMEOUT_MS = 5_000;
/** All tries together stop here, a little before the browser gives up (23 s), so it still gets a clean answer. */
export const BUDGET_MS = 20_000;
/** Google answers these when Gemma is overloaded or briefly broken: worth another try. */
const TRY_AGAIN = new Set([429, 500, 502, 503, 504]);
const ATTEMPTS = 3;
/** Waits before the second and third try. GEMMA_RETRY_DELAY_MS overrides both (tests use 1). */
const DELAYS_MS = [700, 1_500];

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type GemmaResponse = {
  candidates?: Array<{ content?: { parts?: Array<{ text?: string; thought?: boolean }> } }>;
};

/**
 * Every failure answers 503 with JSON. Cloudflare swaps an origin 502 or 504 for its own HTML page,
 * which the app can't read, so those codes are not used. `code` tells the app what to say:
 * busy (Gemma overloaded or slow, try again soon) or unavailable (anything else).
 */
type FailCode = "busy" | "unavailable";
const fail = (code: FailCode, error: string) => new HttpException({ error, code }, HttpStatus.SERVICE_UNAVAILABLE);

/** A failed try: whether another try could help. */
class TryFailed extends Error {
  constructor(
    readonly retry: boolean,
    readonly why: string,
  ) {
    super(why);
  }
}

/** The whole request to Gemma: the job, then the text. For "sign", the signs the avatar knows. */
export function prompt(task: GemmaTask, text: string, signs: string[], unsure: Unsure[] = []): string {
  if (task === "sign") {
    const known = signs.length > 0 ? signs.join(", ") : "(none yet)";
    return `${INSTRUCTIONS.sign}\n\nKnown signs: ${known}\n\nEnglish:\n${text}`;
  }
  if (task === "clean" && unsure.length > 0) {
    const lines = unsure.map((u) => `${u.at}: ${u.options.map((o) => `${o.letter} ${o.score}`).join(", ")}`);
    return `${INSTRUCTIONS.clean}\n\n${UNSURE_HELP}\n${lines.join("\n")}\n\nRaw transcript:\n${text}`;
  }
  if (task === "coach") return `${INSTRUCTIONS.coach}\n\nWhat the app measured:\n${text}`;
  return `${INSTRUCTIONS[task]}\n\nRaw transcript:\n${text}`;
}

/** One spoken line: no quotes, marks or line breaks, and cut at a sentence end if it runs long. */
export function shortLine(answer: string): string {
  const flat = answer.replace(/[*_#`"“”]/g, "").replace(/\s+/g, " ").trim();
  if (flat.length <= MAX_COACH_CHARS) return flat;
  const cut = flat.slice(0, MAX_COACH_CHARS);
  const end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("? "));
  return end > 20 ? cut.slice(0, end + 1) : `${cut.slice(0, cut.lastIndexOf(" "))}.`;
}

@Injectable()
export class GemmaService implements OnApplicationBootstrap {
  private readonly logger = new Logger(GemmaService.name);
  /** Every model the key can use, once read at start; null until then (or if the list failed). */
  private available: Set<string> | null = null;

  /** At start, logs which Gemma and Flash-Lite models the key can use (names only), to choose backups. */
  onApplicationBootstrap() {
    const apiKey = process.env.GEMMA_API_KEY?.trim();
    if (!apiKey || process.env.NODE_ENV === "test") return;
    void fetch(`${GENERATE_URL}?pageSize=1000`, {
      headers: { "x-goog-api-key": apiKey },
      signal: AbortSignal.timeout(10_000),
    })
      .then(async (response) => {
        if (!response.ok) return this.logger.warn(`Could not list Gemma models (${response.status}).`);
        const data = (await response.json()) as { models?: Array<{ name?: string }> };
        const all = (data.models ?? []).map((m) => (m.name ?? "").replace(/^models\//, "")).filter(Boolean);
        if (all.length > 0) this.available = new Set(all);
        const names = all.filter((n) => n.startsWith("gemma") || n.includes("flash-lite"));
        this.logger.log(`Gemma and Flash-Lite models this key can use: ${names.join(", ") || "none"}.`);
      })
      .catch(() => this.logger.warn("Could not list Gemma models (no answer)."));
  }

  /**
   * Asks Gemma for one job, trying up to three times when Google says it is busy or does not answer
   * in time. Throws an HttpException (503 with { error, code }) on any failure.
   */
  async run(task: GemmaTask, text: string, signs: string[] = [], unsure: Unsure[] = []): Promise<string> {
    // Read on every call, so a changed variable works after a restart and tests can set it.
    const apiKey = process.env.GEMMA_API_KEY?.trim();
    if (!apiKey) throw fail("unavailable", "Gemma is not configured on the server.");
    const model = (process.env.GEMMA_MODEL?.trim() || DEFAULT_MODEL).replace(/^models\//, "");
    const fallbackSetting = process.env.GEMMA_FALLBACK_MODEL?.trim() || DEFAULT_FALLBACK_MODELS;
    const backups =
      fallbackSetting === "off"
        ? []
        : fallbackSetting
            .split(",")
            .map((name) => name.trim().replace(/^models\//, ""))
            .filter((name) => name && name !== model && (!this.available || this.available.has(name)));
    // One try each: the main model, then the backups in order, then the main model again if tries are left.
    const plan = [model, ...new Set(backups)].slice(0, ATTEMPTS);
    while (plan.length < ATTEMPTS) plan.push(model);
    const body = JSON.stringify({
      contents: [{ parts: [{ text: prompt(task, text, signs, unsure) }] }],
      // Gemma 4 "thinks" before answering and thinking tokens count against the limit
      // (a short answer needed ~1,700 in testing), so keep plenty of headroom.
      // Coaching should sound different each time, so it gets more freedom than the text jobs.
      generationConfig: { temperature: task === "coach" ? 0.9 : 0.1, maxOutputTokens: 4096 },
    });
    const delayOverride = Number(process.env.GEMMA_RETRY_DELAY_MS);
    const deadline = Date.now() + BUDGET_MS;

    let last = new TryFailed(true, "Gemma request failed.");
    for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
      const using = plan[attempt - 1];
      if (attempt > 1) {
        // Moving on to another model needs no pause; asking the same one again does.
        const sameModel = using === plan[attempt - 2];
        const wait = !sameModel ? 0 : Number.isFinite(delayOverride) && delayOverride >= 0 ? delayOverride : DELAYS_MS[attempt - 2];
        // Not enough time left for a wait and a useful try: stop now.
        if (Date.now() + wait + 1_000 > deadline) break;
        await sleep(wait);
      }
      const firstLimit = Number(process.env.GEMMA_FIRST_TIMEOUT_MS) || FIRST_TIMEOUT_MS;
      // Only the main model's first try is cut short, and only when a backup is there to take over.
      const limit = attempt === 1 && plan.some((m) => m !== model) ? firstLimit : TIMEOUT_MS;
      try {
        const answer = await this.once(using, apiKey, body, Math.min(limit, deadline - Date.now()));
        return task === "coach" ? shortLine(answer) : answer;
      } catch (err) {
        if (!(err instanceof TryFailed)) throw err;
        this.logger.warn(`Gemma try ${attempt} of ${ATTEMPTS} (${using}): ${err.why}`);
        if (using !== model) {
          // A backup that is missing or refused should not hide the main model's answer.
          if (err.retry) last = err;
          continue;
        }
        last = err;
        if (!err.retry) break;
      }
    }
    throw last.retry
      ? fail("busy", "Gemma is busy. Try again in a minute.")
      : fail("unavailable", "Gemma could not answer.");
  }

  /** One try. Throws TryFailed. */
  private async once(model: string, apiKey: string, body: string, timeoutMs: number): Promise<string> {
    let response: Response;
    try {
      response = await fetch(`${GENERATE_URL}/${encodeURIComponent(model)}:generateContent`, {
        method: "POST",
        // Header rather than ?key= so the key is never written into a URL or a log line.
        headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
        body,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      const timedOut = err instanceof DOMException && err.name === "TimeoutError";
      throw new TryFailed(true, timedOut ? "timed out." : "request errored.");
    }

    if (!response.ok) {
      // Log the status only. Google's error text is not passed on to the browser.
      throw new TryFailed(TRY_AGAIN.has(response.status), `failed (${response.status}).`);
    }

    const data = (await response.json().catch(() => ({}))) as GemmaResponse;
    const parts = data.candidates?.[0]?.content?.parts ?? [];
    // Skip the model's reasoning ("thought") parts; keep only the final answer.
    const answer = parts
      .filter((p) => !p.thought && p.text)
      .map((p) => p.text)
      .join("")
      .trim();
    if (!answer) throw new TryFailed(true, "returned no text.");
    return answer;
  }
}
