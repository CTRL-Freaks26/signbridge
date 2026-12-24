import { HttpException, HttpStatus, Injectable, Logger } from "@nestjs/common";
import { createHash } from "node:crypto";
import { MonthlyUsage } from "./tts.usage";

/** Google's free tier for Chirp 3 HD voices is 1,000,000 characters a month; stop well before. */
export const DEFAULT_MONTHLY_LIMIT = 900_000;
/** The languages the app speaks, and the Google locale used for each. */
export const LOCALES = { "en-US": "en-US", "en-GB": "en-GB", sw: "sw-KE" } as const;
export type SpeechLanguage = keyof typeof LOCALES;
/** A Chirp 3 HD voice name; the same names exist in every language. */
const DEFAULT_VOICE = "Kore";
const SYNTHESIZE_URL = "https://texttospeech.googleapis.com/v1/text:synthesize";
export const TIMEOUT_MS = 9_000;

/** Audio kept in memory so repeats are free: at most this many clips and this many bytes. */
const CACHE_CLIPS = 300;
const CACHE_BYTES = 30 * 1024 * 1024;

const fail = (status: HttpStatus, error: string, extra: Record<string, unknown> = {}) =>
  new HttpException({ error, ...extra }, status);

@Injectable()
export class TtsService {
  private readonly logger = new Logger(TtsService.name);
  private readonly usage = new MonthlyUsage(
    process.env.TTS_USAGE_FILE === "" ? null : (process.env.TTS_USAGE_FILE ?? "data/tts-usage.json"),
  );
  private readonly cache = new Map<string, Buffer>();
  private cacheBytes = 0;
  /** The same text asked for twice at once is fetched and counted once. */
  private readonly waiting = new Map<string, Promise<Buffer>>();

  limit(): number {
    const fromEnv = Number(process.env.TTS_MONTHLY_LIMIT);
    // Never above Google's free million, whatever the setting says.
    return Number.isFinite(fromEnv) && fromEnv > 0 ? Math.min(fromEnv, 1_000_000) : DEFAULT_MONTHLY_LIMIT;
  }

  voiceName(language: SpeechLanguage): string {
    const voice = (process.env.TTS_VOICE ?? "").trim();
    return `${LOCALES[language]}-Chirp3-HD-${/^[A-Za-z]+$/.test(voice) ? voice : DEFAULT_VOICE}`;
  }

  /** What is left this month, for the browser to show. */
  remaining(): number {
    return Math.max(0, this.limit() - this.usage.count());
  }

  /** MP3 audio for the text. Throws an HttpException with { error } on any failure. */
  async speak(text: string, language: SpeechLanguage, rate: number): Promise<Buffer> {
    const key = process.env.GOOGLE_TTS_API_KEY?.trim();
    if (!key) throw fail(HttpStatus.SERVICE_UNAVAILABLE, "The natural voice is not set up on the server.");

    const voice = this.voiceName(language);
    const id = createHash("sha256").update(`${voice}|${rate}|${text}`).digest("hex");
    const cached = this.cache.get(id);
    if (cached) {
      // Move to the newest end, so the clips used most stay longest.
      this.cache.delete(id);
      this.cache.set(id, cached);
      return cached;
    }
    const already = this.waiting.get(id);
    if (already) return already;

    // Count before sending: Google bills the characters whether or not we use the answer.
    if (!this.usage.take(text.length, this.limit())) {
      throw fail(HttpStatus.TOO_MANY_REQUESTS, "The natural voice has reached this month's limit.", { reason: "monthly-limit" });
    }
    const job = this.fetchAudio(key, text, language, voice, rate).finally(() => this.waiting.delete(id));
    this.waiting.set(id, job);
    const audio = await job;
    this.remember(id, audio);
    return audio;
  }

  private async fetchAudio(key: string, text: string, language: SpeechLanguage, voice: string, rate: number) {
    let response: Response;
    try {
      response = await fetch(SYNTHESIZE_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": key },
        body: JSON.stringify({
          input: { text },
          voice: { languageCode: LOCALES[language], name: voice },
          audioConfig: { audioEncoding: "MP3", speakingRate: rate },
        }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (err) {
      const timedOut = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
      throw fail(timedOut ? HttpStatus.GATEWAY_TIMEOUT : HttpStatus.BAD_GATEWAY, "The voice service did not answer.");
    }
    if (!response.ok) {
      // Log the status only: Google's error text can echo request details.
      this.logger.warn(`Text-to-Speech answered ${response.status}`);
      throw fail(HttpStatus.BAD_GATEWAY, "The voice service failed.");
    }
    const data = (await response.json().catch(() => null)) as { audioContent?: unknown } | null;
    if (typeof data?.audioContent !== "string" || !data.audioContent) {
      throw fail(HttpStatus.BAD_GATEWAY, "The voice service sent no audio.");
    }
    return Buffer.from(data.audioContent, "base64");
  }

  private remember(id: string, audio: Buffer) {
    if (audio.length > CACHE_BYTES / 10) return;
    this.cache.set(id, audio);
    this.cacheBytes += audio.length;
    for (const [oldId, old] of this.cache) {
      if (this.cache.size <= CACHE_CLIPS && this.cacheBytes <= CACHE_BYTES) break;
      this.cache.delete(oldId);
      this.cacheBytes -= old.length;
    }
  }
}
