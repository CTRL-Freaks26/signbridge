/**
 * Checks the letters that are drawn in the air (J and Z). It follows one fingertip and compares
 * the line it draws with the letter, whatever the size, the speed or the place in the picture.
 */
import type { Landmark } from "../types";
import { isLeftHand, jointBends } from "./handCheck";

type Point = { x: number; y: number };
type Seen = Point & { t: number; left: boolean; shaped: boolean; palm: number };

type Drawing = {
  /** MediaPipe's number of the fingertip that draws. */
  tip: number;
  /** The finger that is up; the other three are folded. 0 = index, 3 = little. */
  finger: number;
  /** How bent that finger may look, in degrees. Pointing at the camera looks bent. */
  bend: number;
  /** As the learner sees it in the mirror with the right hand: +x right, +y up. */
  lines: Point[][];
  /** How far the end must lie to the inner side of the first stroke, as a part of the size. */
  hook: number;
  /** Drawn in either direction by left-handed people. */
  eitherWay: boolean;
  shape: string;
  draw: string;
  bigger: string;
  again: string;
};

const p = (x: number, y: number): Point => ({ x, y });
/** People hook a J narrow or wide, so there are several right ones. */
const hook = (width: number, up: number) => [
  p(0, 1), p(0, 0.5), p(-0.02, 0.2), p(-width * 0.25, 0.04), p(-width * 0.6, 0), p(-width * 0.9, up * 0.4), p(-width, up),
];

const DRAWINGS: Record<string, Drawing> = {
  J: {
    tip: 20,
    finger: 3,
    bend: 75,
    lines: [hook(0.35, 0.15), hook(0.6, 0.3), hook(0.9, 0.5)],
    hook: 0.17, // without it, a line straight down is nearly a narrow J
    eitherWay: false,
    shape: "Hold up only your little finger, like an I",
    draw: "Good. Now draw the J: straight down, then curve inwards and up",
    bigger: "That was a J shape, but small. Draw it bigger",
    again: "Start high, go straight down, then curve inwards and up",
  },
  Z: {
    tip: 8,
    finger: 0,
    bend: 130,
    lines: [[p(0, 1), p(1, 1), p(0, 0), p(1, 0)], [p(0, 0.75), p(1, 0.75), p(0, 0), p(1, 0)]],
    hook: 0,
    eitherWay: true,
    shape: "Hold up only your index finger",
    draw: "Good. Now draw the Z: across, slanting down, across",
    bigger: "That was a Z shape, but small. Draw it bigger",
    again: "Draw all three lines: across, slanting down, across",
  },
};
export const isDrawn = (letter: string): boolean => letter in DRAWINGS;

/** How long a line may take, in seconds. */
const LONGEST = 3;
const SHORTEST = 0.35;
/** Steps smaller than this are trembling, in palm lengths. */
const TREMBLE = 0.06;
/** The line must be at least this high or wide, in palm lengths. */
const SMALLEST = 0.7;
/** Average distance from the ideal line, as a part of its size. */
const CLOSE = 0.115;
/** Fast movement blurs, and the tracker loses the hand for a moment. */
const GAP = 0.45;
const POINTS = 24;

const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

/** The same line as evenly spaced points, so speed does not matter. */
function even(line: Point[]): Point[] {
  const total = line.slice(1).reduce((sum, q, i) => sum + distance(line[i], q), 0);
  const out: Point[] = [line[0]];
  let need = total / (POINTS - 1);
  for (let i = 1; i < line.length; i++) {
    let from = line[i - 1];
    let left = distance(from, line[i]);
    while (left >= need && out.length < POINTS) {
      const k = need / left;
      from = p(from.x + (line[i].x - from.x) * k, from.y + (line[i].y - from.y) * k);
      out.push(from);
      left -= need;
      need = total / (POINTS - 1);
    }
    need -= left;
  }
  while (out.length < POINTS) out.push(line[line.length - 1]);
  return out;
}

/** Around the middle, with the larger side 1. */
function fitted(line: Point[]): Point[] {
  const { x, y, size } = extent(line);
  return line.map((q) => p((q.x - x) / size, (q.y - y) / size));
}
function extent(line: Point[]) {
  const xs = line.map((q) => q.x);
  const ys = line.map((q) => q.y);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  return { x: (x0 + x1) / 2, y: (y0 + y1) / 2, size: Math.max(x1 - x0, y1 - y0) || 1e-9 };
}
/** Leave out trembling, which would count as a long way travelled on the spot. */
function steady(line: Point[], step: number): Point[] {
  const out = [line[0]];
  for (const q of line) if (distance(out[out.length - 1], q) >= step) out.push(q);
  return out;
}
/** How far the end lies to the left of the direction of the first half, as a part of the size. */
function hooked(line: Point[]): number {
  const [a, b, end] = [line[0], line[Math.floor(line.length * 0.45)], line[line.length - 1]];
  const along = distance(a, b) || 1e-9;
  return ((b.y - a.y) * (end.x - a.x) - (b.x - a.x) * (end.y - a.y)) / along;
}
/** Nobody draws exactly upright. */
const tilted = (line: Point[], degrees: number): Point[] => {
  const [c, s] = [Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180)];
  return line.map((q) => p(q.x * c - q.y * s, q.x * s + q.y * c));
};
const flipped = (line: Point[]) => line.map((q) => p(-q.x, q.y));

const ideals = new Map<string, Point[][]>();
function idealsOf(letter: string): Point[][] {
  let found = ideals.get(letter);
  if (!found) {
    const { lines, eitherWay } = DRAWINGS[letter];
    const all = eitherWay ? [...lines, ...lines.map(flipped)] : lines;
    found = all.flatMap((line) => [-15, 0, 15].map((a) => fitted(even(tilted(line, a)))));
    ideals.set(letter, found);
  }
  return found;
}

export type MoveCheck = {
  ok: boolean;
  /** The finger is held as it should be. */
  shaped: boolean;
  hint: string;
};

/** Follows one drawn letter. Make a new one for every try. */
export class MoveFollower {
  private seen: Seen[] = [];
  /** Size of the largest line begun with the right finger, in palm lengths. */
  private moved = 0;
  private readonly drawing: Drawing;

  constructor(private readonly letter: string) {
    this.drawing = DRAWINGS[letter];
  }

  /** The line drawn so far, in the picture's own 0..1, to show it to the learner. */
  trail(aspect: number): Point[] {
    const from = this.seen.findIndex((s) => s.shaped);
    return from < 0 ? [] : this.seen.slice(from).map((s) => p(s.x / aspect, s.y));
  }

  /** Add what the camera sees now. `now` in seconds, `aspect` = width / height of the picture. */
  next(hand: Landmark[] | undefined, aspect: number, now: number): MoveCheck {
    const last = this.seen[this.seen.length - 1];
    if (last && now - last.t > GAP) this.seen = [];
    this.seen = this.seen.filter((s) => now - s.t <= LONGEST);
    const { drawing } = this;
    if (!hand) return { ok: false, shaped: false, hint: "Hold your hand up where the camera sees it" };

    const bends = jointBends(hand, aspect);
    const others = bends.filter((_, i) => i !== drawing.finger);
    // Loose on purpose: a hand that turns while it draws is read less exactly.
    const shaped = bends[drawing.finger] < drawing.bend && others.reduce((a, b) => a + b, 0) / 3 > bends[drawing.finger] + 30;
    const tip = hand[drawing.tip];
    this.seen.push({
      x: tip.x * aspect,
      y: tip.y,
      t: now,
      left: isLeftHand(hand, aspect),
      shaped,
      palm: Math.hypot((hand[9].x - hand[0].x) * aspect, hand[9].y - hand[0].y, (hand[9].z - hand[0].z) * aspect),
    });

    const best = this.match();
    if (best && best.off < CLOSE) {
      return best.size >= SMALLEST
        ? { ok: true, shaped, hint: "" }
        : { ok: false, shaped, hint: best.size > SMALLEST / 2 ? drawing.bigger : drawing.draw };
    }
    const drew = this.moved > SMALLEST;
    if (!shaped && !drew) return { ok: false, shaped, hint: drawing.shape };
    return { ok: false, shaped, hint: drew ? drawing.again : drawing.draw };
  }

  /** The closest any line that ends now comes to the letter. */
  private match(): { off: number; size: number } | null {
    const { seen } = this;
    const end = seen[seen.length - 1];
    let best: { off: number; size: number } | null = null;
    this.moved = 0;
    for (let from = 0; from < seen.length - 5; from++) {
      if (end.t - seen[from].t < SHORTEST) break;
      const part = seen.slice(from);
      const share = (is: (s: Seen) => boolean) => part.filter(is).length / part.length;
      // The finger must be right where the line starts. After that the hand turns, and a finger
      // that points at the camera is often misread.
      const start = part.slice(0, Math.max(2, Math.ceil(part.length * 0.3)));
      if (start.filter((s) => s.shaped).length < start.length * 0.6) continue;
      if (share((s) => s.shaped) < 0.3) continue;
      const palm = part.map((s) => s.palm).sort((a, b) => a - b)[part.length >> 1];
      // The picture is not mirrored and has y down. A left hand draws the mirror image.
      const side = share((s) => s.left) > 0.5 ? 1 : -1;
      const line = steady(part.map((s) => p(s.x * side, -s.y)), palm * TREMBLE);
      if (line.length < 4) continue;
      const size = extent(line).size / palm;
      this.moved = Math.max(this.moved, size);
      const drawn = fitted(even(line));
      if (this.drawing.hook > 0 && hooked(drawn) < this.drawing.hook) continue;
      for (const ideal of idealsOf(this.letter)) {
        const off = drawn.reduce((sum, q, i) => sum + distance(q, ideal[i]), 0) / POINTS;
        if (!best || off < best.off) best = { off, size };
      }
    }
    return best;
  }
}
