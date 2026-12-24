import "reflect-metadata";
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Test } from "@nestjs/testing";
import type { NestExpressApplication } from "@nestjs/platform-express";
import request from "supertest";
import { MonthlyUsage } from "../src/tts.usage";

const realFetch = globalThis.fetch;
type Call = { url: string; key: string | null; body: { input: { text: string }; voice: { name: string; languageCode: string } } };
let calls: Call[] = [];
let reply: () => Promise<Response> = async () => new Response(JSON.stringify({ audioContent: Buffer.from("mp3-bytes").toString("base64") }));

const dir = mkdtempSync(join(tmpdir(), "tts-test-"));
const usageFile = join(dir, "usage.json");

describe("Natural voice", () => {
  let app: NestExpressApplication;

  before(async () => {
    process.env.TTS_USAGE_FILE = usageFile;
    process.env.TTS_MONTHLY_LIMIT = "60";
    globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      calls.push({ url: String(url), key: headers["x-goog-api-key"] ?? null, body: JSON.parse(String(init?.body)) });
      return reply();
    }) as typeof fetch;
    // Imported here so the service reads the settings above.
    const { AppModule } = await import("../src/app.module.js");
    const { configure } = await import("../src/setup.js");
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = configure(moduleRef.createNestApplication<NestExpressApplication>({ logger: false }));
    await app.init();
  });
  after(async () => {
    globalThis.fetch = realFetch;
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });
  beforeEach(() => {
    calls = [];
    process.env.GOOGLE_TTS_API_KEY = "test-key-not-real";
    delete process.env.TTS_VOICE;
    reply = async () => new Response(JSON.stringify({ audioContent: Buffer.from("mp3-bytes").toString("base64") }));
  });

  const post = (body: unknown) => request(app.getHttpServer()).post("/api/tts").send(body as object);

  it("speaks with a Chirp 3 HD voice and keeps the key in a header", async () => {
    const res = await post({ text: "Hello there", language: "en-US" });
    assert.equal(res.status, 200);
    assert.equal(res.headers["content-type"], "audio/mpeg");
    assert.equal(Buffer.from(res.body).toString(), "mp3-bytes");
    assert.equal(calls.length, 1);
    assert.equal(calls[0].key, "test-key-not-real");
    assert.ok(!calls[0].url.includes("test-key-not-real"));
    assert.equal(calls[0].body.voice.name, "en-US-Chirp3-HD-Kore");
  });

  it("does not count or fetch a text it has already spoken", async () => {
    const before = JSON.parse(readFileSync(usageFile, "utf8")).used as number;
    const res = await post({ text: "Hello there", language: "en-US" });
    assert.equal(res.status, 200);
    assert.equal(calls.length, 0);
    assert.equal(JSON.parse(readFileSync(usageFile, "utf8")).used, before);
  });

  it("uses Swahili (Kenya) for sw and the voice from TTS_VOICE", async () => {
    process.env.TTS_VOICE = "Leda";
    const res = await post({ text: "Habari", language: "sw" });
    assert.equal(res.status, 200);
    assert.equal(calls[0].body.voice.name, "sw-KE-Chirp3-HD-Leda");
    assert.equal(calls[0].body.voice.languageCode, "sw-KE");
  });

  it("stops at the monthly limit with a 429 the browser can recognise", async () => {
    // Limit is 60: 11 + 6 used so far, so 50 more characters does not fit.
    const res = await post({ text: "x".repeat(50) });
    assert.equal(res.status, 429);
    assert.equal(res.body.reason, "monthly-limit");
    assert.equal(calls.length, 0);
    const status = await request(app.getHttpServer()).get("/api/tts");
    assert.deepEqual(status.body, { available: true, remaining: 43 });
  });

  it("answers 503 with no key, 502 when Google fails, and 400 for bad input", async () => {
    delete process.env.GOOGLE_TTS_API_KEY;
    assert.equal((await post({ text: "hi" })).status, 503);
    process.env.GOOGLE_TTS_API_KEY = "test-key-not-real";
    reply = async () => new Response("nope", { status: 500 });
    assert.equal((await post({ text: "fail" })).status, 502);
    assert.equal((await post({ text: "" })).status, 400);
    assert.equal((await post({ text: "hi", language: "fr" })).status, 400);
    assert.equal((await post({ text: "hi", rate: 9 })).status, 400);
    assert.equal((await post({ text: "y".repeat(1001) })).status, 400);
  });

  it("refuses more than 20 requests a minute from one address", async () => {
    let last = 0;
    for (let i = 0; i < 25; i++) last = (await post({ text: "" })).status; // invalid ones are not counted
    assert.equal(last, 400);
    const statuses: number[] = [];
    for (let i = 0; i < 22; i++) statuses.push((await post({ text: "a" })).status);
    assert.ok(statuses.includes(429));
  });
});

describe("Monthly count", () => {
  it("starts again in a new month and survives a restart", () => {
    const file = join(dir, "month.json");
    const usage = new MonthlyUsage(file);
    assert.equal(usage.take(400, 1000, new Date("2026-12-31T23:00:00Z")), true);
    assert.equal(usage.take(700, 1000, new Date("2026-12-31T23:30:00Z")), false);
    assert.equal(new MonthlyUsage(file).count(new Date("2026-12-31T23:40:00Z")), 400);
    assert.equal(new MonthlyUsage(file).count(new Date("2027-01-01T00:10:00Z")), 0);
  });
});
