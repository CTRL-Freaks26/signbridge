import { HttpException, HttpStatus, Injectable, Logger } from "@nestjs/common";

/** The jobs the app needs. The prompts stay here, so the key can't be used for anything else. */
export const INSTRUCTIONS = {
  clean: `You clean up raw transcripts produced by a sign-language fingerspelling recognizer.
The text often has no spaces, so split run-together letters into the most likely English words
(for example "HELLOWORLD" becomes "Hello World"). Also fix casing, punctuation, stray extra letters
and obvious misread letters (for example "thHELLOWORLD" becomes "Hello World").
Do not invent extra words or translate. Reply with ONLY the cleaned text.`,
  simplify:
    "Rewrite the text as short, simple sentences that are easy to sign. Keep the meaning. Return ONLY the rewritten text.",
} as const;

export type GemmaTask = keyof typeof INSTRUCTIONS;

const DEFAULT_MODEL = "gemma-4-26b-a4b-it";
const GENERATE_URL = "https://generativelanguage.googleapis.com/v1beta/models";
/** Stop waiting a little before the browser gives up (10 s), so it still gets a clean answer. */
export const TIMEOUT_MS = 9_000;

type GemmaResponse = {
  candidates?: Array<{ content?: { parts?: Array<{ text?: string; thought?: boolean }> } }>;
};

const fail = (status: HttpStatus, error: string) => new HttpException({ error }, status);

@Injectable()
export class GemmaService {
  private readonly logger = new Logger(GemmaService.name);

  /** Asks Gemma for one job. Throws an HttpException with { error } on any failure. */
  async run(task: GemmaTask, text: string): Promise<string> {
    // Read on every call, so a changed variable works after a restart and tests can set it.
    const apiKey = process.env.GEMMA_API_KEY?.trim();
    if (!apiKey) throw fail(HttpStatus.SERVICE_UNAVAILABLE, "Gemma is not configured on the server.");
    const model = (process.env.GEMMA_MODEL?.trim() || DEFAULT_MODEL).replace(/^models\//, "");

    let response: Response;
    try {
      response = await fetch(`${GENERATE_URL}/${encodeURIComponent(model)}:generateContent`, {
        method: "POST",
        // Header rather than ?key= so the key is never written into a URL or a log line.
        headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
        body: JSON.stringify({
          contents: [{ parts: [{ text: `${INSTRUCTIONS[task]}\n\nRaw transcript:\n${text}` }] }],
          // Gemma 4 "thinks" before answering and thinking tokens count against the limit
          // (a short answer needed ~1,700 in testing), so keep plenty of headroom.
          generationConfig: { temperature: 0.1, maxOutputTokens: 4096 },
        }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (err) {
      const timedOut = err instanceof DOMException && err.name === "TimeoutError";
      this.logger.warn(timedOut ? "Gemma request timed out." : "Gemma request errored.");
      throw timedOut
        ? fail(HttpStatus.GATEWAY_TIMEOUT, "Gemma took too long.")
        : fail(HttpStatus.BAD_GATEWAY, "Gemma request failed.");
    }

    if (!response.ok) {
      // Log the status only. Google's error text is not passed on to the browser.
      this.logger.warn(`Gemma request failed (${response.status}).`);
      throw fail(HttpStatus.BAD_GATEWAY, "Gemma request failed.");
    }

    const data = (await response.json().catch(() => ({}))) as GemmaResponse;
    const parts = data.candidates?.[0]?.content?.parts ?? [];
    // Skip the model's reasoning ("thought") parts; keep only the final answer.
    const answer = parts
      .filter((p) => !p.thought && p.text)
      .map((p) => p.text)
      .join("")
      .trim();
    if (!answer) throw fail(HttpStatus.BAD_GATEWAY, "Gemma returned no text.");
    return answer;
  }
}
