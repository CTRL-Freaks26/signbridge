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
 * Every call fails open: with no server, no key on the server, a slow or failing API, or a
 * suspicious answer, the caller still gets usable text and never an exception.
 */

// Vite's ImportMetaEnv does not list our key, so cast instead of editing the shared declaration.
import type { Guess } from "../types";

const ROUTE = (import.meta.env as { VITE_GEMMA_API_URL?: string }).VITE_GEMMA_API_URL?.trim() || "/api/gemma";

// Measured: a call usually takes a few seconds but can stall or return a 500. Never let
// the UI wait longer than this. The server gives up at 9 s, so it can still answer cleanly.
const TIMEOUT_MS = 10_000;

/** The jobs the server knows. */
type GemmaTask = "clean" | "simplify" | "sign";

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

async function askGemma(task: GemmaTask, text: string, extra: Record<string, unknown>): Promise<string> {
  const response = await fetch(ROUTE, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ task, text, ...extra }),
    // Rejects if there is no answer in time, so a hung request cannot leave a button spinning.
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });

  const body = (await response.json().catch(() => ({}))) as { text?: unknown; error?: unknown };
  if (!response.ok || typeof body.text !== "string") {
    const detail = typeof body.error === "string" ? ` ${body.error}` : "";
    throw new Error(`Gemma server failed (${response.status}).${detail}`);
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

async function generate(
  task: GemmaTask,
  input: string,
  fallback: string,
  extra: Record<string, unknown> = {},
): Promise<string> {
  if (!input.trim() || input.length > MAX_TEXT_CHARS) return fallback;

  const cacheKey = `${task}\u0000${input}\u0000${JSON.stringify(extra)}`;
  const cached = cache.get(cacheKey);
  if (cached) return cached;

  try {
    const answer = await askGemma(task, input, extra);
    // Guard against a runaway or empty answer: a rewrite should never be much longer than the input.
    if (!answer || answer.length > input.length * 2 + 20) return fallback;
    cache.set(cacheKey, answer);
    return answer;
  } catch (err) {
    console.warn("SignBridge: Gemma call failed. Using the local fallback.", err);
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
 */
export function cleanTranscript(raw: string, guesses: ReadonlyArray<Guess[] | null> = []): Promise<string> {
  const unsure = unsureLetters(raw, guesses);
  return generate("clean", raw, formatLocally(raw), unsure.length > 0 ? { unsure } : {});
}

/** Short sentences that are easier to sign, same meaning. Falls back to the unchanged text. */
export function simplifyForSign(text: string): Promise<string> {
  return generate("simplify", text, text);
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
  return generate("sign", text, text, { signs: usable });
}
