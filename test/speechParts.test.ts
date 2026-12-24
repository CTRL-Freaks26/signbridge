// How the natural voice splits text, so the first part can play while the rest are made.
import { test } from "node:test";
import assert from "node:assert/strict";
import { speechParts } from "../src/lib/speechParts";

test("a short sentence stays whole", () => {
  assert.deepEqual(speechParts("I love you so much and wish you a merry christmas"), [
    "I love you so much and wish you a merry christmas",
  ]);
});

test("sentences become parts", () => {
  assert.deepEqual(speechParts("Hello there. How are you?  I am fine!"), ["Hello there.", "How are you?", "I am fine!"]);
});

test("a long sentence breaks at commas, never into tiny pieces", () => {
  const long =
    "one two three four five six seven eight nine ten, eleven twelve thirteen fourteen fifteen, sixteen seventeen eighteen nineteen twenty twentyone twentytwo";
  const parts = speechParts(long);
  assert.equal(parts.length, 2);
  assert.equal(parts.join(" "), long);
  assert.ok(parts.every((p) => p.split(" ").length >= 4));
});

test("nothing to say gives no parts", () => {
  assert.deepEqual(speechParts("   "), []);
});
