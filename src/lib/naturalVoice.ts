/**
 * The natural voice: Kokoro, an open-source voice running on our own server, reached through
 * server/ (POST /api/tts). The words never leave our server. Whenever it is busy, not set up or
 * fails, the app uses the device's voice instead.
 *
 * Where the server lives: VITE_TTS_API_URL at build time, or next to the Gemma route
 * (VITE_GEMMA_API_URL with /gemma swapped for /tts), or /api/tts on the same site.
 */
const env = import.meta.env as { VITE_TTS_API_URL?: string; VITE_GEMMA_API_URL?: string };
const ROUTE =
  env.VITE_TTS_API_URL?.trim() || env.VITE_GEMMA_API_URL?.trim().replace(/\/gemma\/?$/, "/tts") || "/api/tts";

// The voice server has one processor; a sentence can take a few seconds. The server gives up at 20 s.
const TIMEOUT_MS = 22_000;
/** Clips kept in this tab, so a repeat plays at once and costs nothing. */
const MOST_CLIPS = 30;

export type SpeechLanguage = "en-US" | "en-GB" | "sw";
export type NaturalResult = { audio: string } | { failed: "unavailable" };

const clips = new Map<string, string>();

/** An object URL of MP3 audio for the text, or why there is none. Never throws. */
export async function naturalSpeech(
  text: string,
  { language = "en-US", rate = 1, signal }: { language?: SpeechLanguage; rate?: number; signal?: AbortSignal } = {},
): Promise<NaturalResult> {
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
