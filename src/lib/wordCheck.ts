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
 * The path is compared by its shape and size. Where it sits on the body is checked too, when the
 * Learn camera can see the learner's shoulders: each wrist is then also measured from the middle of
 * the shoulders, in shoulder widths, on both sides. Without shoulders that part is skipped.
 */
import type { Landmark } from "../types";
import type { Vec3 } from "./avatar/aslPoses";
import { spanOf } from "./avatar/sentence";
import type { SignClip } from "./avatar/signClip";
import { shownHands } from "./avatar/shownHands";
import { readShape } from "./handCheck";
import { ASL_READINGS } from "./handReadings";

type Point = { x: number; y: number };
/** One moment of a sign. Slot 0 is the signer's left hand, slot 1 the right; null when unseen. */
type Hand = {
  shape: number[];
  at: Point;
  /** Which way it moves, or null when it stays put. */
  dir: Point | null;
  /** Where the wrist is on the body: from the middle of the shoulders, in shoulder widths. */
  body: Point | null;
};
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
/**
 * How far apart two wrists are on the body, in shoulder widths, before the places count as plainly
 * not alike. Chin and chest are about one shoulder width apart; people's builds differ by a little.
 */
const BODY_FINE = 0.25;
const BODY_WRONG = 0.75;
/** At least this share of the compared steps must have shoulders, or "where" is not checked. */
const BODY_SEEN = 0.5;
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
type Read = { shape: number[]; wrist: Point; palm: number; body: Point | null };

/** Shoulders as two points, in the same units and axes as the wrists. */
type Shoulders = { left: Point; right: Point };
/** A wrist measured from the middle of the shoulders, in shoulder widths; null without shoulders. */
function onBody(wrist: Point, shoulders: Shoulders | null | undefined): Point | null {
  if (!shoulders) return null;
  const width = Math.hypot(shoulders.left.x - shoulders.right.x, shoulders.left.y - shoulders.right.y);
  if (width < 1e-6) return null;
  const mid = P((shoulders.left.x + shoulders.right.x) / 2, (shoulders.left.y + shoulders.right.y) / 2);
  return P((wrist.x - mid.x) / width, (wrist.y - mid.y) / width);
}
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
        h
          ? { shape: h.shape, at: P((h.wrist.x - middle.x) / palm, (h.wrist.y - middle.y) / palm), dir: null, body: h.body }
          : null,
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
  const hand = (points: Vec3[] | null, wrist: Vec3, body: Vec3[]): Read | null => {
    if (!points) return null;
    // Back to the camera's own axes (y down, z away), which readShape expects.
    const asSeen: Landmark[] = points.map(([x, y, z]) => ({ x, y: -y, z: -z }));
    const flat = points.map(([x, y]) => P(x, y));
    const at = P(wrist[0], wrist[1]);
    // body[0] and body[1] are the left and right shoulder.
    const shoulders = { left: P(body[0][0], body[0][1]), right: P(body[1][0], body[1][1]) };
    return { shape: readShape(asSeen, 1), wrist: at, palm: palmOf(flat), body: onBody(at, shoulders) };
  };
  const raw = clip.frames.flatMap((f, i): Array<[Read | null, Read | null]> => {
    if (f.t < from || f.t > to) return [];
    const body = shown.body[i];
    const step: [Read | null, Read | null] = [
      hand(shown.left?.[i] ?? null, body[4], body),
      hand(shown.right?.[i] ?? null, body[5], body),
    ];
    return step[0] || step[1] ? [step] : [];
  });
  return withDirections(thin(centre(raw), MOST_STEPS));
}

/**
 * One camera picture, as the Learn screen sees it. `shoulders`, when known, are in picture units
 * with the width scaled by `aspect` and y up, and named as the learner's own left and right.
 */
export type Picture = { hands: Landmark[][]; aspect: number; shoulders?: Shoulders | null };

/** The learner's movement as steps. The camera picture is not mirrored: their left is on its right. */
export function stepsFromCamera(pictures: Picture[]): Step[] {
  const raw = pictures
    .filter((p) => p.hands.length > 0)
    .map(({ hands, aspect, shoulders }) => {
      const read = hands.slice(0, 2).map((h) => {
        const flat = h.map((q) => P(q.x * aspect, -q.y));
        return { shape: readShape(h, aspect), wrist: flat[0], palm: palmOf(flat), x: flat[0].x, body: onBody(flat[0], shoulders) };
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

/**
 * How unlike two moments are. `place` is how far apart the wrists are on the body, in shoulder
 * widths, and `lift` how much higher the attempt is (negative: lower); both null without shoulders.
 */
type Cost = { shape: number; path: number; place: number | null; lift: number | null };

/** How unlike two hands are: 0 the same, about 1 plainly different. */
function handCost(a: Hand | null, b: Hand | null): Cost | null {
  if (!a && !b) return null;
  if (!a || !b) return { shape: MISSING, path: MISSING, place: null, lift: null };
  const both = a.body && b.body;
  return {
    shape: shapeApart(a.shape, b.shape),
    path: pathApart(a, b),
    place: both ? Math.min(Math.hypot(a.body!.x - b.body!.x, a.body!.y - b.body!.y), 2) : null,
    lift: both ? b.body!.y - a.body!.y : null,
  };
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
  const ways = pairs.map((pair): Cost => {
    const used = pair.filter((c): c is Cost => c !== null);
    const n = used.length || 1;
    const placed = used.filter((c) => c.place !== null);
    const m = placed.length;
    return {
      shape: used.reduce((s, c) => s + c.shape, 0) / n,
      path: used.reduce((s, c) => s + c.path, 0) / n,
      place: m ? placed.reduce((s, c) => s + c.place!, 0) / m : null,
      lift: m ? placed.reduce((s, c) => s + c.lift!, 0) / m : null,
    };
  });
  return ways.length === 1 || total(ways[0]) <= total(ways[1]) ? ways[0] : ways[1];
}

/** One number to line the two up by. Both parts count alike. */
const total = (c: Cost) => (c.shape + c.path) / 2;

/** The same sign made with the other hand leading, as left-handed signers do. */
const mirrored = (steps: Step[]): Step[] =>
  steps.map((step) => {
    const flip = (h: Hand | null): Hand | null =>
      h && { ...h, at: P(-h.at.x, h.at.y), dir: h.dir && P(-h.dir.x, h.dir.y), body: h.body && P(-h.body.x, h.body.y) };
    return [flip(step[1]), flip(step[0])];
  });

/** What lining two movements up comes to: averages per step, and how many steps had shoulders. */
type Warped = {
  shape: number;
  path: number;
  place: number | null;
  lift: number | null;
  placedShare: number;
  /** Which step of each was lined up with which, from the start. */
  pairs: Array<[number, number]>;
};

/**
 * Dynamic time warping: the cheapest way to line the two up, as an average per step. Shape and
 * path decide the lining up; where on the body is added up along the same way, where known.
 */
function warp(a: Step[], b: Step[]): Warped {
  const m = b.length;
  // Two rows of cells at a time, in plain number arrays: this runs for every recorded word.
  // Each cell keeps the cheapest sum so far, its parts, and how many steps it took.
  const FIELDS = 6; // sum, shape, path, steps, place, placed (lift is kept beside place)
  const row = () => Array.from({ length: FIELDS + 1 }, () => new Float64Array(m + 1));
  let prev = row();
  let next = row();
  const [SUM, SHAPE, PATH, STEPS, PLACE, PLACED, LIFT] = [0, 1, 2, 3, 4, 5, 6];
  prev[SUM].fill(Infinity);
  prev[SUM][0] = 0;
  const mean = (t: number, n: number) => t / (n || 1);
  // How each cell was reached: 0 diagonal, 1 from above, 2 from the left. Kept to find the pairs.
  const came = new Uint8Array((a.length + 1) * (m + 1));
  for (let i = 1; i <= a.length; i++) {
    next[SUM][0] = Infinity;
    for (let j = 1; j <= m; j++) {
      const here = stepCost(a[i - 1], b[j - 1]);
      // The three ways in: diagonal, from above, from the left. The lowest average wins.
      let src = prev;
      let col = j - 1;
      let way = 0;
      let best = mean(prev[SUM][j - 1], prev[STEPS][j - 1]);
      const above = mean(prev[SUM][j], prev[STEPS][j]);
      if (above < best) {
        best = above;
        col = j;
        way = 1;
      }
      if (mean(next[SUM][j - 1], next[STEPS][j - 1]) < best) {
        src = next;
        col = j - 1;
        way = 2;
      }
      came[i * (m + 1) + j] = way;
      next[SUM][j] = src[SUM][col] + total(here);
      next[SHAPE][j] = src[SHAPE][col] + here.shape;
      next[PATH][j] = src[PATH][col] + here.path;
      next[STEPS][j] = src[STEPS][col] + 1;
      next[PLACE][j] = src[PLACE][col] + (here.place ?? 0);
      next[PLACED][j] = src[PLACED][col] + (here.place === null ? 0 : 1);
      next[LIFT][j] = src[LIFT][col] + (here.lift ?? 0);
    }
    [prev, next] = [next, prev];
    // The first column is only the start, never a way in for the next row.
    prev[SUM][0] = Infinity;
  }
  const steps = prev[STEPS][m];
  const placed = prev[PLACED][m];
  const pairs: Array<[number, number]> = [];
  for (let i = a.length, j = m; i > 0 && j > 0; ) {
    pairs.push([i - 1, j - 1]);
    const way = came[i * (m + 1) + j];
    if (way !== 1) j--;
    if (way !== 2) i--;
  }
  pairs.reverse();
  return {
    pairs,
    shape: prev[SHAPE][m] / steps,
    path: prev[PATH][m] / steps,
    place: placed ? prev[PLACE][m] / placed : null,
    lift: placed ? prev[LIFT][m] / placed : null,
    placedShare: placed / steps,
  };
}

export type WordResult = {
  /** 0 to 100. */
  score: number;
  ok: boolean;
  /** Which part was further off, for the hint. */
  weaker: "shape" | "path" | "place";
  /** Whether where on the body was checked (the camera saw the shoulders). */
  placeChecked: boolean;
  /** When the place was off: whether the attempt was higher or lower than the recording. */
  placeOff: "higher" | "lower" | null;
  /** More about the try, for the tutor's tip. */
  detail: WordDetail;
};

/**
 * What lining the try up with the recording shows, beyond the score.
 * `shape`: the learner's and the signer's hand, averaged over the lined-up moments, and how far
 * each number is off (squared, in the usual differences between people, as for letters).
 * `size`: how big the learner's movement was, as a share of the signer's; null for a sign that
 * hardly moves.
 */
export type WordDetail = {
  shape: { attempt: number[]; reference: number[]; missed: number[] } | null;
  size: number | null;
};

/** The usual difference between people for each readShape number, over all the letters. */
const SPREAD: number[] = (() => {
  const all = Object.values(ASL_READINGS);
  return all[0].spread.map((_, i) => all.reduce((s, r) => s + r.spread[i], 0) / all.length);
})();
/** One badly read number must not decide everything, as for letters. */
const MOST_MISS = 9;
/** A movement smaller than this, in palm lengths, counts as a sign that stays put. */
const STAYS_PUT = 0.4;

/** The hand of the step most like `hand`, or null. */
function closest(hand: Hand, step: Step): Hand | null {
  const options = step.filter((h): h is Hand => h !== null);
  if (options.length === 0) return null;
  return options.reduce((x, y) => (shapeApart(y.shape, hand.shape) < shapeApart(x.shape, hand.shape) ? y : x));
}

/**
 * How far a hand travels: the diagonal of the box around its wrist, in palm lengths. The tenth
 * of the moments at each edge is left out, because raising the hands into view is not the sign.
 */
function extent(steps: Step[], slot: 0 | 1): number {
  const at = steps.map((s) => s[slot]?.at).filter((p): p is Point => !!p);
  if (at.length < 2) return 0;
  const range = (values: number[]) => {
    const sorted = [...values].sort((a, b) => a - b);
    const cut = Math.floor(sorted.length * 0.1);
    return sorted[sorted.length - 1 - cut] - sorted[cut];
  };
  return Math.hypot(range(at.map((p) => p.x)), range(at.map((p) => p.y)));
}
const busiest = (steps: Step[]): 0 | 1 =>
  steps.filter((s) => s[0]).length >= steps.filter((s) => s[1]).length ? 0 : 1;

function describe(reference: Step[], attempt: Step[], pairs: Array<[number, number]>): WordDetail {
  const n = SPREAD.length;
  const sumA = new Array<number>(n).fill(0);
  const sumR = new Array<number>(n).fill(0);
  const sumMiss = new Array<number>(n).fill(0);
  let count = 0;
  for (const [i, j] of pairs) {
    for (const r of reference[i]) {
      if (!r) continue;
      const a = closest(r, attempt[j]);
      if (!a) continue;
      for (let k = 0; k < n; k++) {
        sumA[k] += a.shape[k];
        sumR[k] += r.shape[k];
        sumMiss[k] += Math.min(((a.shape[k] - r.shape[k]) / SPREAD[k]) ** 2, MOST_MISS);
      }
      count++;
    }
  }
  const avg = (sum: number[]) => sum.map((v) => v / count);
  const theirs = extent(reference, busiest(reference));
  const yours = extent(attempt, busiest(attempt));
  return {
    shape: count ? { attempt: avg(sumA), reference: avg(sumR), missed: avg(sumMiss) } : null,
    size: theirs < STAYS_PUT ? null : yours / theirs,
  };
}

/** Compares the learner's steps with the recording. Null when there is too little to compare. */
export function compareSteps(reference: Step[], attempt: Step[]): WordResult | null {
  if (reference.length < 2 || attempt.filter((s) => s[0] || s[1]).length < FEWEST_STEPS) return null;
  const attempts = [attempt, mirrored(attempt)];
  const options = attempts.map((a) => warp(reference, a));
  const pick = total(options[1]) < total(options[0]) ? 1 : 0;
  const best = options[pick];
  // Both parts must be right: the same hand shape with another movement is another sign.
  // Shape: the same hand by another person is usually about 0.4, another shape about 1.
  // Path: a copy is near 0, another movement 0.5 and up.
  const part = (cost: number, fine: number, wrong: number) =>
    Math.min(1, Math.max(0, 1 - (cost - fine) / (wrong - fine)));
  const shape = part(best.shape, 0.3, 0.9);
  const path = part(best.path, 0.12, 0.6);
  // Where on the body: only when the shoulders were seen for most of the try.
  const placeChecked = best.place !== null && best.placedShare >= BODY_SEEN;
  const place = placeChecked ? part(best.place!, BODY_FINE, BODY_WRONG) : 1;
  const score = Math.round(100 * Math.min(shape, path, place));
  const weakest = Math.min(shape, path, place);
  const weaker = place === weakest && place < 1 ? "place" : shape <= path ? "shape" : "path";
  const lift = best.lift ?? 0;
  const placeOff = weaker === "place" && Math.abs(lift) >= BODY_FINE ? (lift > 0 ? "higher" : "lower") : null;
  const detail = describe(reference, attempts[pick], best.pairs);
  return { score, ok: score >= PASS_SCORE, weaker, placeChecked, placeOff, detail };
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
  next(hands: Landmark[][], aspect: number, now: number, shoulders: Shoulders | null = null): Picture[] | null {
    const seen = hands.length > 0;
    if (this.started < 0) {
      if (!seen) return null;
      this.started = now;
    }
    if (seen) this.lastSeen = now;
    this.pictures.push({ hands, aspect, shoulders });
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
