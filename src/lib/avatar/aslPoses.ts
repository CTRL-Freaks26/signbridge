/**
 * ASL fingerspelling as data: one hand shape per letter/digit, for the RIGHT hand.
 *
 * Shapes are written as joint angles rather than recorded landmarks. Angles have no webcam
 * noise, fit any avatar whatever its hand size, and blend cleanly from one letter to the next.
 *
 * Nothing here knows about 3D libraries. Another language (e.g. Ugandan Sign Language) is
 * another file exporting a PoseSet; the avatar code does not change.
 *
 * These were written from reference descriptions and checked by eye on the avatar. A fluent
 * signer must review them before anyone learns from them.
 */

export type Vec3 = [number, number, number];

/** Degrees: knuckle, middle joint, end joint (0 = straight), and spread (+ = towards the thumb). */
export type Finger = [knuckle: number, middle: number, end: number, spread?: number];

/**
 * Direction of each thumb bone, base to tip, in the hand's own frame:
 * [towards fingertips, out of the palm, towards the thumb side].
 * The thumb moves in too many directions for "curl" angles to be readable.
 */
export type Thumb = [Vec3, Vec3, Vec3];

/** A step of a moving letter. `at` is 0..1 through the movement; `move` is in palm lengths. */
export type MotionKey = { at: number; move: Vec3; fingers?: Vec3; palm?: Vec3 };

export type HandPose = {
  index: Finger;
  middle: Finger;
  ring: Finger;
  little: Finger;
  thumb: Thumb;
  /**
   * Where the fingers and the palm point, in avatar space: +x = the signer's left,
   * +y = up, +z = towards the viewer. Defaults: fingers up, palm to the viewer.
   */
  fingers?: Vec3;
  palm?: Vec3;
  /** Shift of the wrist from the usual signing spot, in palm lengths. */
  offset?: Vec3;
  /** Only for letters that are drawn in the air (J, Z). */
  motion?: MotionKey[];
  /** Drawn in one flowing line, without a stop at every step. */
  flowing?: boolean;
};

export type PoseSet = Record<string, HandPose>;

const STRAIGHT: Finger = [0, 0, 0];
const FIST: Finger = [85, 100, 60];

const THUMB_BESIDE: Thumb = [[0.65, 0.35, 0.65], [0.95, 0.25, 0.1], [1, 0.05, 0]];
const THUMB_OUT: Thumb = [[0.5, 0.15, 0.85], [0.3, 0, 0.95], [0.2, 0, 1]];
const THUMB_ACROSS_PALM: Thumb = [[0.6, 0.7, 0.35], [0.55, 0.4, -0.7], [0.35, 0.05, -0.95]];
const THUMB_OVER_FIST: Thumb = [[0.55, 0.8, 0.35], [0.6, 0.6, -0.5], [0.15, -0.1, -1]];
/** Thumb under the folded index finger, tip poking out before the middle finger. */
const THUMB_TUCKED: Thumb = [[0.65, 0.32, 0.65], [0.74, -0.05, -0.67], [0.75, 0.62, -0.2]];

/** Palm turned to the signer's left, so the viewer sees the C/O outline from the side. */
const SIDE_PALM: Vec3 = [0.8, 0, 0.6];
const TO_LEFT: Vec3 = [1, 0, 0];
const TO_SIGNER: Vec3 = [0, 0, -1];

const G: HandPose = {
  index: STRAIGHT,
  middle: FIST,
  ring: FIST,
  little: FIST,
  thumb: [[0.65, 0.35, 0.65], [0.95, 0.2, 0.25], [1, 0.05, 0.1]],
  fingers: TO_LEFT,
  palm: TO_SIGNER,
  offset: [-0.6, 0.6, 0],
};

const K: HandPose = {
  index: [0, 0, 0, 4],
  middle: [40, 0, 0, -2],
  ring: FIST,
  little: FIST,
  thumb: [[0.7, 0.55, 0.45], [0.95, 0.3, -0.1], [1, 0.1, -0.1]],
};

const O: HandPose = {
  index: [48, 58, 35],
  middle: [50, 60, 35],
  ring: [52, 62, 35],
  little: [54, 62, 35],
  thumb: [[0.54, 0.75, 0.38], [0.8, 0.44, -0.4], [0.74, -0.44, -0.51]],
  palm: SIDE_PALM,
};

const I: HandPose = {
  index: FIST,
  middle: FIST,
  ring: FIST,
  little: STRAIGHT,
  thumb: THUMB_OVER_FIST,
};

const V: HandPose = {
  index: [0, 0, 0, 10],
  middle: [0, 0, 0, -10],
  ring: FIST,
  little: FIST,
  thumb: THUMB_OVER_FIST,
};

const W: HandPose = {
  index: [0, 0, 0, 12],
  middle: STRAIGHT,
  ring: [0, 0, 0, -12],
  little: [80, 85, 45, 10],
  thumb: [[0.55, 0.8, 0.3], [0.5, 0.55, -0.65], [0.3, 0.1, -0.95]],
};

const F: HandPose = {
  index: [55, 60, 25],
  middle: [5, 0, 0, 2],
  ring: [0, 0, 0, -8],
  little: [0, 0, 0, -18],
  thumb: [[0.37, 0.89, 0.26], [0.95, 0.28, -0.09], [0.7, -0.64, -0.32]],
};

const D: HandPose = {
  index: STRAIGHT,
  middle: [58, 70, 35],
  ring: [62, 72, 35],
  little: [66, 74, 35],
  thumb: [[0.49, 0.83, 0.28], [0.86, 0.26, -0.44], [0.36, -0.61, -0.7]],
};

export const ASL_POSES: PoseSet = {
  A: { index: FIST, middle: FIST, ring: FIST, little: FIST, thumb: THUMB_BESIDE },
  B: { index: STRAIGHT, middle: STRAIGHT, ring: STRAIGHT, little: STRAIGHT, thumb: THUMB_ACROSS_PALM },
  C: {
    index: [28, 45, 25],
    middle: [30, 45, 25],
    ring: [32, 45, 25],
    little: [34, 45, 25],
    thumb: [[0.4, 0.85, 0.3], [0.7, 0.7, -0.1], [0.95, 0.2, -0.15]],
    palm: SIDE_PALM,
  },
  D,
  E: {
    index: [35, 105, 60],
    middle: [35, 105, 60],
    ring: [35, 105, 60],
    little: [35, 105, 60],
    thumb: THUMB_ACROSS_PALM,
  },
  F,
  G,
  H: { ...G, middle: STRAIGHT, thumb: THUMB_OVER_FIST },
  I,
  // Drawn as the signer sees it: down, then hooking to their left while the palm turns in.
  J: {
    ...I,
    flowing: true,
    motion: [
      { at: 0, move: [-0.4, 0.8, 0] },
      { at: 0.5, move: [-0.4, -1, 0] },
      { at: 0.64, move: [-0.2, -1.4, 0], fingers: [0.05, 1, 0.1], palm: [0.4, 0, 0.9] },
      { at: 0.78, move: [0.35, -1.55, 0], fingers: [0.15, 1, 0.1], palm: [0.8, 0, 0.6] },
      { at: 0.9, move: [0.9, -1.3, 0], fingers: [0.25, 1, 0.1], palm: [1, 0, 0.1] },
      { at: 1, move: [1.15, -0.75, 0], fingers: [0.3, 1, 0], palm: [0.9, 0, -0.4] },
    ],
  },
  K,
  L: { index: STRAIGHT, middle: FIST, ring: FIST, little: FIST, thumb: THUMB_OUT },
  M: {
    index: [62, 78, 15],
    middle: [62, 78, 15],
    ring: [62, 78, 15],
    little: FIST,
    thumb: [[0.65, 0.45, 0.6], [0.6, 0.05, -0.8], [0.5, 0.35, -0.8]],
  },
  N: {
    index: [62, 78, 15],
    middle: [62, 78, 15],
    ring: FIST,
    little: FIST,
    thumb: [[0.65, 0.42, 0.6], [0.66, 0, -0.75], [0.6, 0.3, -0.75]],
  },
  O,
  P: { ...K, fingers: [0.45, -0.75, 0.45], palm: [0.2, -0.45, -0.85], offset: [-0.3, 1.5, 0] },
  Q: { ...G, fingers: [0.25, -0.95, 0.2], palm: [0.3, -0.1, -0.95], offset: [0, 1.5, 0] },
  R: {
    index: [8, 0, 0, -9],
    middle: [-4, 0, 0, 9],
    ring: FIST,
    little: FIST,
    thumb: THUMB_OVER_FIST,
  },
  S: { index: FIST, middle: FIST, ring: FIST, little: FIST, thumb: THUMB_OVER_FIST },
  T: { index: [48, 90, 20], middle: FIST, ring: FIST, little: FIST, thumb: THUMB_TUCKED },
  U: { index: STRAIGHT, middle: STRAIGHT, ring: FIST, little: FIST, thumb: THUMB_OVER_FIST },
  V,
  W,
  X: { index: [10, 85, 45], middle: FIST, ring: FIST, little: FIST, thumb: THUMB_OVER_FIST },
  Y: { index: FIST, middle: FIST, ring: FIST, little: [0, 0, 0, -20], thumb: THUMB_OUT },
  // The signer draws a Z they can read, so on screen it appears mirrored. That is correct.
  Z: {
    index: STRAIGHT,
    middle: FIST,
    ring: FIST,
    little: FIST,
    thumb: THUMB_OVER_FIST,
    fingers: [0, 0.8, 0.6],
    palm: [0, -0.6, 0.8],
    motion: [
      { at: 0, move: [0.7, 0.4, 0] },
      { at: 0.3, move: [-0.7, 0.4, 0] },
      { at: 0.65, move: [0.7, -0.8, 0] },
      { at: 1, move: [-0.7, -0.8, 0] },
    ],
  },
  "0": O,
  // 1-5 are signed with the palm towards the signer.
  "1": { index: STRAIGHT, middle: FIST, ring: FIST, little: FIST, thumb: THUMB_OVER_FIST, palm: TO_SIGNER },
  "2": { ...V, palm: TO_SIGNER },
  "3": { ...V, thumb: THUMB_OUT, palm: TO_SIGNER },
  "4": {
    index: [0, 0, 0, 10],
    middle: [0, 0, 0, 3],
    ring: [0, 0, 0, -5],
    little: [0, 0, 0, -14],
    thumb: THUMB_ACROSS_PALM,
    palm: TO_SIGNER,
  },
  "5": {
    index: [0, 0, 0, 12],
    middle: [0, 0, 0, 3],
    ring: [0, 0, 0, -7],
    little: [0, 0, 0, -18],
    thumb: THUMB_OUT,
    palm: TO_SIGNER,
  },
  // 6-9: the thumb touches the little, ring, middle, then index finger.
  "6": { ...W, little: [58, 65, 30, 8], thumb: [[0.71, 0.7, -0.12], [0.51, 0.22, -0.83], [0.25, -0.53, -0.81]] },
  "7": {
    index: [0, 0, 0, 10],
    middle: [0, 0, 0, 2],
    ring: [58, 65, 30],
    little: [0, 0, 0, -14],
    thumb: [[0.64, 0.76, 0.11], [0.69, 0.32, -0.65], [0.35, -0.58, -0.74]],
  },
  "8": {
    index: [0, 0, 0, 10],
    middle: [56, 63, 28],
    ring: [0, 0, 0, -5],
    little: [0, 0, 0, -14],
    thumb: [[0.44, 0.87, 0.24], [0.81, 0.41, -0.42], [0.65, -0.53, -0.55]],
  },
  "9": F,
};

/** Loose, half-open hand: used between words and when the avatar rests. */
export const RELAXED: HandPose = {
  index: [18, 22, 12, 3],
  middle: [22, 26, 14],
  ring: [26, 28, 14, -2],
  little: [30, 30, 14, -5],
  thumb: [[0.6, 0.45, 0.65], [0.85, 0.4, 0.3], [0.95, 0.25, 0.1]],
};
