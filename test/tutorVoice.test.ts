// The tutor keeps to one voice: it waits for the natural voice instead of mixing in the device's.
import { test } from "node:test";
import assert from "node:assert/strict";
import { hush, say } from "../src/lib/tutor";

const spokenOnDevice: string[] = [];
const played: string[] = [];
let answer: (text: string) => Promise<Response> = async () => new Response("", { status: 503 });

// A pretend browser: device speech, an audio player that finishes at once, and the voice server.
Object.assign(globalThis, {
  window: { speechSynthesis: { speak: (u: { text: string }) => spokenOnDevice.push(u.text), cancel: () => {} } },
  SpeechSynthesisUtterance: class {
    lang = "";
    volume = 1;
    constructor(public text: string) {}
  },
  Audio: class {
    src = "";
    onended: (() => void) | null = null;
    onerror: (() => void) | null = null;
    play() {
      played.push(this.src);
      setTimeout(() => this.onended?.(), 5);
      return Promise.resolve();
    }
    pause() {}
  },
  fetch: async (_url: string, init: RequestInit) => answer(JSON.parse(String(init.body)).text),
});
URL.createObjectURL = (blob: Blob) => `clip:${(blob as Blob & { said?: string }).said}`;
const clip = (text: string, ms: number) =>
  new Promise<Response>((resolve) =>
    setTimeout(() => {
      const response = new Response(new Uint8Array(200), { headers: { "content-type": "audio/mpeg" } });
      const blob = response.blob;
      response.blob = async () => Object.assign(await blob.call(response), { said: text });
      resolve(response);
    }, ms),
  );
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("with the natural voice working, every tip waits for it, and the newest waiting tip plays next", async () => {
  answer = (text) => clip(text, 40); // slow, like Kokoro making a new phrase
  say("Bend your index finger more.");
  await pause(10);
  say("Open your middle finger a little."); // dropped: a newer tip comes before its turn
  say("Make the movement bigger, like hers.");
  await pause(150);
  assert.deepEqual(played, ["clip:Bend your index finger more.", "clip:Make the movement bigger, like hers."]);
  assert.deepEqual(spokenOnDevice, []);
});

test("when the natural voice is down, the device speaks, and keeps speaking for a while", async () => {
  hush();
  played.length = 0;
  answer = async () => new Response("", { status: 502 });
  say("Sign it higher, where she does.");
  await pause(20);
  answer = (text) => clip(text, 1); // even if it comes back at once, the device keeps the next tip
  say("Well done, you've got it.");
  await pause(20);
  assert.deepEqual(spokenOnDevice, ["Sign it higher, where she does.", "Well done, you've got it."]);
  assert.deepEqual(played, []);
});
