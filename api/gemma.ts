/**
 * Server route for Gemma: POST /api/gemma with { task: "clean" | "simplify", text }.
 *
 * Runs on Vercel as a serverless function, so the API key stays on the server. Set it in the
 * Vercel project as GEMMA_API_KEY (no VITE_ prefix, so Vite never puts it in the browser bundle).
 * GEMMA_MODEL is optional.
 *
 * The prompts live here too, not in the browser. That way the route only does the two jobs the
 * app needs, and nobody can use it as a free general-purpose Gemma endpoint with their own prompt.
 *
 * Local development: `pnpm dev` does not serve this folder. Run `vercel dev` to try it locally;
 * without it the app falls back to local formatting, as it always has.
 */

const DEFAULT_MODEL = "gemma-4-26b-a4b-it";
const GENERATE_URL = "https://generativelanguage.googleapis.com/v1beta/models";

/** Longest transcript we accept. A spelled-out transcript is far shorter than this. */
const MAX_TEXT_CHARS = 2000;
/** Largest request body in bytes, checked before parsing the JSON. */
const MAX_BODY_BYTES = 8 * 1024;
/** Stop waiting for Gemma a little before the browser gives up (10 s), so it gets a clean error. */
const TIMEOUT_MS = 9_000;

const INSTRUCTIONS = {
  clean: `You clean up raw transcripts produced by a sign-language fingerspelling recognizer.
The text often has no spaces, so split run-together letters into the most likely English words
(for example "HELLOWORLD" becomes "Hello World"). Also fix casing, punctuation, stray extra letters
and obvious misread letters (for example "thHELLOWORLD" becomes "Hello World").
Do not invent extra words or translate. Reply with ONLY the cleaned text.`,
  simplify:
    "Rewrite the text as short, simple sentences that are easy to sign. Keep the meaning. Return ONLY the rewritten text.",
} as const;

type Task = keyof typeof INSTRUCTIONS;

type GemmaResponse = {
  candidates?: Array<{ content?: { parts?: Array<{ text?: string; thought?: boolean }> } }>;
};

const json = (status: number, body: Record<string, string>) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });

/** Checks the request body. Returns the task and text, or an error message for the caller. */
function readInput(raw: string): { task: Task; text: string } | string {
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return "Body must be JSON.";
  }
  if (typeof body !== "object" || body === null) return "Body must be a JSON object.";
  const { task, text } = body as Record<string, unknown>;
  if (task !== "clean" && task !== "simplify") return 'task must be "clean" or "simplify".';
  if (typeof text !== "string" || !text.trim()) return "text must be a non-empty string.";
  if (text.length > MAX_TEXT_CHARS) return `text must be at most ${MAX_TEXT_CHARS} characters.`;
  return { task, text };
}

export async function POST(request: Request): Promise<Response> {
  const apiKey = process.env.GEMMA_API_KEY?.trim();
  if (!apiKey) return json(503, { error: "Gemma is not configured on the server." });
  const model = (process.env.GEMMA_MODEL?.trim() || DEFAULT_MODEL).replace(/^models\//, "");

  if (!request.headers.get("content-type")?.includes("application/json")) {
    return json(415, { error: "Send Content-Type: application/json." });
  }
  const declared = Number(request.headers.get("content-length") ?? 0);
  if (declared > MAX_BODY_BYTES) return json(413, { error: "Request is too large." });

  const raw = await request.text();
  // The header can be missing or wrong, so measure what actually arrived as well.
  if (new TextEncoder().encode(raw).length > MAX_BODY_BYTES) {
    return json(413, { error: "Request is too large." });
  }

  const input = readInput(raw);
  if (typeof input === "string") return json(400, { error: input });

  try {
    const response = await fetch(`${GENERATE_URL}/${encodeURIComponent(model)}:generateContent`, {
      method: "POST",
      // Header rather than ?key= so the key is not written into any URL or log line.
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({
        contents: [{ parts: [{ text: `${INSTRUCTIONS[input.task]}\n\nRaw transcript:\n${input.text}` }] }],
        // Gemma 4 "thinks" before answering and thinking tokens count against the limit
        // (a short answer needed ~1,700 in testing), so keep plenty of headroom.
        generationConfig: { temperature: 0.1, maxOutputTokens: 4096 },
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });

    if (!response.ok) {
      // Log the status only. Google's error text is not passed to the browser.
      console.warn(`Gemma request failed (${response.status}).`);
      return json(502, { error: "Gemma request failed." });
    }

    const data = (await response.json()) as GemmaResponse;
    const parts = data.candidates?.[0]?.content?.parts ?? [];
    // Skip the model's reasoning ("thought") parts; keep only the final answer.
    const text = parts
      .filter((p) => !p.thought && p.text)
      .map((p) => p.text)
      .join("")
      .trim();
    if (!text) return json(502, { error: "Gemma returned no text." });
    return json(200, { text });
  } catch (err) {
    const timedOut = err instanceof DOMException && err.name === "TimeoutError";
    console.warn(timedOut ? "Gemma request timed out." : "Gemma request errored.");
    return json(timedOut ? 504 : 502, { error: timedOut ? "Gemma took too long." : "Gemma request failed." });
  }
}
