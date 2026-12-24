import { Body, Controller, Headers, HttpCode, HttpException, HttpStatus, Post } from "@nestjs/common";
import { GemmaService, type GemmaTask } from "./gemma.service";

/** Longest transcript we accept. A spelled-out transcript is far shorter than this. */
export const MAX_TEXT_CHARS = 2000;
/** The most known signs sent with a "sign" request, and the longest name of one. */
export const MAX_SIGNS = 500;
export const MAX_SIGN_CHARS = 40;

const reject = (status: HttpStatus, error: string) => new HttpException({ error }, status);

/** Checks the parsed body. Returns the task, text and signs, or throws a 400 with { error }. */
function readInput(body: unknown): { task: GemmaTask; text: string; signs: string[] } {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw reject(HttpStatus.BAD_REQUEST, "Body must be a JSON object.");
  }
  const { task, text, signs = [] } = body as Record<string, unknown>;
  if (task !== "clean" && task !== "simplify" && task !== "sign") {
    throw reject(HttpStatus.BAD_REQUEST, 'task must be "clean", "simplify" or "sign".');
  }
  if (typeof text !== "string" || !text.trim()) {
    throw reject(HttpStatus.BAD_REQUEST, "text must be a non-empty string.");
  }
  if (text.length > MAX_TEXT_CHARS) {
    throw reject(HttpStatus.BAD_REQUEST, `text must be at most ${MAX_TEXT_CHARS} characters.`);
  }
  // Sign names are words and short phrases: letters, digits, spaces, apostrophes and hyphens.
  const fine = (s: unknown) =>
    typeof s === "string" && s.length > 0 && s.length <= MAX_SIGN_CHARS && /^[\p{L}\p{N}' -]+$/u.test(s);
  if (!Array.isArray(signs) || signs.length > MAX_SIGNS || !signs.every(fine)) {
    throw reject(
      HttpStatus.BAD_REQUEST,
      `signs must be a list of at most ${MAX_SIGNS} words of up to ${MAX_SIGN_CHARS} characters.`,
    );
  }
  return { task, text, signs: task === "sign" ? (signs as string[]) : [] };
}

@Controller("api")
export class GemmaController {
  constructor(private readonly gemma: GemmaService) {}

  /** POST /api/gemma with { task: "clean" | "simplify" | "sign", text, signs? } answers { text }. */
  @Post("gemma")
  @HttpCode(HttpStatus.OK)
  async generate(@Headers("content-type") contentType: string | undefined, @Body() body: unknown) {
    // The JSON parser only reads application/json, so anything else would arrive empty.
    if (!contentType?.includes("application/json")) {
      throw reject(HttpStatus.UNSUPPORTED_MEDIA_TYPE, "Send Content-Type: application/json.");
    }
    const { task, text, signs } = readInput(body);
    return { text: await this.gemma.run(task, text, signs) };
  }
}
