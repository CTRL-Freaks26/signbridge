/**
 * What the signer does while nobody asks for a sign: looks around, waves now and then, listens,
 * and reacts when touched. It only says where the arms, face and head should be; Signer moves
 * them there, and leaves smoothly when a real sign begins.
 *
 * Careful with new gestures: many everyday ones are signs. A wagging index finger is WHERE in
 * ASL, for example. A deaf viewer must never have to guess whether she is saying something.
 */
import { ASL_POSES, RELAXED, type HandPose, type Vec3 } from "./aslPoses";
import { CALM_FACE, type FaceKey } from "./face";
import type { ArmKey, LivePose } from "./signMotion";

/** Where she was touched. "air" is next to her. */
export type Touch = "head" | "arm" | "body" | "air";

type Look = { left?: ArmKey; right?: ArmKey; face?: Partial<FaceKey> };
/** `at` is 0..1 through the gesture, `t` its seconds. */
type Gesture = { seconds: number; look: (at: number, t: number) => Look };

const OPEN = ASL_POSES["5"];
/** Arms are written as a right arm: -x is outwards, on the left one too. */
const arm = (wrist: Vec3, fingers: Vec3, palm: Vec3, hand: HandPose = OPEN): ArmKey => ({
  wrist,
  elbow: [-0.6, -1, -0.2],
  hand: { ...hand, fingers, palm },
});
const swing = (t: number, perSecond: number) => Math.sin(t * perSecond * Math.PI * 2);
/** Rises from 0 to 1 and back over a gesture, so the face does not switch on and off. */
const swell = (at: number) => Math.sin(Math.min(Math.max(at, 0), 1) * Math.PI);

const wave: Gesture = {
  seconds: 2.4,
  look: (at, t) => ({
    right: arm([-0.55, 0.12, 0.35], [-0.1 + 0.5 * swing(t, 1.6), 1, 0], [0, 0, 1]),
    face: { smile: 0.9, browUp: 0.35 * swell(at), head: [0, 0, 7 * swell(at)] },
  }),
};
const highFive: Gesture = {
  seconds: 1.9,
  look: (at) => ({
    // Up, a push towards the viewer, and back.
    right: arm([-0.45, 0.14, at > 0.35 && at < 0.6 ? 0.75 : 0.3], [0, 1, 0], [0, 0, 1]),
    face: { grin: 0.7 * swell(at), browUp: 0.5, head: [-3, 0, 4] },
  }),
};
const enjoy: Gesture = {
  seconds: 2.2,
  look: (at, t) => ({
    face: { eyesClosed: at > 0.1 && at < 0.85 ? 1 : 0, smile: 1, head: [6 * swell(at), 0, 9 * swing(t, 0.7)] },
  }),
};
const startle: Gesture = {
  seconds: 1.7,
  look: (at) => {
    const hands = at < 0.7 ? arm([-0.5, -0.12, 0.42], [-0.15, 1, 0.1], [0, 0, 1]) : undefined;
    return {
      left: hands,
      right: hands,
      face:
        at < 0.5
          ? { eyesWide: 1, browUp: 1, round: 0.6, head: [-6, 0, 0] }
          : { smile: 1, browUp: 0.3, head: [2, 0, 5] },
    };
  },
};
const giggle: Gesture = {
  seconds: 2.4,
  look: (at, t) => ({
    face: {
      grin: 0.9 * swell(at),
      eyesClosed: swell(at) > 0.4 ? 1 : 0,
      browUp: 0.3,
      head: [5 + 3 * swing(t, 3.5), 0, 6 * swing(t, 0.8)],
    },
  }),
};
const handsTogether: Gesture = {
  seconds: 5,
  look: (at) => ({
    left: arm([-0.24, -0.66, 0.46], [0.85, -0.35, 0.25], [0.2, 0, -1], RELAXED),
    right: arm([-0.24, -0.62, 0.55], [0.85, -0.35, 0.25], [0.2, 0, -1], RELAXED),
    face: { smile: 0.4, head: [0, 0, 5 * swell(at)] },
  }),
};
const glance = (turn: number, nod: number): Gesture => ({
  seconds: 2.6,
  look: (at) => ({ face: { smile: 0.25, browUp: 0.15, head: [nod * swell(at), turn * swell(at), 0] } }),
});

const PASTIMES = [glance(20, -4), handsTogether, glance(-18, 3), wave];
const REACTIONS: Record<Touch, Gesture[]> = {
  head: [enjoy, giggle],
  arm: [highFive, wave],
  body: [startle],
  air: [wave],
};
/** This many touches, each within this many seconds of the last, are tickling. */
const TICKLES = 3;
const TICKLE_S = 1.2;

const clamp = (n: number) => Math.min(Math.max(n, -1), 1);

export class Company {
  /** She pays attention while someone speaks to her. */
  listening = false;
  /** Without movement of her own: for people who asked their device for less motion. */
  still = false;
  private time = 0;
  private gesture: Gesture | null = null;
  private began = 0;
  private nextPastime = 0.8; // soon after appearing she waves
  private pastime = PASTIMES.length - 1;
  private nextBlink = 2;
  private lastTouch = -10;
  private touches = 0;
  private turn = 0;
  private nod = 0;
  private goal = { x: 0, y: 0, until: 0 };

  /** Look at a point: -1..1 from her middle, x to the viewer's right and y up. */
  lookAt(x: number, y: number): void {
    this.goal = { x: clamp(x), y: clamp(y), until: this.time + 3 };
  }

  touch(where: Touch): void {
    this.touches = this.time - this.lastTouch < TICKLE_S ? this.touches + 1 : 1;
    this.lastTouch = this.time;
    const options = REACTIONS[where];
    const next = this.touches >= TICKLES ? giggle : options[(this.touches - 1) % options.length];
    // More tickling keeps a giggle going instead of starting it again each time.
    if (next === giggle && this.gesture === giggle && this.time - this.began < 1.4) return;
    this.begin(next);
  }

  /** She is in the middle of a gesture. */
  get reacting(): boolean {
    return this.gesture !== null;
  }

  /** She is looking at something, or turning back from it. */
  get looking(): boolean {
    return this.time < this.goal.until + 1;
  }

  /** How far her head turns towards the pointer while she does something else: [nod, turn]. */
  glance(dt: number): [number, number] {
    this.time += dt;
    this.turnHead(dt);
    return [this.nod, this.turn];
  }

  private turnHead(dt: number): void {
    const watching = this.time < this.goal.until && !this.still && !this.listening;
    const ease = 1 - Math.exp(-dt * 5);
    this.turn += ((watching ? this.goal.x * 18 : 0) - this.turn) * ease;
    this.nod += ((watching ? -this.goal.y * 14 : 0) - this.nod) * ease;
  }

  /** Back from signing: wait a moment before doing anything else. */
  settle(): void {
    this.gesture = null;
    this.nextPastime = this.time + 4;
  }

  private begin(gesture: Gesture): void {
    this.gesture = gesture;
    this.began = this.time;
    this.nextPastime = this.time + gesture.seconds + 4 + Math.random() * 4;
  }

  /** Her pose `dt` seconds after the last one. */
  next(dt: number): LivePose {
    this.time += dt;
    const { time } = this;
    if (this.gesture && time - this.began > this.gesture.seconds) this.gesture = null;
    if (!this.gesture && !this.listening && !this.still && time > this.nextPastime) {
      this.begin(PASTIMES[this.pastime]);
      this.pastime = (this.pastime + 1) % PASTIMES.length;
    }

    const t = time - this.began;
    const look = this.gesture?.look(t / this.gesture.seconds, t) ?? {};
    this.turnHead(dt);

    const waiting: Partial<FaceKey> = this.listening
      ? // A nod every few seconds: "go on".
        { smile: 0.25, browUp: 0.45, head: [this.still ? 0 : 5 * Math.max(0, swing(time, 0.35)) ** 6, 0, 9] }
      : { smile: 0.3 };
    const face: FaceKey = { ...CALM_FACE, ...waiting, ...look.face };
    const [nod, turn, tilt] = face.head;
    face.head = [nod + this.nod, turn + this.turn, tilt];

    const sinceBlink = time - this.nextBlink;
    if (sinceBlink > 0.2) this.nextBlink = time + 2 + Math.random() * 3;
    else if (sinceBlink > 0 && !face.eyesWide) {
      face.eyesClosed = Math.max(face.eyesClosed, 1 - Math.abs(sinceBlink - 0.08) / 0.08);
    }
    return { left: look.left ?? null, right: look.right ?? null, together: null, face };
  }
}
