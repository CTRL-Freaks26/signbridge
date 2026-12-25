/**
 * Checks a whole sign: the learner's movement against the signer's recording of the word.
 *
 * Both are turned into the same kind of steps: for each hand, its shape (readShape in handCheck.ts,
 * which ignores where the hand is, how big it looks and whether it is the left or the right one)
 * and where its wrist is, measured in palm lengths from the middle of the whole movement. Dynamic
 * time warping then lines the two up, so signing slower, faster or pausing does not count against
 * you; only shape and path do.
 *
 * The recording is read through shownHands.ts, the same hands the avatar shows, so the learner is
 * marked against what they see and copy.
 *
 * The camera on the Learn screen sees hands only, not shoulders, so the path is compared by its
 * shape and size, not by where it sits on the body.
 */
import type { Landmark } from "../types";
import type { Vec3 } from "./avatar/aslPoses";
import { spanOf } from "./avatar/sentence";
import type { SignClip } from "./avatar/signClip";
import { shownHands } from "./avatar/shownHands";
import { readShape } from "./handCheck";

type Point = { x: number; y: number };
/** One moment of a sign. Slot 0 is the signer's left hand, slot 1 the right; null when unseen. */
type Hand = { shape: number[]; at: Point; /** Which way it moves, or null when it stays put. */ dir: Point | null };
export type Step = [Hand | null, Hand | null];

/**
 * How different two shapes are, in readShape's units, before they count as plainly not alike.
 * Measured on the ASL hands in src/data/asl-hands.json: the same letter by different people is
 * usually about 1.8 apart, two different letters about 4.5.
 */
const SHAPE_APART = 4.5;
/** How far apart two wrists are, in palm lengths, before the paths count as plainly not alike. */
const PATH_APART = 2.5;
/** The share position has in the path; the rest is the direction of movement. */
const PLACE_WEIGHT = 0.5;
/** Steps compared on each side to tell which way a hand moves. */
const DIR_SPAN = 2;
/** Moving less than this over those steps, in palm lengths, is standing still. */
const STILL = 0.15;
/** A hand that one of the two shows and the other does not. */
const MISSING = 1;
/** At or above this, it counts as signed. ESTIMATE: tune it on real signers. */
export const PASS_SCORE = 70;
/** Steps compared at most, so the check stays quick on a phone. */
const MOST_STEPS = 48;
/** A movement shorter than this many steps with a hand in it is not a sign yet. */
export const FEWEST_STEPS = 8;

const P = (x: number, y: number): Point => ({ x, y });
const palmOf = (p: Point[]) => Math.hypot(p[9].x - p[0].x, p[9].y - p[0].y) || 1e-6;

/**
 * Puts every wrist in palm lengths from the middle of the whole movement, so a sign made higher,
 * lower, nearer or further from the camera is the same sign.
 */
type Read = { shape: number[]; wrist: Point; palm: number };
function centre(raw: Array<[Read | null, Read | null]>): Step[] {
  const seen = raw.flatMap((step) => step.filter((h): h is Read => h !== null));
  if (seen.length === 0) return raw.map(() => [null, null]);
  const middle = P(
    seen.reduce((s, h) => s + h.wrist.x, 0) / seen.length,
    seen.reduce((s, h) => s + h.wrist.y, 0) / seen.length,
  );
  const palm = seen.reduce((s, h) => s + h.palm, 0) / seen.length;
  return raw.map(
    (step) =>
      step.map((h) =>
        h ? { shape: h.shape, at: P((h.wrist.x - middle.x) / palm, (h.wrist.y - middle.y) / palm), dir: null } : null,
      ) as Step,
  );
}

/** Adds which way each hand moves, from a few steps before to a few after. */
function withDirections(steps: Step[]): Step[] {
  return steps.map((step, i) =>
    step.map((hand, slot) => {
      if (!hand) return null;
      const before = steps[Math.max(0, i - DIR_SPAN)][slot] ?? hand;
      const after = steps[Math.min(steps.length - 1, i + DIR_SPAN)][slot] ?? hand;
      const dx = after.at.x - before.at.x;
      const dy = after.at.y - before.at.y;
      const moved = Math.hypot(dx, dy);
      return { ...hand, dir: moved < STILL ? null : P(dx / moved, dy / moved) };
    }) as Step,
  );
}

/** Every n-th step, so a long recording does not make the comparison slow. */
function thin<T>(list: T[], most: number): T[] {
  if (list.length <= most) return list;
  return Array.from({ length: most }, (_, i) => list[Math.round((i * (list.length - 1)) / (most - 1))]);
}

/**
 * The recorded sign as steps: only the sign itself, without raising and lowering the hands.
 * It reads the hands exactly as the avatar shows them (shownHands.ts): tracking gaps filled,
 * false detections dropped, a hand hidden in the other one given back, and jitter smoothed. The
 * raw recording differs from what the learner sees and copies, which made a faithful copy of the
 * avatar score lower than it should.
 */
export function stepsFromClip(clip: SignClip): Step[] {
  const { from, to } = spanOf("letter", clip, "letter");
  const shown = shownHands(clip);
  const hand = (points: Vec3[] | null, wrist: Vec3) => {
    if (!points) return null;
    // Back to the camera's own axes (y down, z away), which readShape expects.
    const asSeen: Landmark[] = points.map(([x, y, z]) => ({ x, y: -y, z: -z }));
    const flat = points.map(([x, y]) => P(x, y));
    return { shape: readShape(asSeen, 1), wrist: P(wrist[0], wrist[1]), palm: palmOf(flat) };
  };
  const raw = clip.frames.flatMap((f, i): Array<[Read | null, Read | null]> => {
    if (f.t < from || f.t > to) return [];
    const body = shown.body[i];
    const step: [Read | null, Read | null] = [hand(shown.left?.[i] ?? null, body[4]), hand(shown.right?.[i] ?? null, body[5])];
    return step[0] || step[1] ? [step] : [];
  });
  return withDirections(thin(centre(raw), MOST_STEPS));
}

/** One camera picture, as the Learn screen sees it. */
export type Picture = { hands: Landmark[][]; aspect: number };

/** The learner's movement as steps. The camera picture is not mirrored: their left is on its right. */
export function stepsFromCamera(pictures: Picture[]): Step[] {
  const raw = pictures
    .filter((p) => p.hands.length > 0)
    .map(({ hands, aspect }) => {
      const read = hands.slice(0, 2).map((h) => {
        const flat = h.map((q) => P(q.x * aspect, -q.y));
        return { shape: readShape(h, aspect), wrist: flat[0], palm: palmOf(flat), x: flat[0].x };
      });
      // Two hands: the one further right in the picture is their left. One hand: either slot,
      // because the comparison tries both ways round.
      read.sort((a, b) => b.x - a.x);
      return [read[0] ?? null, read[1] ?? null] as [Read | null, Read | null];
    });
  return withDirections(thin(centre(raw), MOST_STEPS));
}

const shapeApart = (a: number[], b: number[]) => {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += (a[i] - b[i]) ** 2;
  return Math.min(Math.sqrt(sum) / SHAPE_APART, 2);
};
/** Opposite directions count 1, a right angle 0.5; moving against standing still 0.5. */
const dirApart = (a: Point | null, b: Point | null) => {
  if (!a && !b) return 0;
  if (!a || !b) return 0.5;
  return (1 - (a.x * b.x + a.y * b.y)) / 2;
};
const pathApart = (a: Hand, b: Hand) =>
  PLACE_WEIGHT * Math.min(Math.hypot(a.at.x - b.at.x, a.at.y - b.at.y) / PATH_APART, 2) +
  (1 - PLACE_WEIGHT) * dirApart(a.dir, b.dir);

type Cost = { shape: number; path: number };

/** How unlike two hands are: 0 the same, about 1 plainly different. */
function handCost(a: Hand | null, b: Hand | null): Cost | null {
  if (!a && !b) return null;
  if (!a || !b) return { shape: MISSING, path: MISSING };
  return { shape: shapeApart(a.shape, b.shape), path: pathApart(a, b) };
}

/** Hands nearer than this, in palm lengths, may be the wrong way round: they cross and touch. */
const CROSSING = 1.5;
const both = (s: Step): s is [Hand, Hand] => s[0] !== null && s[1] !== null;
const near = ([l, r]: [Hand, Hand]) => Math.hypot(l.at.x - r.at.x, l.at.y - r.at.y) < CROSSING;

/**
 * Two moments, compared the way round that fits best. A single hand may be either, because the
 * camera cannot tell which one it is. Two hands apart are compared left to left and right to right:
 * swapping them at will let a two-handed sign pass with the hands doing each other's part.
 */
function stepCost(a: Step, b: Step): Cost {
  const fixed = both(a) && both(b) && !near(a) && !near(b);
  const pairs = [
    [handCost(a[0], b[0]), handCost(a[1], b[1])],
    ...(fixed ? [] : [[handCost(a[0], b[1]), handCost(a[1], b[0])]]),
  ];
  const ways = pairs.map((pair) => {
    const used = pair.filter((c): c is Cost => c !== null);
    const n = used.length || 1;
    return { shape: used.reduce((s, c) => s + c.shape, 0) / n, path: used.reduce((s, c) => s + c.path, 0) / n };
  });
  return ways.length === 1 || total(ways[0]) <= total(ways[1]) ? ways[0] : ways[1];
}

/** One number to line the two up by. Both parts count alike. */
const total = (c: Cost) => (c.shape + c.path) / 2;

/** The same sign made with the other hand leading, as left-handed signers do. */
const mirrored = (steps: Step[]): Step[] =>
  steps.map((step) => {
    const flip = (h: Hand | null): Hand | null =>
      h && { ...h, at: P(-h.at.x, h.at.y), dir: h.dir && P(-h.dir.x, h.dir.y) };
    return [flip(step[1]), flip(step[0])];
  });

/** Dynamic time warping: the cheapest way to line the two up, as an average per step. */
function warp(a: Step[], b: Step[]): Cost {
  const m = b.length;
  // Two rows of cells at a time, in plain number arrays: this runs for every recorded word.
  // Each cell keeps the cheapest sum so far, its two parts, and how many steps it took.
  let sum = new Float64Array(m + 1).fill(Infinity);
  let shape = new Float64Array(m + 1);
  let path = new Float64Array(m + 1);
  let steps = new Float64Array(m + 1);
  sum[0] = 0;
  let nSum = new Float64Array(m + 1);
  let nShape = new Float64Array(m + 1);
  let nPath = new Float64Array(m + 1);
  let nSteps = new Float64Array(m + 1);
  const mean = (t: number, n: number) => t / (n || 1);
  for (let i = 1; i <= a.length; i++) {
    nSum.fill(Infinity);
    nSum[0] = Infinity;
    for (let j = 1; j <= m; j++) {
      const here = stepCost(a[i - 1], b[j - 1]);
      // The three ways in: diagonal, from above, from the left. The lowest average wins.
      let from = 0; // 0 diagonal (previous row, j-1), 1 above (previous row, j), 2 left (this row, j-1)
      let best = mean(sum[j - 1], steps[j - 1]);
      const above = mean(sum[j], steps[j]);
      if (above < best) {
        best = above;
        from = 1;
      }
      const left = mean(nSum[j - 1], nSteps[j - 1]);
      if (left < best) from = 2;
      const [T, S, P, N] =
        from === 0
          ? [sum[j - 1], shape[j - 1], path[j - 1], steps[j - 1]]
          : from === 1
            ? [sum[j], shape[j], path[j], steps[j]]
            : [nSum[j - 1], nShape[j - 1], nPath[j - 1], nSteps[j - 1]];
      nSum[j] = T + total(here);
      nShape[j] = S + here.shape;
      nPath[j] = P + here.path;
      nSteps[j] = N + 1;
    }
    [sum, nSum] = [nSum, sum];
    [shape, nShape] = [nShape, shape];
    [path, nPath] = [nPath, path];
    [steps, nSteps] = [nSteps, steps];
    // The first column is only the start, never a way in for the next row.
    sum[0] = Infinity;
  }
  return { shape: shape[m] / steps[m], path: path[m] / steps[m] };
}

export type WordResult = {
  /** 0 to 100. */
  score: number;
  ok: boolean;
  /** Which part was further off, for the hint. */
  weaker: "shape" | "path";
};

/** Compares the learner's steps with the recording. Null when there is too little to compare. */
export function compareSteps(reference: Step[], attempt: Step[]): WordResult | null {
  if (reference.length < 2 || attempt.filter((s) => s[0] || s[1]).length < FEWEST_STEPS) return null;
  const options = [warp(reference, attempt), warp(reference, mirrored(attempt))];
  const best = options.reduce((x, y) => (total(y) < total(x) ? y : x));
  // Both parts must be right: the same hand shape with another movement is another sign.
  // Shape: the same hand by another person is usually about 0.4, another shape about 1.
  // Path: a copy is near 0, another movement 0.5 and up.
  const part = (cost: number, fine: number, wrong: number) =>
    Math.min(1, Math.max(0, 1 - (cost - fine) / (wrong - fine)));
  const shape = part(best.shape, 0.3, 0.9);
  const path = part(best.path, 0.12, 0.6);
  const score = Math.round(100 * Math.min(shape, path));
  return { score, ok: score >= PASS_SCORE, weaker: shape <= path ? "shape" : "path" };
}

/** How long to wait with no hand in view before the movement counts as finished. */
const GONE_S = 0.6;

/**
 * Watches the camera for one try: it starts when a hand comes into view and ends when the hands
 * have been gone a moment, or when the time is up.
 */
export class WordRecorder {
  private pictures: Picture[] = [];
  private started = -1;
  private lastSeen = -1;
  constructor(private readonly longest: number) {}

  /** Feed every picture; returns the pictures of the finished try, or null while it goes on. */
  next(hands: Landmark[][], aspect: number, now: number): Picture[] | null {
    const seen = hands.length > 0;
    if (this.started < 0) {
      if (!seen) return null;
      this.started = now;
    }
    if (seen) this.lastSeen = now;
    this.pictures.push({ hands, aspect });
    const done = (!seen && now - this.lastSeen >= GONE_S) || now - this.started >= this.longest;
    return done ? this.pictures : null;
  }

  /** True once a hand has been seen, until the try ends. */
  isRecording(): boolean {
    return this.started >= 0;
  }

  /** Seconds since the try started, or -1 before it has. */
  elapsed(now: number): number {
    return this.started < 0 ? -1 : now - this.started;
  }
}
