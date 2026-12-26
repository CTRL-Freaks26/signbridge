import { Body, Controller, Headers, HttpCode, HttpException, HttpStatus, Post } from "@nestjs/common";
import { GemmaService, type GemmaTask, type Unsure } from "./gemma.service";

/** Longest transcript we accept. A spelled-out transcript is far shorter than this. */
export const MAX_TEXT_CHARS = 2000;
/** The most known signs sent with a "sign" request, and the longest name of one. */
export const MAX_SIGNS = 500;
export const MAX_SIGN_CHARS = 40;
/** The most unsure letters sent with a "clean" request, and the most guesses for one. */
export const MAX_UNSURE = 100;
export const MAX_OPTIONS = 3;

const reject = (status: HttpStatus, error: string) => new HttpException({ error }, status);

/** Checks the parsed body. Returns the task, text and signs, or throws a 400 with { error }. */
function readInput(body: unknown): { task: GemmaTask; text: string; signs: string[]; unsure: Unsure[] } {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw reject(HttpStatus.BAD_REQUEST, "Body must be a JSON object.");
  }
  const { task, text, signs = [], unsure = [] } = body as Record<string, unknown>;
  if (task !== "clean" && task !== "simplify" && task !== "sign" && task !== "coach") {
    throw reject(HttpStatus.BAD_REQUEST, 'task must be "clean", "simplify", "sign" or "coach".');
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
  // Unsure letters: a place inside the text, and up to three single letters or digits with a score.
  const goodOption = (o: unknown) => {
    const { letter, score } = (o ?? {}) as Record<string, unknown>;
    return typeof letter === "string" && /^[A-Z0-9]$/.test(letter) && typeof score === "number" && score >= 0 && score <= 1;
  };
  const goodUnsure = (u: unknown) => {
    const { at, options } = (u ?? {}) as Record<string, unknown>;
    return (
      Number.isInteger(at) &&
      (at as number) >= 1 &&
      (at as number) <= text.length &&
      Array.isArray(options) &&
      options.length >= 1 &&
      options.length <= MAX_OPTIONS &&
      options.every(goodOption)
    );
  };
  if (!Array.isArray(unsure) || unsure.length > MAX_UNSURE || !unsure.every(goodUnsure)) {
    throw reject(
      HttpStatus.BAD_REQUEST,
      `unsure must be a list of at most ${MAX_UNSURE} places in the text, each with up to ${MAX_OPTIONS} letters and scores.`,
    );
  }
  return {
    task,
    text,
    signs: task === "sign" ? (signs as string[]) : [],
    unsure: task === "clean" ? (unsure as Unsure[]) : [],
  };
}

@Controller("api")
export class GemmaController {
  constructor(private readonly gemma: GemmaService) {}

  /** POST /api/gemma with { task: "clean" | "simplify" | "sign" | "coach", text, signs?, unsure? } answers { text }. */
  @Post("gemma")
  @HttpCode(HttpStatus.OK)
  async generate(@Headers("content-type") contentType: string | undefined, @Body() body: unknown) {
    // The JSON parser only reads application/json, so anything else would arrive empty.
    if (!contentType?.includes("application/json")) {
      throw reject(HttpStatus.UNSUPPORTED_MEDIA_TYPE, "Send Content-Type: application/json.");
    }
    const { task, text, signs, unsure } = readInput(body);
    return { text: await this.gemma.run(task, text, signs, unsure) };
  }
}
