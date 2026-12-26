/**
 * Checks a learner's hand against how each letter looks to the camera, part by part, so the app
 * can say what to change and not only "wrong".
 *
 * The comparison is with readings of real hands (see handReadings.ts), not with the avatar's ideal
 * joint angles: the tracker sees every folded finger as less folded than it is.
 */
import type { Landmark } from "../types";

/** For every number `readShape` returns: the usual value, and how much good hands differ. */
export type Reading = { usual: number[]; spread: number[] };
export type Readings = Record<string, Reading>;

type P3 = [number, number, number];
const sub = (a: P3, b: P3): P3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: P3, b: P3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: P3, b: P3): P3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const length = (a: P3) => Math.hypot(...a) + 1e-9;
const unit = (a: P3): P3 => [a[0] / length(a), a[1] / length(a), a[2] / length(a)];
const deg = (radians: number) => (radians * 180) / Math.PI;
const between = (a: P3, b: P3) => deg(Math.acos(Math.min(1, Math.max(-1, dot(unit(a), unit(b))))));

/** MediaPipe's numbers: wrist, thumb tip, and the knuckle of each finger with its tip 3 further on. */
const WRIST = 0;
const THUMB_TIP = 4;
const KNUCKLES = [5, 9, 13, 17];

/** The hand's own axes: along the palm, out of the palm, and towards the thumb. */
function axes(p: P3[]) {
  const along = unit(sub(p[9], p[WRIST]));
  const out = unit(cross(sub(p[5], p[17]), along));
  return { along, out, side: cross(along, out) };
}

const toPoints = (hand: Landmark[], aspect: number): P3[] =>
  // The picture has y down and z away from the camera.
  hand.map((q): P3 => [q.x * aspect, -q.y, -q.z * aspect]);

/**
 * Fingers fold towards the palm. If they seem to fold backwards, this is a left hand. Safer than
 * the tracker's own label, which assumes a mirrored picture.
 */
function foldsBackwards(p: P3[]): boolean {
  const { out } = axes(p);
  const fold =
    KNUCKLES.reduce((sum, k) => sum + dot(sub(p[k + 3], p[k]), out), 0) + dot(sub(p[THUMB_TIP], p[2]), out);
  return fold <= 0;
}
export const isLeftHand = (hand: Landmark[], aspect: number) => foldsBackwards(toPoints(hand, aspect));

/** How far each finger is bent in all, in degrees, from index to little. */
export function jointBends(hand: Landmark[], aspect: number): number[] {
  const p = toPoints(hand, aspect);
  const { along } = axes(p);
  return KNUCKLES.map(
    (k) => between(along, sub(p[k + 1], p[k])) + between(sub(p[k + 1], p[k]), sub(p[k + 2], p[k + 1])),
  );
}

/**
 * One hand as 20 numbers that do not depend on where it is, how large it is, or whether it is the
 * left or the right one. `aspect` is the width of the picture divided by its height.
 *
 *  0-7   for each finger: bend of the knuckle, bend of the middle joint
 *  8-10  thumb tip, from the index knuckle
 *  11    index and middle tips apart (negative: crossed)
 *  12-13 thumb tip to index tip, thumb tip to middle tip
 *  14-16 where the hand points; 17-19 where the palm faces. +x the learner's left (of a right
 *        hand), +y up, +z to the camera
 */
export function readShape(hand: Landmark[], aspect: number): number[] {
  let p = toPoints(hand, aspect);
  if (foldsBackwards(p)) p = p.map(([x, y, z]): P3 => [-x, y, z]);

  const { along, out, side } = axes(p);
  const palm = length(sub(p[9], p[WRIST]));
  const local = (v: P3): P3 => [dot(v, along), dot(v, out), dot(v, side)];
  const shape: number[] = [];
  for (const k of KNUCKLES) {
    const bone = sub(p[k + 1], p[k]);
    const [a, o, s] = local(bone);
    shape.push(deg(Math.atan2(o, Math.hypot(a, s) * (a >= 0 ? 1 : -1))) / 40);
    shape.push(between(bone, sub(p[k + 2], p[k + 1])) / 40);
  }
  shape.push(...local(sub(p[THUMB_TIP], p[5])).map((n) => (n / palm) * 2.2));
  shape.push((local(sub(p[8], p[12]))[2] / palm) * 3);
  for (const tip of [8, 12]) shape.push((length(sub(p[THUMB_TIP], p[tip])) / palm) * 1.5);
  shape.push(...along.map((n) => n * 1.4), ...out);
  return shape;
}

/** Hands read this far from usual, on average, are still the letter. */
const GOOD = 1.4;
/** Another letter may fit this much better: some look nearly the same to a camera. */
const NEARLY_SAME = 0.15;
/** One badly read joint must not decide everything. */
const MOST = 9;

const misses = (shape: number[], { usual, spread }: Reading) =>
  shape.map((n, i) => Math.min(((n - usual[i]) / spread[i]) ** 2, MOST));
const average = (list: number[]) => list.reduce((a, b) => a + b, 0) / list.length;

export type HandCheck = {
  ok: boolean;
  /** The letter this looks more like, if there is one. */
  looksLike: string | null;
  /** The one thing to change first; empty when no single part stands out. */
  hint: string;
};

/** Compare a shape with `letter`, knowing how all the other letters look. */
export function checkHand(shape: number[], letter: string, readings: Readings): HandCheck {
  const missed = misses(shape, readings[letter]);
  const off = Math.sqrt(average(missed));
  let best = letter;
  let bestOff = off;
  for (const [other, reading] of Object.entries(readings)) {
    const d = Math.sqrt(average(misses(shape, reading)));
    if (d < bestOff) [best, bestOff] = [other, d];
  }
  return {
    ok: off < GOOD && off - bestOff <= NEARLY_SAME,
    looksLike: best !== letter && bestOff < GOOD ? best : null,
    hint: hintFor(shape, readings[letter].usual, missed),
  };
}

const FINGERS = ["index", "middle", "ring", "little"];
const list = (names: string[]) =>
  names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
const fingers = (names: string[]) =>
  names.length === 4 ? "all four fingers" : `your ${list(names)} finger${names.length > 1 ? "s" : ""}`;

/** The main direction of three numbers, in words that work in front of a mirror. */
function towards([x, y, z]: number[]): string {
  const most = Math.max(Math.abs(x), Math.abs(y), Math.abs(z));
  if (most === Math.abs(y)) return y > 0 ? "up" : "down";
  if (most === Math.abs(x)) return "to the side";
  return z > 0 ? "towards the camera" : "towards yourself";
}

/**
 * The one change that would help most, from how far each number is off (`missed`, in squared
 * usual differences). Used for letters here, and by the Learn tutor for whole words.
 */
export function shapeHint(shape: number[], usual: number[], missed: number[]): string {
  return hintFor(shape, usual, missed);
}

function hintFor(shape: number[], usual: number[], missed: number[]): string {
  const part = (from: number, to: number) => average(missed.slice(from, to));
  // A hand turned the wrong way is misread, so its direction comes before its fingers.
  if (part(14, 17) > 4.5) {
    const way = towards(usual.slice(14, 17));
    return way === towards(shape.slice(14, 17)) ? "Turn your hand the way hers is" : `Point your hand ${way}`;
  }
  if (part(17, 20) > 4.5) {
    const way = towards(usual.slice(17, 20));
    return way === towards(shape.slice(17, 20)) ? "Turn your palm the way hers is" : `Turn your palm ${way}`;
  }
  const bend = (of: number[], i: number) => of[i * 2] + of[i * 2 + 1];
  const wrong = FINGERS.map((name, i) => ({ name, i, miss: part(i * 2, i * 2 + 2) })).filter((f) => f.miss > 1.8);
  const open = wrong.filter(({ i }) => bend(shape, i) > bend(usual, i));
  const curl = wrong.filter(({ i }) => bend(shape, i) <= bend(usual, i));
  // One change at a time is enough to follow: the one that more fingers need.
  if (open.length > 0 && open.length >= curl.length) {
    const straight = open.every(({ i }) => bend(usual, i) < 1);
    return `${straight ? "Straighten" : "Open"} ${fingers(open.map((f) => f.name))}${straight ? "" : " a little"}`;
  }
  if (curl.length > 0) return `Bend ${fingers(curl.map((f) => f.name))} more`;
  if (missed[11] > 1.8 && missed[11] > part(8, 11)) {
    return shape[11] > usual[11] ? "Bring your index and middle fingers together" : "Spread your index and middle fingers";
  }
  return part(8, 14) > 1 ? "Move your thumb where hers is" : "";
}
