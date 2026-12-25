// Spelling help must say when it failed, never hand back unchanged text as if it were fixed.
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { fixSpelling, toSignOrder } from "../src/lib/gemma";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});
const reply = (status: number, body: string) => {
  globalThis.fetch = (async () => new Response(body, { status })) as typeof fetch;
};

test("a good answer comes back as text", async () => {
  reply(200, JSON.stringify({ text: "Hi my name is Brice." }));
  assert.deepEqual(await fixSpelling("HIMYNAMEISBRICE"), { text: "Hi my name is Brice." });
});

test("the server saying Gemma is busy is a busy failure", async () => {
  reply(503, JSON.stringify({ error: "Gemma is busy.", code: "busy" }));
  assert.deepEqual(await fixSpelling("BUSYONE"), { failed: "busy" });
});

test("a proxy's HTML error page is a failure, not text", async () => {
  reply(502, "<html><body>Bad gateway</body></html>");
  assert.deepEqual(await fixSpelling("PROXYONE"), { failed: "busy" });
  reply(500, "<html>oops</html>");
  assert.deepEqual(await fixSpelling("PROXYTWO"), { failed: "unavailable" });
});

test("no connection is a failure", async () => {
  globalThis.fetch = (async () => {
    throw new TypeError("Failed to fetch");
  }) as typeof fetch;
  assert.deepEqual(await fixSpelling("OFFLINE"), { failed: "unavailable" });
});

test("text over the limit is not sent", async () => {
  let sent = false;
  globalThis.fetch = (async () => {
    sent = true;
    return new Response("{}");
  }) as typeof fetch;
  assert.deepEqual(await fixSpelling("A".repeat(2001)), { failed: "too-long" });
  assert.equal(sent, false);
});

test("sign order still keeps your words quietly when Gemma fails", async () => {
  reply(503, JSON.stringify({ code: "busy" }));
  assert.equal(await toSignOrder("where is the shop", ["shop"]), "where is the shop");
});
