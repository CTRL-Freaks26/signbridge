/**
 * The file format of a recorded sign. Kept free of 3D code, because the main page needs it
 * before (and often without) loading the avatar. signMotion.ts turns a clip into motion.
 *
 * The file stores what MediaPipe saw (points, in metres), not the avatar's joint angles.
 * If that conversion improves later, every sign already recorded improves with it.
 */
import type { Vec3 } from "./aslPoses";
import { isFaceFrame, type FaceFrame } from "./face";

export type SignLanguage = "asl" | "usl";

/**
 * One video frame. All points are [x, y, z] in metres from the signer's own point of view:
 * +x = their left, +y = up, +z = towards the camera (the same axes as the avatar).
 */
export type ClipFrame = {
  /** Seconds from the start of the clip. */
  t: number;
  /** Left shoulder, right shoulder, left elbow, right elbow, left wrist, right wrist. */
  body: Vec3[];
  /** 21 hand points around the hand's own centre, or null when the hand was not seen. */
  left: Vec3[] | null;
  right: Vec3[] | null;
  /** Missing in recordings made before faces were read. */
  face?: FaceFrame | null;
};

export type SignClip = {
  version: 1;
  language: SignLanguage;
  word: string;
  frames: ClipFrame[];
  /** The fingers weave together when the hands meet. Set by the signer: a camera cannot see it. */
  interlock?: boolean;
  /** The signer's face at rest; expression is measured from here. */
  neutral?: FaceFrame | null;
};

export function isSignClip(value: unknown): value is SignClip {
  const c = value as SignClip | null;
  const points = (list: unknown, n: number) =>
    Array.isArray(list) &&
    list.length === n &&
    list.every((p) => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite));
  return (
    !!c &&
    c.version === 1 &&
    (c.language === "asl" || c.language === "usl") &&
    (!c.neutral || isFaceFrame(c.neutral)) &&
    typeof c.word === "string" &&
    (c.interlock === undefined || typeof c.interlock === "boolean") &&
    Array.isArray(c.frames) &&
    c.frames.length > 1 &&
    c.frames.every(
      (f) =>
        Number.isFinite(f.t) &&
        points(f.body, 6) &&
        (!f.face || isFaceFrame(f.face)) &&
        (f.left === null || points(f.left, 21)) &&
        (f.right === null || points(f.right, 21)),
    )
  );
}
