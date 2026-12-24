import "reflect-metadata";
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { Test } from "@nestjs/testing";
import type { NestExpressApplication } from "@nestjs/platform-express";
import request from "supertest";
import { AppModule } from "../src/app.module";
import { configure } from "../src/setup";

const realFetch = globalThis.fetch;
type Call = { url: string; body: { model: string; input: string; voice: string; response_format: string; speed: number } };
let calls: Call[] = [];
const mp3 = Buffer.alloc(400, 7);
let reply: () => Promise<Response> = async () => new Response(mp3, { headers: { "Content-Type": "audio/mpeg" } });

describe("Natural voice (Kokoro)", () => {
  let app: NestExpressApplication;

  before(async () => {
    globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
      calls.push({ url: String(url), body: JSON.parse(String(init?.body)) });
      return reply();
    }) as typeof fetch;
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = configure(moduleRef.createNestApplication<NestExpressApplication>({ logger: false }));
    await app.init();
  });
  after(async () => {
    globalThis.fetch = realFetch;
    await app.close();
  });
  beforeEach(() => {
    calls = [];
    process.env.KOKORO_URL = "http://signbridge-kokoro-test:8880/";
    delete process.env.KOKORO_VOICE;
    delete process.env.KOKORO_VOICE_GB;
    reply = async () => new Response(mp3, { headers: { "Content-Type": "audio/mpeg" } });
  });

  const post = (body: unknown) => request(app.getHttpServer()).post("/api/tts").send(body as object);

  it("asks Kokoro inside Dokploy for MP3 in the af_heart voice", async () => {
    const res = await post({ text: "Hello there", language: "en-US", rate: 1.2 });
    assert.equal(res.status, 200);
    assert.equal(res.headers["content-type"], "audio/mpeg");
    assert.equal(Buffer.from(res.body).length, 400);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "http://signbridge-kokoro-test:8880/v1/audio/speech");
    assert.deepEqual(calls[0].body, { model: "kokoro", input: "Hello there", voice: "af_heart", response_format: "mp3", speed: 1.2, stream: false } as unknown as Call["body"]);
  });

  it("serves a text it has already spoken from memory", async () => {
    const res = await post({ text: "Hello there", language: "en-US", rate: 1.2 });
    assert.equal(res.status, 200);
    assert.equal(calls.length, 0);
  });

  it("uses a British voice for en-GB and the voices set in the environment", async () => {
    await post({ text: "Cheers", language: "en-GB" });
    assert.equal(calls[0].body.voice, "bf_emma");
    process.env.KOKORO_VOICE = "af_bella";
    await post({ text: "Hi again", language: "en-US" });
    assert.equal(calls[1].body.voice, "af_bella");
  });

  it("answers 503 for Swahili and when Kokoro is not set up, so the device voice speaks", async () => {
    assert.equal((await post({ text: "Habari", language: "sw" })).status, 503);
    process.env.KOKORO_URL = "off";
    assert.equal((await post({ text: "hi" })).status, 503);
    const status = await request(app.getHttpServer()).get("/api/tts");
    assert.deepEqual(status.body, { available: false });
    assert.equal(calls.length, 0);
  });

  it("answers 502 when Kokoro fails or sends nothing, and 400 for bad input", async () => {
    reply = async () => new Response("nope", { status: 500 });
    assert.equal((await post({ text: "fail" })).status, 502);
    reply = async () => new Response("");
    assert.equal((await post({ text: "empty" })).status, 502);
    assert.equal((await post({ text: "" })).status, 400);
    assert.equal((await post({ text: "hi", language: "fr" })).status, 400);
    assert.equal((await post({ text: "hi", rate: 9 })).status, 400);
    assert.equal((await post({ text: "y".repeat(501) })).status, 400);
  });

  it("makes two voices at once, lets six wait their turn, and turns the rest away", async () => {
    let release: () => void = () => {};
    const held = new Promise<void>((r) => (release = r));
    let running = 0;
    let most = 0;
    reply = async () => {
      running++;
      most = Math.max(most, running);
      await held;
      running--;
      return new Response(mp3);
    };
    const server = app.getHttpServer();
    const asks = Array.from({ length: 8 }, (_, i) =>
      request(server).post("/api/tts").send({ text: `queued ${i}` }).then((r) => r.status),
    );
    await new Promise((r) => setTimeout(r, 100));
    const ninth = await post({ text: "one too many" });
    assert.equal(ninth.status, 503);
    release();
    assert.deepEqual(await Promise.all(asks), Array(8).fill(200));
    assert.equal(most, 2);
  });

  it("uses the Kokoro app in our Dokploy project when KOKORO_URL is not set", async () => {
    delete process.env.KOKORO_URL;
    await post({ text: "Default address" });
    assert.equal(calls[0].url, "http://signbridge-kokorotts-28ovc1-kokoro-tts-1:8880/v1/audio/speech");
  });

  it("refuses more than 20 requests a minute from one address", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 22; i++) statuses.push((await post({ text: `word ${i}` })).status);
    assert.ok(statuses.includes(429));
  });
});
