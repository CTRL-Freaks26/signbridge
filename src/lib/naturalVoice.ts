/**
 * The natural voice: Google's Chirp 3 HD voices, through our own server (server/, POST /api/tts),
 * so the key never reaches the browser. The server counts characters each month and stops before
 * Google's free tier runs out; then, or whenever anything fails, the app uses the device's voice.
 *
 * Where the server lives: VITE_TTS_API_URL at build time, or next to the Gemma route
 * (VITE_GEMMA_API_URL with /gemma swapped for /tts), or /api/tts on the same site.
 */
const env = import.meta.env as { VITE_TTS_API_URL?: string; VITE_GEMMA_API_URL?: string };
const ROUTE =
  env.VITE_TTS_API_URL?.trim() || env.VITE_GEMMA_API_URL?.trim().replace(/\/gemma\/?$/, "/tts") || "/api/tts";

const TIMEOUT_MS = 10_000;
/** Clips kept in this tab, so a repeat plays at once and costs nothing. */
const MOST_CLIPS = 30;

export type SpeechLanguage = "en-US" | "en-GB" | "sw";
export type NaturalResult = { audio: string } | { failed: "monthly-limit" | "unavailable" };

const clips = new Map<string, string>();
/** After the server says the month is used up, stop asking until the page is opened again. */
let restingUntilReload = false;

export const isResting = () => restingUntilReload;

/** An object URL of MP3 audio for the text, or why there is none. Never throws. */
export async function naturalSpeech(
  text: string,
  { language = "en-US", rate = 1, signal }: { language?: SpeechLanguage; rate?: number; signal?: AbortSignal } = {},
): Promise<NaturalResult> {
  if (restingUntilReload) return { failed: "monthly-limit" };
  const key = `${language}|${rate}|${text}`;
  const known = clips.get(key);
  if (known) return { audio: known };
  // Give up when the caller stops it or after the timeout, whichever comes first.
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), TIMEOUT_MS);
  const forward = () => stop.abort();
  signal?.addEventListener("abort", forward);
  try {
    const response = await fetch(ROUTE, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text, language, rate }),
      signal: stop.signal,
    });
    if (response.status === 429) {
      const body = (await response.json().catch(() => ({}))) as { reason?: string };
      if (body.reason === "monthly-limit") {
        restingUntilReload = true;
        return { failed: "monthly-limit" };
      }
      return { failed: "unavailable" };
    }
    if (!response.ok || !response.headers.get("content-type")?.includes("audio")) return { failed: "unavailable" };
    const audio = URL.createObjectURL(await response.blob());
    clips.set(key, audio);
    if (clips.size > MOST_CLIPS) {
      const [oldest, url] = clips.entries().next().value!;
      clips.delete(oldest);
      URL.revokeObjectURL(url);
    }
    return { audio };
  } catch {
    return { failed: "unavailable" };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", forward);
  }
}
