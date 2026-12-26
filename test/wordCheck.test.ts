// The Learn word check marks the learner against the hands the avatar shows, not the raw recording.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { Vec3 } from "../src/lib/avatar/aslPoses";
import type { ClipFrame, SignClip } from "../src/lib/avatar/signClip";
import { compareSteps, stepsFromCamera, stepsFromClip, type Picture } from "../src/lib/wordCheck";
import type { Landmark } from "../src/types";

/** 21 hand points around the wrist, palm to the camera, fingers up. Curl 0 is open, 1 a fist. */
function handPoints(curl: number): Vec3[] {
  const pts: Vec3[] = [[0, 0, 0]];
  // Thumb: out to the side.
  for (let j = 1; j <= 4; j++) pts.push([0.025 + 0.012 * j, 0.015 * j, 0.01 * curl * j]);
  // Four fingers from the knuckles; a curled finger folds towards the camera and down.
  [0.025, 0.008, -0.009, -0.025].forEach((x) => {
    pts.push([x, 0.085, 0]);
    let y = 0.085;
    let z = 0;
    for (let j = 1; j <= 3; j++) {
      const angle = (curl * Math.PI * 0.55 * j) / 1.5;
      y += 0.025 * Math.cos(angle);
      z += 0.025 * Math.sin(angle);
      pts.push([x, y, z]);
    }
  });
  return pts;
}

const shoulders: Vec3[] = [[0.18, 0, 0], [-0.18, 0, 0], [0.25, -0.25, 0.05], [-0.25, -0.25, 0.05]];

type HandPlan = { curl: number; wrist: (k: number) => Vec3 } | null;
/** A sign of `n` frames: raise, the sign itself, lower. `drop` loses hands in some frames. */
function clip(left: HandPlan, right: HandPlan, drop: (side: "left" | "right", i: number) => boolean = () => false): SignClip {
  const n = 40;
  const rest = (side: number): Vec3 => [0.2 * side, -0.55, 0.1];
  const frames: ClipFrame[] = [];
  for (let i = 0; i < n; i++) {
    // 0-7 rest and raise, 8-31 the sign, 32-39 lower and rest.
    const k = Math.min(Math.max((i - 8) / 23, 0), 1);
    const up = i < 4 || i > 35 ? 0 : i < 8 ? (i - 4) / 4 : i > 31 ? (35 - i) / 4 : 1;
    const place = (plan: HandPlan, side: number): Vec3 => {
      const r = rest(side);
      if (!plan) return r;
      const w = plan.wrist(k);
      return [r[0] + (w[0] - r[0]) * up, r[1] + (w[1] - r[1]) * up, r[2] + (w[2] - r[2]) * up];
    };
    const lw = place(left, 1);
    const rw = place(right, -1);
    const raised = up > 0.5;
    frames.push({
      t: i / 15,
      body: [...shoulders, lw, rw],
      left: left && raised && !drop("left", i) ? handPoints(left.curl).map(([x, y, z]) => [-x, y, z]) : null,
      right: right && raised && !drop("right", i) ? handPoints(right.curl) : null,
    });
  }
  return { version: 1, language: "asl", word: "test", frames };
}

/**
 * What the Learn camera sees of the same movement (not mirrored, so their left is on its right).
 * `withShoulders` adds the shoulders, as the body model reports them; `move` shifts the hands
 * on the body (metres) and `size` makes the person bigger or smaller.
 */
function camera(source: SignClip, { withShoulders = false, move = [0, 0] as [number, number], size = 1 } = {}): Picture[] {
  const s = 0.6 * size;
  const toImage = (wrist: Vec3, p: Vec3): Landmark => ({
    x: 0.5 + s * (wrist[0] + move[0] + p[0]),
    y: 0.5 - s * (wrist[1] + move[1] + p[1]),
    z: -s * p[2],
  });
  const shoulder = (p: Vec3) => ({ x: 0.5 + s * p[0], y: -(0.5 - s * p[1]) });
  return source.frames
    .filter((_, i) => i >= 6 && i <= 33)
    .map((f) => ({
      aspect: 1,
      hands: [
        ...(f.left ? [f.left.map((p) => toImage(f.body[4], p))] : []),
        ...(f.right ? [f.right.map((p) => toImage(f.body[5], p))] : []),
      ],
      shoulders: withShoulders ? { left: shoulder(f.body[0]), right: shoulder(f.body[1]) } : null,
    }));
}

const sweep = (from: Vec3, to: Vec3) => (k: number): Vec3 => [
  from[0] + (to[0] - from[0]) * k,
  from[1] + (to[1] - from[1]) * k,
  from[2] + (to[2] - from[2]) * k,
];

const score = (reference: SignClip, attempt: SignClip) =>
  compareSteps(stepsFromClip(reference), stepsFromCamera(camera(attempt)))!;

test("a faithful copy of the sign passes", () => {
  const sign = clip(null, { curl: 0, wrist: sweep([-0.1, -0.1, 0.2], [-0.25, 0.1, 0.2]) });
  const result = score(sign, sign);
  assert.ok(result.ok && result.score >= 90, `score ${result.score}`);
});

test("a copy with another hand shape fails", () => {
  const sign = clip(null, { curl: 0, wrist: sweep([-0.1, -0.1, 0.2], [-0.25, 0.1, 0.2]) });
  const fist = clip(null, { curl: 1, wrist: sweep([-0.1, -0.1, 0.2], [-0.25, 0.1, 0.2]) });
  assert.equal(score(sign, fist).ok, false);
});

test("the tracker losing a hand in the recording does not count against a copy of the avatar", () => {
  const left: HandPlan = { curl: 1, wrist: sweep([0.12, -0.05, 0.2], [0.05, 0.1, 0.2]) };
  const right: HandPlan = { curl: 0, wrist: sweep([-0.12, -0.05, 0.2], [-0.05, 0.1, 0.2]) };
  // The left hand vanishes for a third of the sign in the recording; the avatar fills that in.
  const recorded = clip(left, right, (side, i) => side === "left" && i >= 14 && i <= 22);
  const copy = clip(left, right);
  const result = score(recorded, copy);
  assert.ok(result.ok && result.score >= 90, `score ${result.score}`);
});

test("a stray detection of the other hand does not make a one-handed sign two-handed", () => {
  const right: HandPlan = { curl: 0, wrist: sweep([-0.1, -0.1, 0.2], [-0.25, 0.1, 0.2]) };
  const fake: HandPlan = { curl: 0.5, wrist: () => [0.2, 0, 0.2] };
  // The left hand shows up for two frames only: a false detection, which the avatar ignores.
  const recorded = clip(fake, right, (side, i) => side === "left" && i !== 15 && i !== 16);
  const copy = clip(null, right);
  const result = score(recorded, copy);
  assert.ok(result.ok && result.score >= 90, `score ${result.score}`);
});

test("the same sign with the other hand leading still passes, for left-handed signers", () => {
  const sign = clip(null, { curl: 0, wrist: sweep([-0.1, -0.1, 0.2], [-0.25, 0.1, 0.2]) });
  const leftHanded = clip({ curl: 0, wrist: sweep([0.1, -0.1, 0.2], [0.25, 0.1, 0.2]) }, null);
  assert.equal(score(sign, leftHanded).ok, true);
});

const atChin = clip(null, { curl: 0, wrist: sweep([-0.05, 0.2, 0.2], [-0.15, 0.25, 0.2]) });
const withBody = (reference: SignClip, attempt: SignClip, options: Parameters<typeof camera>[1]) =>
  compareSteps(stepsFromClip(reference), stepsFromCamera(camera(attempt, options)))!;

test("with the shoulders in view, a faithful copy passes and where is checked", () => {
  const result = withBody(atChin, atChin, { withShoulders: true });
  assert.ok(result.ok && result.score >= 90, `score ${result.score}`);
  assert.equal(result.placeChecked, true);
});

test("the same sign made at the chest instead of the chin fails, and says to sign higher", () => {
  const result = withBody(atChin, atChin, { withShoulders: true, move: [0, -0.35] });
  assert.equal(result.ok, false, `score ${result.score}`);
  assert.equal(result.weaker, "place");
  assert.equal(result.placeOff, "lower");
});

test("without the shoulders, where is not checked, as before", () => {
  const result = withBody(atChin, atChin, { move: [0, -0.35] });
  assert.equal(result.placeChecked, false);
  assert.equal(result.ok, true);
});

test("a bigger or smaller person in the camera still passes", () => {
  for (const size of [0.7, 1.4]) {
    const result = withBody(atChin, atChin, { withShoulders: true, size });
    assert.ok(result.ok, `size ${size}: score ${result.score}`);
  }
});

test("a little off where she signs still passes", () => {
  const result = withBody(atChin, atChin, { withShoulders: true, move: [0.03, -0.06] });
  assert.ok(result.ok, `score ${result.score}`);
});

// ---- The tutor's tips ----
import { wordFeedback, wordTip } from "../src/lib/tutor";

const path = sweep([-0.1, -0.1, 0.2], [-0.25, 0.1, 0.2]);

test("tutor: fingers more bent than hers are told to open", () => {
  const result = score(clip(null, { curl: 0, wrist: path }), clip(null, { curl: 0.7, wrist: path }));
  assert.equal(result.weaker, "shape");
  assert.match(wordTip(result), /^(Straighten|Open) /);
});

test("tutor: fingers more open than hers are told to bend", () => {
  const result = score(clip(null, { curl: 1, wrist: path }), clip(null, { curl: 0.2, wrist: path }));
  assert.equal(result.weaker, "shape");
  assert.match(wordTip(result), /^Bend .* more$/);
});

test("tutor: a movement much smaller than hers is told to be bigger", () => {
  const small = sweep([-0.1, -0.1, 0.2], [-0.13, -0.06, 0.2]);
  const result = score(clip(null, { curl: 0, wrist: path }), clip(null, { curl: 0, wrist: small }));
  assert.equal(result.weaker, "path");
  assert.equal(wordTip(result), "Make the movement bigger, like hers");
});

test("tutor: signing lower than her is told to sign higher", () => {
  const result = withBody(atChin, atChin, { withShoulders: true, move: [0, -0.35] });
  assert.equal(wordTip(result), "Sign it higher, where she does");
});

test("tutor: says no score out loud, so its phrases repeat, and gives no tip in a test", () => {
  const miss = withBody(atChin, atChin, { withShoulders: true, move: [0, -0.35] });
  const practice = wordFeedback(miss, false);
  assert.match(practice.shown, /^\d+% match\. Sign it higher/);
  assert.doesNotMatch(practice.spoken, /\d/);
  const test = wordFeedback(miss, true);
  assert.doesNotMatch(test.shown + test.spoken, /higher/);
  const pass = wordFeedback(withBody(atChin, atChin, { withShoulders: true }), false);
  assert.doesNotMatch(pass.spoken, /\d/);
});
