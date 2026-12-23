/** Turns a recorded sign (points in space) into arm positions and hand shapes for the avatar. */
import * as THREE from "three";
import type { Finger, HandPose, Thumb, Vec3 } from "./aslPoses";
import type { ClipFrame, SignClip } from "./signClip";

export type Side = "left" | "right";

/** One arm at one moment, written as if it were a RIGHT arm (left arms are mirrored). */
export type ArmKey = {
  /** From the middle of the shoulders, in arm lengths. */
  wrist: Vec3;
  /** Direction the elbow points. */
  elbow: Vec3;
  hand: HandPose;
};
export type Motion = {
  duration: number;
  times: number[];
  left: ArmKey[] | null;
  right: ArmKey[] | null;
};

const BODY = {
  left: { shoulder: 0, elbow: 2, wrist: 4 },
  right: { shoulder: 1, elbow: 3, wrist: 5 },
} as const;

const v = (p: Vec3) => new THREE.Vector3(...p);
const arr = (p: THREE.Vector3): Vec3 => [p.x, p.y, p.z];
const mirror = (p: Vec3): Vec3 => [-p[0], p[1], p[2]];
const deg = THREE.MathUtils.radToDeg;
const clamp = THREE.MathUtils.clamp;

/**
 * Cut the still parts before and after the sign. People start and end in the same resting
 * position, so the sign is whatever happens between leaving it and coming back.
 */
export function trimClip(clip: SignClip): SignClip {
  const { frames } = clip;
  const MOVED = 0.07; // metres; above tracking jitter, below any real sign
  const STEADY = 3; // frames; a single misread frame is not movement
  /** Resting wrists: the middle value of a few frames, because any one of them can be off. */
  const resting = (few: ClipFrame[]) =>
    [4, 5].map((i) =>
      [0, 1, 2].map((axis) => few.map((f) => f.body[i][axis]).sort((a, b) => a - b)[few.length >> 1]),
    ) as Vec3[];
  /** Index of the first frame of a lasting movement away from the first frames of `list`. */
  const leaves = (list: ClipFrame[]) => {
    const rest = resting(list.slice(0, 5));
    const away = list.map((f) => rest.some((r, n) => v(f.body[4 + n]).distanceTo(v(r)) > MOVED));
    return away.findIndex((_, i) => i + STEADY <= away.length && away.slice(i, i + STEADY).every(Boolean));
  };
  const first = leaves(frames);
  const fromEnd = leaves([...frames].reverse());
  if (first < 0 || fromEnd < 0) return clip; // hardly any movement: keep everything
  const last = frames.length - 1 - fromEnd;
  if (last - first < 4) return clip;
  const kept = frames.slice(Math.max(0, first - 2), last + 3);
  return { ...clip, frames: kept.map((f) => ({ ...f, t: f.t - kept[0].t })) };
}

/**
 * Gaussian average over neighbouring frames. Because the whole recording exists already we can
 * look forwards as well as backwards, so this removes jitter without making the motion lag.
 */
function smooth(track: Vec3[][], sigma: number): Vec3[][] {
  const reach = Math.ceil(sigma * 2.5);
  return track.map((points, i) =>
    points.map((_, p) => {
      const sum = new THREE.Vector3();
      let total = 0;
      for (let j = Math.max(0, i - reach); j <= Math.min(track.length - 1, i + reach); j++) {
        const w = Math.exp(-((j - i) ** 2) / (2 * sigma * sigma));
        sum.addScaledVector(v(track[j][p]), w);
        total += w;
      }
      return arr(sum.divideScalar(total));
    }),
  );
}

/** Fill frames where the hand was lost: blend across gaps, hold at the ends. */
function fillGaps(track: (Vec3[] | null)[]): Vec3[][] | null {
  const seen = track.flatMap((h, i) => (h ? [i] : []));
  // Seen only for an instant: more likely a false detection than part of the sign.
  if (seen.length < Math.max(3, track.length * 0.15)) return null;
  return track.map((h, i) => {
    if (h) return h;
    const before = seen.findLast((s) => s < i) ?? seen[0];
    const after = seen.find((s) => s > i) ?? seen[seen.length - 1];
    const k = after === before ? 0 : clamp((i - before) / (after - before), 0, 1);
    return track[before]!.map((p, n) => arr(v(p).lerp(v(track[after]![n]), k)));
  });
}

/** Read finger angles and hand direction from 21 points of a (mirrored to) right hand. */
export function readHand(points: Vec3[]): HandPose {
  const p = points.map(v);
  // The hand's own axes: along the fingers, towards the thumb, and out of the palm.
  const f = p[9].clone().sub(p[0]).normalize();
  const across = p[5].clone().sub(p[17]);
  const palm = across.cross(f).normalize();
  const thumbSide = f.clone().cross(palm);
  const local = (a: number, b: number): Vec3 => {
    const d = p[b].clone().sub(p[a]).normalize();
    return [d.dot(f), d.dot(palm), d.dot(thumbSide)];
  };
  const bend = (a: number, b: number, c: number) =>
    deg(p[b].clone().sub(p[a]).angleTo(p[c].clone().sub(p[b])));

  const finger = (base: number): Finger => {
    const [along, out, side] = local(base, base + 1);
    const curl = deg(Math.atan2(out, Math.hypot(along, side) * Math.sign(along || 1)));
    // A folded finger has no measurable sideways angle, so fade the spread out with the curl.
    const flat = Math.max(0, Math.cos(THREE.MathUtils.degToRad(curl)));
    const spread = deg(Math.atan2(side, Math.max(along, 0.2))) * flat;
    return [
      clamp(curl, -20, 95),
      clamp(bend(base, base + 1, base + 2), 0, 110),
      clamp(bend(base + 1, base + 2, base + 3), 0, 75),
      clamp(spread, -25, 25),
    ];
  };
  const thumb: Thumb = [local(1, 2), local(2, 3), local(3, 4)];
  return {
    index: finger(5),
    middle: finger(9),
    ring: finger(13),
    little: finger(17),
    thumb,
    fingers: arr(f),
    palm: arr(palm),
  };
}

/** Turn a recording into arm positions and hand shapes that fit any avatar. */
export function toMotion(clip: SignClip): Motion {
  const body = smooth(clip.frames.map((f) => f.body), 1.6);
  // One arm length for the whole clip (median), so depth noise cannot make the avatar "breathe".
  const lengths = body
    .flatMap((b) =>
      (["left", "right"] as const).map((s) => {
        const { shoulder, elbow, wrist } = BODY[s];
        return v(b[shoulder]).distanceTo(v(b[elbow])) + v(b[elbow]).distanceTo(v(b[wrist]));
      }),
    )
    .sort((a, b) => a - b);
  const armLength = lengths[Math.floor(lengths.length / 2)] || 0.5;

  const arm = (side: Side): ArmKey[] | null => {
    const filled = fillGaps(clip.frames.map((f) => f[side]));
    if (!filled) return null; // hand never clearly seen: a one-handed sign
    const hands = smooth(filled, 1);
    const flip = side === "left" ? mirror : (p: Vec3) => p;
    const { shoulder, elbow, wrist } = BODY[side];
    return body.map((b, i) => {
      // Both wrists are measured from ONE point (between the shoulders) with one scale, so
      // hands that touch in the recording also touch on the avatar.
      const centre = v(b[0]).add(v(b[1])).multiplyScalar(0.5);
      const w = v(b[wrist]).sub(centre).divideScalar(armLength);
      const e = v(b[elbow]).sub(v(b[shoulder])).normalize();
      return { wrist: flip(arr(w)), elbow: flip(arr(e)), hand: readHand(hands[i].map(flip)) };
    });
  };

  const times = clip.frames.map((f) => f.t);
  return { duration: times[times.length - 1], times, left: arm("left"), right: arm("right") };
}
