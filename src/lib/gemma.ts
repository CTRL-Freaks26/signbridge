/**
 * Gemma text cleanup for SignBridge.
 *
 * The browser never sees the API key. It calls our own server (server/, a NestJS app), which holds
 * the key in its GEMMA_API_KEY variable and talks to Google. The prompts live on the server too;
 * the browser only says which job it wants.
 *
 * Where the server lives: VITE_GEMMA_API_URL at build time (for example
 * https://api.example.com/api/gemma), or /api/gemma on the same site when it is not set.
 *
 * Sign order fails open: with no server, a slow or failing API, or a suspicious answer, the caller
 * gets the unchanged text. Spelling help says when it failed (fixSpelling), so the app can tell the
 * user instead of showing unchanged text as if it were fixed.
 */

// Vite's ImportMetaEnv does not list our key, so cast instead of editing the shared declaration.
import type { Guess } from "../types";

const ROUTE = (import.meta.env as { VITE_GEMMA_API_URL?: string }).VITE_GEMMA_API_URL?.trim() || "/api/gemma";

// Measured: a call usually takes a few seconds but can stall or say it is overloaded. The server
// tries Gemma up to three times within 20 s, so wait a little longer than that for its answer.
const TIMEOUT_MS = 23_000;

/** Why spelling help gave no answer. */
export type GemmaFailure = "busy" | "unavailable" | "too-long";

/** A failed call to our server, with what the app should tell the user. */
class GemmaError extends Error {
  constructor(readonly reason: GemmaFailure) {
    super(`Gemma: ${reason}`);
  }
}

/** The jobs the server knows. */
type GemmaTask = "clean" | "simplify" | "sign" | "coach";

/**
 * Local fallback: normalize spacing and sentence casing without changing the words or
 * guessing at sign-language grammar. Not an AI translation.
 */
export function formatLocally(raw: string): string {
  const text = raw.replace(/\s+/g, " ").trim().replace(/\s+([,;:.!?])/g, "$1");
  if (!text) return "";

  const formatted = text.toLocaleLowerCase().replace(
    /(^|[.!?]\s+)([a-z])/g,
    (_match, boundary: string, letter: string) => `${boundary}${letter.toUpperCase()}`,
  );

  return /[.!?]$/.test(formatted) ? formatted : `${formatted}.`;
}

/** One call to our server. Returns the model's answer text; throws on any failure. */
/** A letter the camera was unsure about: its place in the text (from 1) and its guesses. */
type Unsure = { at: number; options: Array<{ letter: string; score: number }> };

async function askGemma(
  task: GemmaTask,
  text: string,
  extra: Record<string, unknown>,
  waitMs = TIMEOUT_MS,
): Promise<string> {
  let response: Response;
  try {
    response = await fetch(ROUTE, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ task, text, ...extra }),
      // Rejects if there is no answer in time, so a hung request cannot leave a button spinning.
      signal: AbortSignal.timeout(waitMs),
    });
  } catch (err) {
    // Timed out, offline, or the server could not be reached.
    const timedOut = err instanceof DOMException && err.name === "TimeoutError";
    throw new GemmaError(timedOut ? "busy" : "unavailable");
  }

  // A proxy's error page is HTML, not JSON: treat it like any other failure.
  const body = (await response.json().catch(() => ({}))) as { text?: unknown; code?: unknown };
  if (!response.ok || typeof body.text !== "string") {
    const busy = body.code === "busy" || [429, 502, 504].includes(response.status);
    throw new GemmaError(busy ? "busy" : "unavailable");
  }
  return body.text.trim();
}

/** Must match the limits in server/src/gemma.controller.ts: longer text is not sent. */
const MAX_TEXT_CHARS = 2000;
const MAX_SIGNS = 500;
const MAX_SIGN_CHARS = 40;
const MAX_UNSURE = 100;
/** A letter counts as unsure when its best guess is below this, or a runner-up is above RUNNER_UP. */
const SURE = 0.85;
const RUNNER_UP = 0.1;

// Same input -> same answer, so repeated clicks do not spend API calls.
const cache = new Map<string, string>();

/** Asks the server for one job. Throws GemmaError when there is no usable answer. */
async function generate(task: GemmaTask, input: string, extra: Record<string, unknown> = {}): Promise<string> {
  if (!input.trim()) throw new GemmaError("unavailable");
  if (input.length > MAX_TEXT_CHARS) throw new GemmaError("too-long");

  const cacheKey = `${task}\u0000${input}\u0000${JSON.stringify(extra)}`;
  const cached = cache.get(cacheKey);
  if (cached) return cached;

  const answer = await askGemma(task, input, extra);
  // Guard against a runaway or empty answer: a rewrite should never be much longer than the input.
  if (!answer || answer.length > input.length * 2 + 20) throw new GemmaError("unavailable");
  cache.set(cacheKey, answer);
  return answer;
}

/** For jobs that quietly keep the user's words when Gemma fails. */
async function generateOr(task: GemmaTask, input: string, fallback: string, extra: Record<string, unknown> = {}) {
  try {
    return await generate(task, input, extra);
  } catch (err) {
    console.warn(`SignBridge: Gemma ${task} failed. Keeping the text as it is.`, err);
    return fallback;
  }
}

/**
 * The letters worth a second look: where the camera was not sure, or another letter came close.
 * Only plain letters and digits; the server takes no more than MAX_UNSURE of them.
 */
export function unsureLetters(raw: string, guesses: ReadonlyArray<Guess[] | null>): Unsure[] {
  const out: Unsure[] = [];
  for (let i = 0; i < raw.length && out.length < MAX_UNSURE; i++) {
    const options = (guesses[i] ?? [])
      .filter((g) => /^[A-Z0-9]$/.test(g.label) && Number.isFinite(g.confidence))
      .slice(0, 3)
      .map((g) => ({ letter: g.label, score: Math.round(Math.min(Math.max(g.confidence, 0), 1) * 100) / 100 }));
    if (options.length < 2) continue;
    if (options[0].score >= SURE && options[1].score <= RUNNER_UP) continue;
    out.push({ at: i + 1, options });
  }
  return out;
}

/**
 * Fix spacing and spelling from the sign recognizer. `guesses` (one entry per character of `raw`)
 * gives the letters the camera also considered, so Gemma can pick real words from look-alikes.
 * Says why when there is no answer, so the app can tell the user and leave the text as it is.
 */
export async function fixSpelling(
  raw: string,
  guesses: ReadonlyArray<Guess[] | null> = [],
): Promise<{ text: string } | { failed: GemmaFailure }> {
  const unsure = unsureLetters(raw, guesses);
  try {
    return { text: await generate("clean", raw, unsure.length > 0 ? { unsure } : {}) };
  } catch (err) {
    console.warn("SignBridge: spelling help failed.", err);
    return { failed: err instanceof GemmaError ? err.reason : "unavailable" };
  }
}

/** Short sentences that are easier to sign, same meaning. Falls back to the unchanged text. */
export function simplifyForSign(text: string): Promise<string> {
  return generateOr("simplify", text, text);
}

/**
 * The sentence in the word order of a sign language, preferring the signs the avatar knows
 * (`signs`, their names as findSigns lists them). Falls back to the unchanged text.
 */
export function toSignOrder(text: string, signs: string[]): Promise<string> {
  // The server takes plain words and short phrases only, and a limited number of them.
  const usable = signs
    .filter((s) => s.length > 0 && s.length <= MAX_SIGN_CHARS && /^[\p{L}\p{N}' -]+$/u.test(s))
    .slice(0, MAX_SIGNS);
  return generateOr("sign", text, text, { signs: usable });
}

/** The tutor waits this long for a fresh line; after that it says its own, so the learner is not kept waiting. */
const COACH_WAIT_MS = 9_000;

/**
 * A fresh spoken line from Gemma about the learner's last try, described in `note` (see
 * coachNote in tutor.ts). Null when Gemma is slow, busy or gives something unusable, and the
 * tutor's own line is used. Not cached: the point is that it sounds different each time.
 */
export async function coachLine(note: string): Promise<string | null> {
  try {
    const line = (await askGemma("coach", note.slice(0, MAX_TEXT_CHARS), {}, COACH_WAIT_MS)).replace(/\s+/g, " ");
    // A spoken line is a sentence or two of words; anything else is not passed on.
    if (line.length < 2 || line.length > 300 || /[<>{}\[\]]|https?:/i.test(line)) return null;
    return line;
  } catch (err) {
    console.warn("SignBridge: the tutor's AI line did not come in time. Using its own.", err);
    return null;
  }
}
