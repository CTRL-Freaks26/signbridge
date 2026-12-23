/**
 * Facial expression and head movement. In sign languages these are grammar: raised eyebrows can
 * turn a statement into a question, and a headshake can negate it.
 *
 * Recordings store what the face tracker saw (its own 0..1 scores), not the avatar's settings, so
 * a better translation to the avatar also improves signs that are already recorded.
 */
import type { Vec3 } from "./aslPoses";
import type { Point } from "./tracker.worker";

/** The tracker's names, in the order a recording stores them. Changing this list breaks
 *  recorded faces. */
export const FACE_PARTS = [
  "browInnerUp", "browOuterUpLeft", "browOuterUpRight", "browDownLeft", "browDownRight",
  "eyeBlinkLeft", "eyeBlinkRight", "eyeWideLeft", "eyeWideRight", "eyeSquintLeft", "eyeSquintRight",
  "jawOpen", "mouthFunnel", "mouthPucker", "mouthSmileLeft", "mouthSmileRight",
  "mouthFrownLeft", "mouthFrownRight", "mouthStretchLeft", "mouthStretchRight",
] as const;
type Part = (typeof FACE_PARTS)[number];
const FIRST_MOUTH_PART = FACE_PARTS.indexOf("jawOpen");
/** Stored for a part that a hand was covering. */
const COVERED = -1;

export type FaceFrame = {
  /** One score per FACE_PARTS entry: 0..1, or -1 when a hand covered it. */
  parts: number[];
  /** Head turn in degrees: nodding down, turning to the signer's left, tilting to their right. */
  head: Vec3;
};

/** What the avatar's face should do; each weight is 0..1. */
export type FaceKey = {
  browUp: number;
  browDown: number;
  browWorried: number;
  eyesClosed: number;
  eyesWide: number;
  open: number;
  round: number;
  narrow: number;
  wide: number;
  smile: number;
  frown: number;
  head: Vec3;
};
export const CALM_FACE: FaceKey = {
  browUp: 0, browDown: 0, browWorried: 0, eyesClosed: 0, eyesWide: 0,
  open: 0, round: 0, narrow: 0, wide: 0, smile: 0, frown: 0, head: [0, 0, 0],
};

const round = (n: number, places: number) => Math.round(n * 10 ** places) / 10 ** places;
const clamp01 = (n: number) => Math.min(Math.max(n, 0), 1);
const middle = (list: number[]) => [...list].sort((a, b) => a - b)[list.length >> 1];

/** `matrix` is the tracker's 4x4 head position, column by column, with the avatar's axes. */
export function readFace(
  scores: ReadonlyMap<string, number>,
  matrix: number[],
  outline: Point[],
  hands: Point[][],
): FaceFrame {
  const size = Math.hypot(matrix[0], matrix[1], matrix[2]) || 1;
  const m = matrix.map((n) => n / size);
  const deg = 180 / Math.PI;
  const head: Vec3 = [
    round(Math.asin(Math.min(Math.max(-m[9], -1), 1)) * deg, 1),
    round(Math.atan2(m[8], m[10]) * deg, 1),
    round(Math.atan2(m[1], m[5]) * deg, 1),
  ];

  // The tracker invents a mouth behind a hand, so mark covered parts instead of believing it.
  const xs = outline.map((p) => p.x);
  const ys = outline.map((p) => p.y);
  const [left, right, top, bottom] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const nose = outline[1].y;
  // Only the middle: a hand beside the cheek or under the chin hides nothing.
  const side = (right - left) * 0.15;
  const chin = bottom - (bottom - top) * 0.1;
  const points = hands
    .flat()
    .filter((p) => p.x > left + side && p.x < right - side && p.y > top && p.y < chin);
  const mouthCovered = points.filter((p) => p.y > nose).length >= 2;
  const eyesCovered = points.filter((p) => p.y <= nose).length >= 2;
  return {
    parts: FACE_PARTS.map((name, i) =>
      (i >= FIRST_MOUTH_PART ? mouthCovered : eyesCovered) ? COVERED : round(scores.get(name) ?? 0, 2),
    ),
    head,
  };
}

/**
 * The signer's own neutral face and head position. Faces differ, and a laptop camera looks up at
 * people, so only the difference from this is expression.
 */
export function neutralFace(frames: FaceFrame[]): FaceFrame | null {
  if (!frames.length) return null;
  return {
    parts: FACE_PARTS.map((_, i) => {
      const seen = frames.map((f) => f.parts[i]).filter((n) => n !== COVERED);
      // At most half: someone who starts with raised eyebrows must not lose them entirely.
      return seen.length ? Math.min(middle(seen), 0.5) : 0;
    }),
    head: [0, 1, 2].map((axis) => middle(frames.map((f) => f.head[axis]))) as Vec3,
  };
}

/** Translate one frame to the avatar. Covered parts keep what `before` had. */
export function toFaceKey(face: FaceFrame, neutral: FaceFrame, before: FaceKey): FaceKey {
  const covered = (part: Part) => face.parts[FACE_PARTS.indexOf(part)] === COVERED;
  /** The strongest of these parts, 0 at the signer's neutral, multiplied by `gain`. */
  const score = (gain: number, ...names: Part[]) => {
    const each = names.map((name) => {
      const i = FACE_PARTS.indexOf(name);
      return Math.max(0, face.parts[i] - neutral.parts[i]) / (1 - neutral.parts[i]);
    });
    return clamp01((each.reduce((a, b) => a + b, 0) / each.length) * gain);
  };
  const head = face.head.map((n, axis) => n - neutral.head[axis]) as Vec3;

  const eyes = covered("browInnerUp")
    ? before
    : (() => {
        const outer = score(1.6, "browOuterUpLeft", "browOuterUpRight");
        const inner = score(1.3, "browInnerUp");
        const down = score(1.8, "browDownLeft", "browDownRight");
        const closed = score(1.5, "eyeBlinkLeft", "eyeBlinkRight");
        return {
          browUp: Math.max(outer, inner * 0.6),
          browDown: down,
          browWorried: clamp01(inner - outer),
          // Half-open lids are normal while looking down; only count real closing.
          eyesClosed: clamp01((closed - 0.35) / 0.5),
          // The tracker hardly notices wide eyes, but raised eyebrows open the eyes a little too.
          eyesWide: Math.max(
            score(1.5, "eyeWideLeft", "eyeWideRight"),
            closed < 0.35 ? 0.5 * Math.max(outer, inner * 0.6) : 0,
          ),
        };
      })();
  const mouth = covered("jawOpen")
    ? before
    : {
        open: score(1.4, "jawOpen"),
        round: score(1.3, "mouthFunnel"),
        narrow: score(1, "mouthPucker"),
        wide: score(1.3, "mouthStretchLeft", "mouthStretchRight"),
        smile: score(1.1, "mouthSmileLeft", "mouthSmileRight"),
        frown: score(1.5, "mouthFrownLeft", "mouthFrownRight"),
      };
  return {
    browUp: eyes.browUp, browDown: eyes.browDown, browWorried: eyes.browWorried,
    eyesClosed: eyes.eyesClosed, eyesWide: eyes.eyesWide,
    open: mouth.open, round: mouth.round, narrow: mouth.narrow, wide: mouth.wide,
    smile: mouth.smile, frown: mouth.frown, head,
  };
}

/** `t` of the way from `a` to `b`. */
export function mixFaces(a: FaceKey, b: FaceKey, t: number): FaceKey {
  const out = { ...a, head: a.head.map((n, i) => n + (b.head[i] - n) * t) as Vec3 };
  for (const k of Object.keys(CALM_FACE) as (keyof FaceKey)[]) {
    if (k !== "head") out[k] = a[k] + (b[k] - a[k]) * t;
  }
  return out;
}

/** The face through a whole recording, or null when it was hardly seen (or not recorded). */
export function readFaces(
  frames: (FaceFrame | null | undefined)[],
  neutral: FaceFrame | null | undefined,
): FaceKey[] | null {
  const seen = frames.filter((f) => !!f);
  if (seen.length < frames.length * 0.4) return null;
  const rest = neutral ?? neutralFace(seen)!;
  let last = CALM_FACE;
  const keys = frames.map((f) => (last = f ? toFaceKey(f, rest, last) : last));
  // A light average over neighbours: removes flicker, keeps blinks.
  return keys.map((k, i) =>
    mixFaces(k, mixFaces(keys[Math.max(0, i - 1)], keys[Math.min(keys.length - 1, i + 1)], 0.5), 0.5),
  );
}

export const isFaceFrame = (value: unknown): value is FaceFrame => {
  const f = value as FaceFrame | null;
  return (
    !!f &&
    Array.isArray(f.parts) && f.parts.length === FACE_PARTS.length && f.parts.every(Number.isFinite) &&
    Array.isArray(f.head) && f.head.length === 3 && f.head.every(Number.isFinite)
  );
};
