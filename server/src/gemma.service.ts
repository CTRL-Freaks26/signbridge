import { HttpException, HttpStatus, Injectable, Logger } from "@nestjs/common";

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
} as const;

export type GemmaTask = keyof typeof INSTRUCTIONS;

/** A letter the camera was unsure about: its place in the transcript (from 1) and its guesses. */
export type Unsure = { at: number; options: Array<{ letter: string; score: number }> };

const UNSURE_HELP = `Some letters were hard for the camera to read. Below, each line gives a position in the raw
transcript (counting characters from 1), then the letters the camera considered there, with how sure it was
(0 to 1). Use them to choose real words: keep the typed letter unless another listed letter makes a real word
that fits better. Never use a letter that is not typed or listed.`;

const DEFAULT_MODEL = "gemma-4-26b-a4b-it";
const GENERATE_URL = "https://generativelanguage.googleapis.com/v1beta/models";
/** Stop waiting a little before the browser gives up (10 s), so it still gets a clean answer. */
export const TIMEOUT_MS = 9_000;

type GemmaResponse = {
  candidates?: Array<{ content?: { parts?: Array<{ text?: string; thought?: boolean }> } }>;
};

const fail = (status: HttpStatus, error: string) => new HttpException({ error }, status);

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
  return `${INSTRUCTIONS[task]}\n\nRaw transcript:\n${text}`;
}

@Injectable()
export class GemmaService {
  private readonly logger = new Logger(GemmaService.name);

  /** Asks Gemma for one job. Throws an HttpException with { error } on any failure. */
  async run(task: GemmaTask, text: string, signs: string[] = [], unsure: Unsure[] = []): Promise<string> {
    // Read on every call, so a changed variable works after a restart and tests can set it.
    const apiKey = process.env.GEMMA_API_KEY?.trim();
    if (!apiKey) throw fail(HttpStatus.SERVICE_UNAVAILABLE, "Gemma is not configured on the server.");
    const model = (process.env.GEMMA_MODEL?.trim() || DEFAULT_MODEL).replace(/^models\//, "");

    let response: Response;
    try {
      response = await fetch(`${GENERATE_URL}/${encodeURIComponent(model)}:generateContent`, {
        method: "POST",
        // Header rather than ?key= so the key is never written into a URL or a log line.
        headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt(task, text, signs, unsure) }] }],
          // Gemma 4 "thinks" before answering and thinking tokens count against the limit
          // (a short answer needed ~1,700 in testing), so keep plenty of headroom.
          generationConfig: { temperature: 0.1, maxOutputTokens: 4096 },
        }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (err) {
      const timedOut = err instanceof DOMException && err.name === "TimeoutError";
      this.logger.warn(timedOut ? "Gemma request timed out." : "Gemma request errored.");
      throw timedOut
        ? fail(HttpStatus.GATEWAY_TIMEOUT, "Gemma took too long.")
        : fail(HttpStatus.BAD_GATEWAY, "Gemma request failed.");
    }

    if (!response.ok) {
      // Log the status only. Google's error text is not passed on to the browser.
      this.logger.warn(`Gemma request failed (${response.status}).`);
      throw fail(HttpStatus.BAD_GATEWAY, "Gemma request failed.");
    }

    const data = (await response.json().catch(() => ({}))) as GemmaResponse;
    const parts = data.candidates?.[0]?.content?.parts ?? [];
    // Skip the model's reasoning ("thought") parts; keep only the final answer.
    const answer = parts
      .filter((p) => !p.thought && p.text)
      .map((p) => p.text)
      .join("")
      .trim();
    if (!answer) throw fail(HttpStatus.BAD_GATEWAY, "Gemma returned no text.");
    return answer;
  }
}
