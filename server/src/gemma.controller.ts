import { Body, Controller, Headers, HttpCode, HttpException, HttpStatus, Post } from "@nestjs/common";
import { GemmaService, type GemmaTask } from "./gemma.service";

/** Longest transcript we accept. A spelled-out transcript is far shorter than this. */
export const MAX_TEXT_CHARS = 2000;

const reject = (status: HttpStatus, error: string) => new HttpException({ error }, status);

/** Checks the parsed body. Returns the task and text, or throws a 400 with { error }. */
function readInput(body: unknown): { task: GemmaTask; text: string } {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw reject(HttpStatus.BAD_REQUEST, "Body must be a JSON object.");
  }
  const { task, text } = body as Record<string, unknown>;
  if (task !== "clean" && task !== "simplify") {
    throw reject(HttpStatus.BAD_REQUEST, 'task must be "clean" or "simplify".');
  }
  if (typeof text !== "string" || !text.trim()) {
    throw reject(HttpStatus.BAD_REQUEST, "text must be a non-empty string.");
  }
  if (text.length > MAX_TEXT_CHARS) {
    throw reject(HttpStatus.BAD_REQUEST, `text must be at most ${MAX_TEXT_CHARS} characters.`);
  }
  return { task, text };
}

@Controller("api")
export class GemmaController {
  constructor(private readonly gemma: GemmaService) {}

  /** POST /api/gemma with { task: "clean" | "simplify", text } answers { text }. */
  @Post("gemma")
  @HttpCode(HttpStatus.OK)
  async generate(@Headers("content-type") contentType: string | undefined, @Body() body: unknown) {
    // The JSON parser only reads application/json, so anything else would arrive empty.
    if (!contentType?.includes("application/json")) {
      throw reject(HttpStatus.UNSUPPORTED_MEDIA_TYPE, "Send Content-Type: application/json.");
    }
    const { task, text } = readInput(body);
    return { text: await this.gemma.run(task, text) };
  }
}
