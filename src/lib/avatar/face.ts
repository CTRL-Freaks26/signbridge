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
  /**
   * The lips, measured from the face points: gap between them, width, and height of both lips
   * together, all divided by the distance between the eyes. The scores above miss small mouth
   * movements, and mouthed words are mostly small. Null when covered; missing in older recordings.
   */
  lips?: Vec3 | null;
};

/** What the avatar's face should do; each weight is 0..1. */
export type FaceKey = {
  browUp: number;
  browDown: number;
  browWorried: number;
  eyesClosed: number;
  eyesWide: number;
  /** Mouth shapes, as in the vowels: "a", "o", "u", "ee" and "eh". */
  open: number;
  round: number;
  narrow: number;
  wide: number;
  half: number;
  /** Smiling with a wide open mouth, as in laughing. `smile` is with (nearly) closed lips. */
  grin: number;
  smile: number;
  frown: number;
  head: Vec3;
};
export const CALM_FACE: FaceKey = {
  browUp: 0, browDown: 0, browWorried: 0, eyesClosed: 0, eyesWide: 0,
  open: 0, round: 0, narrow: 0, wide: 0, half: 0, grin: 0, smile: 0, frown: 0, head: [0, 0, 0],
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
  /** Width of the picture divided by its height. */
  aspect: number,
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
  // For the mouth, look closely around the lips: many signs are made right in front of the chin.
  const lipXs = [outline[61].x, outline[291].x];
  const lipYs = [outline[0].y, outline[17].y];
  const nearX = (Math.max(...lipXs) - Math.min(...lipXs)) * 0.2;
  const nearY = (nearX * aspect) * 1.5;
  const mouthCovered = hands.flat().some(
    (p) =>
      p.x > Math.min(...lipXs) - nearX && p.x < Math.max(...lipXs) + nearX &&
      p.y > Math.min(...lipYs) - nearY && p.y < Math.max(...lipYs) + nearY,
  );
  const eyesCovered = points.filter((p) => p.y <= nose).length >= 2;
  // Distances in space, so turning the head does not make the mouth look narrower.
  const apart = (a: number, b: number) =>
    Math.hypot(
      (outline[a].x - outline[b].x) * aspect,
      outline[a].y - outline[b].y,
      (outline[a].z - outline[b].z) * aspect,
    );
  const eyes = apart(33, 263);
  const lips: Vec3 = [round(apart(13, 14) / eyes, 3), round(apart(61, 291) / eyes, 3), round(apart(0, 17) / eyes, 3)];
  return {
    lips: mouthCovered ? null : lips,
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
  const lips = frames.flatMap((f) => (f.lips ? [f.lips] : []));
  return {
    parts: FACE_PARTS.map((_, i) => {
      const seen = frames.map((f) => f.parts[i]).filter((n) => n !== COVERED);
      // At most half: someone who starts with raised eyebrows must not lose them entirely.
      return seen.length ? Math.min(middle(seen), 0.5) : 0;
    }),
    head: [0, 1, 2].map((axis) => middle(frames.map((f) => f.head[axis]))) as Vec3,
    lips: lips.length ? ([0, 1, 2].map((i) => middle(lips.map((l) => l[i]))) as Vec3) : null,
  };
}

/** Choose the vowel shapes from how far the lips are apart and how wide they are. */
function readLips([gap, width]: Vec3, neutral: Vec3 | null | undefined, smile: number) {
  const [restGap, restWidth] = neutral ?? [0.01, 0.6];
  // Mouthing opens the lips far less than shouting, so small gaps count for more than their share.
  const gapNow = Math.max(0, gap - Math.min(restGap, 0.05) - 0.012);
  const apart = clamp01((gapNow / 0.27) ** 0.65);
  const change = width / restWidth - 1;
  const pursed = clamp01((-change - 0.03) / 0.17);
  const spread = clamp01((change - 0.02) / 0.13);
  // Lips half apart without pursing make "eh"; only a really open mouth makes "a".
  const wideOpen = clamp01((apart - 0.35) / 0.4);
  const relaxed = apart * (1 - pursed);
  // Beyond talking: shouting, laughing, or an "aah".
  const gape = clamp01((gapNow - 0.22) / 0.25);
  const flat = 0.5 * spread * (1 - gape);
  const grin = smile * wideOpen;
  return {
    // 0.7 is a clear "a". The rest is kept for gaping; a grin opens the mouth by itself too.
    open: relaxed * wideOpen * (1 - flat) * (0.7 - 0.1 * grin + 0.3 * gape * (1 - grin)),
    half: relaxed * (1 - wideOpen) + relaxed * wideOpen * flat,
    grin: 0.8 * grin,
    smile: smile * (1 - wideOpen),
    // Pursed lips stick out. The avatar's cannot, so show them as a small round opening.
    round: apart * pursed + 0.3 * pursed * (1 - apart),
    narrow: 0.7 * pursed * (1 - apart),
    wide: spread * (1 - apart) * 0.6,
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
  const smile = score(1.1, "mouthSmileLeft", "mouthSmileRight");
  const mouth = covered("jawOpen")
    ? before
    : {
        ...(face.lips
          ? readLips(face.lips, neutral.lips, smile)
          : {
              open: score(1, "jawOpen"),
              round: score(1.3, "mouthFunnel"),
              narrow: score(1, "mouthPucker"),
              wide: score(1.3, "mouthStretchLeft", "mouthStretchRight"),
              half: 0,
              grin: 0,
              smile,
            }),
        frown: score(1.5, "mouthFrownLeft", "mouthFrownRight"),
      };
  return {
    browUp: eyes.browUp, browDown: eyes.browDown, browWorried: eyes.browWorried,
    eyesClosed: eyes.eyesClosed, eyesWide: eyes.eyesWide,
    open: mouth.open, round: mouth.round, narrow: mouth.narrow, wide: mouth.wide, half: mouth.half,
    grin: mouth.grin, smile: mouth.smile, frown: mouth.frown, head,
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
  // A light average over neighbours: removes flicker, keeps blinks and quick lips.
  return keys.map((k, i) =>
    mixFaces(k, mixFaces(keys[Math.max(0, i - 1)], keys[Math.min(keys.length - 1, i + 1)], 0.5), 0.35),
  );
}

export const isFaceFrame = (value: unknown): value is FaceFrame => {
  const f = value as FaceFrame | null;
  return (
    !!f &&
    Array.isArray(f.parts) && f.parts.length === FACE_PARTS.length && f.parts.every(Number.isFinite) &&
    (!f.lips || (Array.isArray(f.lips) && f.lips.length === 3 && f.lips.every(Number.isFinite))) &&
    Array.isArray(f.head) && f.head.length === 3 && f.head.every(Number.isFinite)
  );
};
