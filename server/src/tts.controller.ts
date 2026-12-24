import { Body, Controller, Get, Header, Headers, HttpCode, HttpException, HttpStatus, Ip, Post, Res } from "@nestjs/common";
import type { Response } from "express";
import { LOCALES, TtsService, type SpeechLanguage } from "./tts.service";

/** Longest text spoken at once. The Speak button reads a transcript, which is short. */
export const MAX_SPEECH_CHARS = 1000;
/** Each address may ask this often per minute, so nobody can use up the month for everyone. */
export const PER_MINUTE = 20;

const reject = (status: HttpStatus, error: string) => new HttpException({ error }, status);

function readInput(body: unknown): { text: string; language: SpeechLanguage; rate: number } {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw reject(HttpStatus.BAD_REQUEST, "Body must be a JSON object.");
  }
  const { text, language = "en-US", rate = 1 } = body as Record<string, unknown>;
  if (typeof text !== "string" || !text.trim()) throw reject(HttpStatus.BAD_REQUEST, "text must be a non-empty string.");
  if (text.length > MAX_SPEECH_CHARS) {
    throw reject(HttpStatus.BAD_REQUEST, `text must be at most ${MAX_SPEECH_CHARS} characters.`);
  }
  if (typeof language !== "string" || !(language in LOCALES)) {
    throw reject(HttpStatus.BAD_REQUEST, `language must be one of ${Object.keys(LOCALES).join(", ")}.`);
  }
  if (typeof rate !== "number" || !(rate >= 0.5 && rate <= 2)) {
    throw reject(HttpStatus.BAD_REQUEST, "rate must be a number from 0.5 to 2.");
  }
  // One decimal is plenty, and it keeps the cache from filling with near-identical clips.
  return { text: text.trim(), language: language as SpeechLanguage, rate: Math.round(rate * 10) / 10 };
}

@Controller("api")
export class TtsController {
  private readonly recent = new Map<string, number[]>();

  constructor(private readonly tts: TtsService) {}

  private allow(ip: string): boolean {
    const now = Date.now();
    const times = (this.recent.get(ip) ?? []).filter((t) => now - t < 60_000);
    if (times.length >= PER_MINUTE) return false;
    times.push(now);
    this.recent.set(ip, times);
    if (this.recent.size > 5000) this.recent.clear(); // never grow without end
    return true;
  }

  /** Whether the natural voice can be used now, and how many characters are left this month. */
  @Get("tts")
  @Header("Cache-Control", "no-store")
  status() {
    const ready = Boolean(process.env.GOOGLE_TTS_API_KEY?.trim());
    const left = this.tts.remaining();
    return { available: ready && left > 0, remaining: left };
  }

  @Post("tts")
  @HttpCode(200)
  async speak(
    @Headers("content-type") contentType: string | undefined,
    @Body() body: unknown,
    @Ip() ip: string,
    @Res() res: Response,
  ) {
    if (!contentType?.toLowerCase().startsWith("application/json")) {
      throw reject(HttpStatus.UNSUPPORTED_MEDIA_TYPE, "Send JSON.");
    }
    const { text, language, rate } = readInput(body);
    if (!this.allow(ip)) throw reject(HttpStatus.TOO_MANY_REQUESTS, "Too many requests. Try again in a minute.");
    const audio = await this.tts.speak(text, language, rate);
    res.setHeader("Content-Type", "audio/mpeg");
    res.setHeader("Cache-Control", "private, max-age=86400");
    res.send(audio);
  }
}
