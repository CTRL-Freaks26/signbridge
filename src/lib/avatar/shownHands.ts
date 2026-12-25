/**
 * The hands as the avatar shows them, worked out from a recording. Both the avatar (signMotion.ts)
 * and the Learn word check (wordCheck.ts) use this, so what the learner copies and what they are
 * marked against are the same movement. Kept free of 3D code: the check runs without the avatar.
 *
 * Three things happen to the raw recording first:
 *  - a hand seen only for an instant is a false detection, and is dropped;
 *  - frames where the tracker lost a hand are filled by blending across the gap;
 *  - when one hand is never seen but the wrists stay close, it is hidden inside the other one
 *    (clasped hands), so it gets the other hand's mirrored shape.
 * Then the points are smoothed a little, which removes tracking jitter.
 */
import type { Vec3 } from "./aslPoses";
import type { SignClip } from "./signClip";

/** Wrists this close (metres) while a hand is not seen: it is behind or inside the other one. */
export const HIDDEN_BY_OTHER = 0.25;

/** Left shoulder 0, right shoulder 1, left wrist 4, right wrist 5 in a frame's body points. */
const LEFT_WRIST = 4;
const RIGHT_WRIST = 5;

export const mirrorPoint = (p: Vec3): Vec3 => [-p[0], p[1], p[2]];

export const wristGap = (body: Vec3[]): number =>
  Math.hypot(
    body[LEFT_WRIST][0] - body[RIGHT_WRIST][0],
    body[LEFT_WRIST][1] - body[RIGHT_WRIST][1],
    body[LEFT_WRIST][2] - body[RIGHT_WRIST][2],
  );

/**
 * Gaussian average over neighbouring frames. Because the whole recording exists already we can
 * look forwards as well as backwards, so this removes jitter without making the motion lag.
 */
export function smoothTrack(track: Vec3[][], sigma: number): Vec3[][] {
  const reach = Math.ceil(sigma * 2.5);
  return track.map((points, i) =>
    points.map((_, p) => {
      const sum: Vec3 = [0, 0, 0];
      let total = 0;
      for (let j = Math.max(0, i - reach); j <= Math.min(track.length - 1, i + reach); j++) {
        const w = Math.exp(-((j - i) ** 2) / (2 * sigma * sigma));
        const q = track[j][p];
        sum[0] += q[0] * w;
        sum[1] += q[1] * w;
        sum[2] += q[2] * w;
        total += w;
      }
      return [sum[0] / total, sum[1] / total, sum[2] / total];
    }),
  );
}

/** Fill frames where the hand was lost: blend across gaps, hold at the ends. */
export function fillGaps(track: (Vec3[] | null)[]): Vec3[][] | null {
  const seen = track.flatMap((h, i) => (h ? [i] : []));
  // Seen only for an instant: more likely a false detection than part of the sign.
  if (seen.length < Math.max(3, track.length * 0.15)) return null;
  return track.map((h, i) => {
    if (h) return h;
    const before = seen.findLast((s) => s < i) ?? seen[0];
    const after = seen.find((s) => s > i) ?? seen[seen.length - 1];
    const k = after === before ? 0 : Math.min(Math.max((i - before) / (after - before), 0), 1);
    const a = track[before]!;
    const b = track[after]!;
    return a.map((p, n): Vec3 => [
      p[0] + (b[n][0] - p[0]) * k,
      p[1] + (b[n][1] - p[1]) * k,
      p[2] + (b[n][2] - p[2]) * k,
    ]);
  });
}

export type ShownHands = {
  /** The body points of every frame, smoothed. */
  body: Vec3[][];
  /** Every frame's 21 points of each hand, or null for a hand the sign does not use. */
  left: Vec3[][] | null;
  right: Vec3[][] | null;
};

/** The body and hands the avatar shows for `clip`, one entry per recorded frame. */
export function shownHands(clip: SignClip): ShownHands {
  const body = smoothTrack(
    clip.frames.map((f) => f.body),
    1.6,
  );
  let left = fillGaps(clip.frames.map((f) => f.left));
  let right = fillGaps(clip.frames.map((f) => f.right));
  // Clasped hands often look like ONE hand to the tracker. If the other one is never seen but
  // its wrist stays close, it is there: give it the mirrored shape. Otherwise the sign is
  // one-handed, and the unseen arm rests.
  const hidden = body.filter((b) => wristGap(b) < HIDDEN_BY_OTHER).length > body.length * 0.3;
  if (hidden) {
    left ??= right?.map((h) => h.map(mirrorPoint)) ?? null;
    right ??= left?.map((h) => h.map(mirrorPoint)) ?? null;
  }
  return { body, left: left && smoothTrack(left, 1), right: right && smoothTrack(right, 1) };
}
