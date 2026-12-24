import { HttpException, HttpStatus, Injectable, Logger } from "@nestjs/common";
import { createHash } from "node:crypto";

/**
 * The natural voice: Kokoro, an open-source voice that runs on our own Dokploy server (for example
 * Dokploy's Kokoro template, which runs Kokoro-FastAPI). It is reached only on Dokploy's internal
 * network, so nobody outside can use it, and nothing leaves our server. Kokoro-FastAPI answers the
 * OpenAI-style POST /v1/audio/speech.
 *
 * KOKORO_URL is its address inside Dokploy. Without it, the server uses the Kokoro app in our own
 * SIGNBRIDGE project on Dokploy; KOKORO_URL=off turns the natural voice off.
 */
export const DEFAULT_KOKORO_URL = "http://signbridge-kokorotts-28ovc1-kokoro-tts-1:8880";
export const LANGUAGES = ["en-US", "en-GB", "sw"] as const;
export type SpeechLanguage = (typeof LANGUAGES)[number];
/** Kokoro's most natural voices: American and British English. It has no Swahili voice. */
const DEFAULT_VOICES: Record<SpeechLanguage, string | null> = { "en-US": "af_heart", "en-GB": "bf_emma", sw: null };
/** The server has one processor: a sentence takes a few seconds, so wait a while, but not for ever. */
export const TIMEOUT_MS = 20_000;
/** At most this many voices are made at once; a few more wait their turn, the rest get the device voice. */
export const AT_ONCE = 2;
export const MOST_WAITING = 6;

/** Audio kept in memory so repeats are instant: at most this many clips and this many bytes. */
const CACHE_CLIPS = 300;
const CACHE_BYTES = 30 * 1024 * 1024;

const fail = (status: HttpStatus, error: string) => new HttpException({ error }, status);

@Injectable()
export class TtsService {
  private readonly logger = new Logger(TtsService.name);
  private readonly cache = new Map<string, Buffer>();
  private cacheBytes = 0;
  /** The same text asked for twice at once is made once. */
  private readonly waiting = new Map<string, Promise<Buffer>>();
  private busy = 0;
  private readonly queue: Array<() => void> = [];

  /** Waits for a free turn. Throws when too many are already waiting. */
  private async turn(): Promise<void> {
    if (this.busy < AT_ONCE) {
      this.busy++;
      return;
    }
    if (this.queue.length >= MOST_WAITING) throw fail(HttpStatus.SERVICE_UNAVAILABLE, "The natural voice is busy.");
    // The one finishing hands its turn straight over, so busy stays the same.
    await new Promise<void>((resolve) => this.queue.push(resolve));
  }

  private done() {
    const next = this.queue.shift();
    if (next) next();
    else this.busy--;
  }

  /** The Kokoro address, without a trailing slash, or null when it is not set up. */
  url(): string | null {
    const setting = process.env.KOKORO_URL?.trim();
    if (setting?.toLowerCase() === "off") return null;
    const url = (setting || DEFAULT_KOKORO_URL).replace(/\/+$/, "");
    return /^https?:\/\//.test(url) ? url : null;
  }

  voiceFor(language: SpeechLanguage): string | null {
    const fromEnv = (language === "en-GB" ? process.env.KOKORO_VOICE_GB : language === "en-US" ? process.env.KOKORO_VOICE : "")?.trim();
    return fromEnv && /^[a-z]{2}_[a-z]+$/.test(fromEnv) ? fromEnv : DEFAULT_VOICES[language];
  }

  /** MP3 audio for the text. Throws an HttpException with { error } on any failure. */
  async speak(text: string, language: SpeechLanguage, rate: number): Promise<Buffer> {
    const url = this.url();
    if (!url) throw fail(HttpStatus.SERVICE_UNAVAILABLE, "The natural voice is not set up on the server.");
    const voice = this.voiceFor(language);
    if (!voice) throw fail(HttpStatus.SERVICE_UNAVAILABLE, "The natural voice does not speak this language yet.");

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
    const job = this.turn()
      .then(() => this.fetchAudio(url, text, voice, rate).finally(() => this.done()))
      .finally(() => this.waiting.delete(id));
    this.waiting.set(id, job);
    const audio = await job;
    this.remember(id, audio);
    return audio;
  }

  private async fetchAudio(url: string, text: string, voice: string, rate: number): Promise<Buffer> {
    let response: Response;
    try {
      response = await fetch(`${url}/v1/audio/speech`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: "kokoro", input: text, voice, response_format: "mp3", speed: rate, stream: false }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (err) {
      const timedOut = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
      throw fail(timedOut ? HttpStatus.GATEWAY_TIMEOUT : HttpStatus.BAD_GATEWAY, "The voice service did not answer.");
    }
    if (!response.ok) {
      this.logger.warn(`Kokoro answered ${response.status}`);
      throw fail(HttpStatus.BAD_GATEWAY, "The voice service failed.");
    }
    const audio = Buffer.from(await response.arrayBuffer());
    if (audio.length < 100) throw fail(HttpStatus.BAD_GATEWAY, "The voice service sent no audio.");
    return audio;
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
