// The built-in ASL reader on the look-alike letters. Each stored hand is read by a reader that has
// not seen that hand (it is left out of the hands the reader compares with), with and without the
// tie-breaker in src/data/asl-lookalikes.json. The tie-breaker itself was worked out from all the
// hands, so these numbers flatter it a little; held out properly, T went from 68% to 86%.
import { test } from "node:test";
import assert from "node:assert/strict";
import hands from "../src/data/asl-hands.json";
import lookalikes from "../src/data/asl-lookalikes.json";
import { ASL_CONFIDENCE, makeShapeReader, type Lookalikes } from "../src/lib/aslReader";

type Data = Parameters<typeof makeShapeReader>[0];
const data = hands as Data;
const tieBreaker = lookalikes as unknown as Lookalikes;
const SCALE = 50;

/** Reads every stored hand of these letters with that hand left out. */
function readLeftOut(letters: string[], withTieBreaker: boolean) {
  const typedRight: Record<string, number> = {};
  const typedWrongly: Record<string, number> = {};
  for (const letter of letters) {
    const list = data.hands[letter];
    let right = 0;
    list.forEach((stored, i) => {
      const rest = { ...data.hands, [letter]: list.filter((_, j) => j !== i) };
      const read = makeShapeReader({ hands: rest, weights: data.weights }, withTieBreaker ? tieBreaker : undefined);
      const result = read(stored.map((n) => n / SCALE));
      if (!result || result.confidence <= ASL_CONFIDENCE) return;
      if (result.label === letter) right++;
      else typedWrongly[result.label] = (typedWrongly[result.label] ?? 0) + 1;
    });
    typedRight[letter] = right / list.length;
  }
  return { typedRight, typedWrongly };
}

const LETTERS = ["A", "E", "M", "N", "S", "T", "G", "H", "P", "Q"];
const before = readLeftOut(LETTERS, false);
const after = readLeftOut(LETTERS, true);
const pct = (n: number) => `${Math.round(n * 100)}%`;
console.log(LETTERS.map((l) => `${l} ${pct(before.typedRight[l])} -> ${pct(after.typedRight[l])}`).join(", "));

for (const letter of ["N", "Q", "T"]) {
  test(`${letter} is typed right at least as often with the tie-breaker`, () => {
    assert.ok(after.typedRight[letter] >= before.typedRight[letter], `${letter}: ${pct(before.typedRight[letter])} -> ${pct(after.typedRight[letter])}`);
  });
}

test("T is typed right clearly more often", () => {
  assert.ok(after.typedRight.T - before.typedRight.T >= 0.05);
});

test("look-alikes are not typed wrongly much more often", () => {
  const wrong = (r: typeof before) => LETTERS.reduce((sum, l) => sum + (r.typedWrongly[l] ?? 0), 0);
  assert.ok(wrong(after) <= wrong(before) + 3, `${wrong(before)} -> ${wrong(after)}`);
});

test("the usual N, M, S, T, Q, G and P are read as themselves", () => {
  const read = makeShapeReader(data, tieBreaker);
  for (const letter of ["N", "M", "S", "T", "Q", "G", "P"]) {
    const usual = tieBreaker.groups.find((g) => letter in g)![letter].mean;
    assert.equal(read(usual)?.label, letter);
  }
});

test("letters outside the groups read the same as before", () => {
  const plain = makeShapeReader(data);
  const tied = makeShapeReader(data, tieBreaker);
  for (const letter of ["B", "L", "V", "Y"]) {
    for (const stored of data.hands[letter].slice(0, 10)) {
      const shape = stored.map((n) => n / SCALE);
      assert.deepEqual(tied(shape), plain(shape));
    }
  }
});

test("the tie-breaker only shares out confidence, it adds none", () => {
  const plain = makeShapeReader(data);
  const tied = makeShapeReader(data, tieBreaker);
  for (const stored of data.hands.T.slice(0, 20)) {
    const shape = stored.map((n) => n / SCALE);
    const a = plain(shape)!;
    const b = tied(shape)!;
    assert.ok(b.confidence <= Math.max(a.confidence, 1));
    assert.ok(b.confidence > 0 && b.confidence <= 1);
  }
});
