/**
 * Moves a VRM avatar's arms and hands: single hand shapes (fingerspelling) and recorded signs.
 *
 * VRM is a standard for humanoid avatars: every file names its bones the same way, and
 * three-vrm's "normalized" bones all start unrotated in a T-pose. So the maths below works
 * for any VRM 1.0 file, and swapping the character is only a file change.
 *
 * T-pose reference for the RIGHT hand (avatar faces +z, its right side is -x):
 *   fingers point to -x, the palm faces -y, the thumb side faces +z.
 * The LEFT arm is computed as a right arm in a mirror (x flipped) and flipped back when the
 * bones are set, so there is only one set of formulas.
 */
import * as THREE from "three";
import {
  VRMExpression,
  VRMExpressionMorphTargetBind,
  type VRM,
  type VRMHumanBoneName,
} from "@pixiv/three-vrm";
import { RELAXED, type Finger, type HandPose, type PoseSet, type Vec3 } from "./aslPoses";
import { CALM_FACE, mixFaces, type FaceKey } from "./face";
import type { Span } from "./sentence";
import type { ArmKey, LivePose, Motion, Side, Together } from "./signMotion";

const FINGERS = ["Index", "Middle", "Ring", "Little"] as const;
const JOINTS = ["Proximal", "Intermediate", "Distal"] as const;
const THUMB_JOINTS = ["Metacarpal", "Proximal", "Distal"] as const;

const RAD = Math.PI / 180;
const X = new THREE.Vector3(1, 0, 0);
const Y = new THREE.Vector3(0, 1, 0);
const Z = new THREE.Vector3(0, 0, 1);

/** Share of a letter's time spent moving into it; the rest is held so it can be read. */
const BLEND_SHARE = 0.45;
const MAX_BLEND_S = 0.35;
const REST_BLEND_S = 0.7;

/** Everything that is blended, in right-arm space. The arm itself is solved from `wrist`. */
type State = {
  wrist: THREE.Vector3;
  /** Direction the elbow points. */
  elbow: THREE.Vector3;
  hand: THREE.Quaternion; // orientation in avatar space
  joints: THREE.Quaternion[]; // 12 finger joints, then 3 thumb joints
};

const vec = (v: Vec3) => new THREE.Vector3(...v);
/** Starts and stops gently. */
const ease = (t: number) => t * t * (3 - 2 * t);
const ELBOW_DOWN: Vec3 = [-0.45, -1, -0.25];

const copy = (s: State): State => ({
  wrist: s.wrist.clone(),
  elbow: s.elbow.clone(),
  hand: s.hand.clone(),
  joints: s.joints.map((q) => q.clone()),
});

function mix(out: State, a: State, b: State, t: number): void {
  out.wrist.lerpVectors(a.wrist, b.wrist, t);
  out.elbow.lerpVectors(a.elbow, b.elbow, t);
  out.hand.slerpQuaternions(a.hand, b.hand, t);
  out.joints.forEach((q, i) => q.slerpQuaternions(a.joints[i], b.joints[i], t));
}

/** Fingers bent over the back of the other hand, as when the fingers are woven together. */
const WOVEN: HandPose = {
  index: [38, 58, 25],
  middle: [38, 58, 25],
  ring: [38, 58, 25],
  little: [38, 58, 25],
  thumb: [[0.75, 0.35, 0.55], [0.75, 0.6, 0.2], [0.6, 0.8, 0]],
};

/** Orientation that points the T-pose hand's fingers along `fingers` with the palm facing `palm`. */
function handOrientation(fingers: Vec3, palm: Vec3): THREE.Quaternion {
  const f = vec(fingers).normalize();
  // Only the part of `palm` perpendicular to the fingers is meaningful.
  const p = vec(palm).addScaledVector(f, -vec(palm).dot(f)).normalize();
  const thumbSide = f.clone().cross(p);
  return new THREE.Quaternion().setFromRotationMatrix(
    new THREE.Matrix4().makeBasis(f.negate(), p.negate(), thumbSide),
  );
}

/** One arm: its bones, its measurements, and the state it is blending through. */
class Arm {
  readonly current: State;
  from: State;
  target: State;
  /** Seconds to get from `from` to `target`. */
  blend = REST_BLEND_S;
  /** Wrist speed when leaving `from` and when arriving at `target`, per second. */
  readonly leaving = new THREE.Vector3();
  readonly arriving = new THREE.Vector3();
  private readonly lastWrist = new THREE.Vector3();
  private readonly velocity = new THREE.Vector3();
  /** Palm length: the unit for `offset` and `move`, so poses fit any avatar size. */
  readonly palm: number;
  readonly reach: number;
  private readonly shoulder: THREE.Vector3;
  private readonly upperLength: number;
  private readonly lowerLength: number;
  private readonly upper: THREE.Object3D;
  private readonly lower: THREE.Object3D;
  private readonly hand: THREE.Object3D;
  private readonly jointNodes: THREE.Object3D[];
  private readonly thumbRest: THREE.Vector3[];
  private readonly mirrored: boolean;

  constructor(vrm: VRM, side: Side) {
    this.mirrored = side === "left";
    const node = (name: string) => {
      const found = vrm.humanoid.getNormalizedBoneNode(`${side}${name}` as VRMHumanBoneName);
      // Finger bones are optional in VRM, but an avatar without them cannot sign.
      if (!found) throw new Error(`Avatar has no "${side}${name}" bone, so it cannot sign.`);
      return found;
    };
    this.upper = node("UpperArm");
    this.lower = node("LowerArm");
    this.hand = node("Hand");
    const thumb = THUMB_JOINTS.map((j) => node(`Thumb${j}`));
    this.jointNodes = [...FINGERS.flatMap((f) => JOINTS.map((j) => node(f + j))), ...thumb];

    // Each bone's length/direction is the position of the next bone relative to it.
    this.upperLength = this.lower.position.length();
    this.lowerLength = this.hand.position.length();
    this.reach = this.upperLength + this.lowerLength;
    this.palm = node("MiddleProximal").position.length();
    this.shoulder = this.flip(this.upper.getWorldPosition(new THREE.Vector3()));
    const toProximal = this.flip(thumb[1].position.clone()).normalize();
    const toDistal = this.flip(thumb[2].position.clone()).normalize();
    // There is no fingertip bone; the thumb is straight at rest, so reuse the last direction.
    this.thumbRest = [toProximal, toDistal, toDistal.clone()];

    this.target = this.restState();
    this.current = copy(this.target);
    this.from = copy(this.target);
  }

  /** Into or out of the mirror (it is its own inverse). Changes and returns the argument. */
  private flip(v: THREE.Vector3): THREE.Vector3 {
    if (this.mirrored) v.x = -v.x;
    return v;
  }
  private flipQ(q: THREE.Quaternion): THREE.Quaternion {
    return this.mirrored ? q.set(q.x, -q.y, -q.z, q.w) : q;
  }

  /** Leave from where the arm IS, so interrupting a sign never makes it jump. */
  aim(target: State, blend: number): void {
    this.from = copy(this.current);
    this.target = target;
    this.blend = blend;
    this.leaving.set(0, 0, 0);
    this.arriving.set(0, 0, 0);
  }

  /** Do not stop between two signs: leave at the speed the hand has, arrive at `arriving`. */
  flow(arriving: THREE.Vector3): void {
    // Cap both speeds, or a short way would turn into a loop.
    const most = (1.5 * this.from.wrist.distanceTo(this.target.wrist) + 0.02) / this.blend;
    this.leaving.copy(this.velocity).clampLength(0, most);
    this.arriving.copy(arriving).clampLength(0, most);
  }

  /** Move along from `from` to `target`. `elapsed` in seconds. */
  approach(elapsed: number): void {
    const t = Math.min(elapsed / this.blend, 1);
    mix(this.current, this.from, this.target, ease(t));
    // With `ease` this is a cubic Hermite curve: it matches the speeds at both ends.
    this.current.wrist
      .addScaledVector(this.leaving, t * (1 - t) ** 2 * this.blend)
      .addScaledVector(this.arriving, -t * t * (1 - t) * this.blend);
  }

  /** Remember how fast the wrist moves. Call once per drawn frame. */
  measure(dt: number): void {
    if (dt > 0) this.velocity.copy(this.current.wrist).sub(this.lastWrist).divideScalar(dt);
    this.lastWrist.copy(this.current.wrist);
  }

  /** A hand shape at the usual fingerspelling spot: in front of the shoulder, slightly out. */
  spelling(pose: HandPose): State {
    const r = this.reach;
    const wrist = this.shoulder.clone().add(new THREE.Vector3(-0.16 * r, -0.08 * r, 0.5 * r));
    if (pose.offset) wrist.addScaledVector(vec(pose.offset), this.palm);
    const first = pose.motion?.[0];
    if (first) wrist.addScaledVector(vec(first.move), this.palm);
    return {
      wrist,
      elbow: vec(ELBOW_DOWN),
      hand: handOrientation(pose.fingers ?? [0, 1, 0], pose.palm ?? [0, 0, 1]),
      joints: this.jointsFor(pose),
    };
  }

  restState(): State {
    const r = this.reach;
    return {
      wrist: this.shoulder.clone().add(new THREE.Vector3(-0.22 * r, -0.94 * r, 0.08 * r)),
      elbow: vec(ELBOW_DOWN),
      hand: handOrientation([-0.1, -1, 0.1], [1, 0, 0]),
      joints: this.jointsFor(RELAXED),
    };
  }

  /** One frame of a recorded sign, fitted to this avatar's proportions. */
  recorded(key: ArmKey): State {
    // The recording measures from the middle of the shoulders, which is x = 0 on the avatar.
    const centre = new THREE.Vector3(0, this.shoulder.y, this.shoulder.z);
    return {
      wrist: vec(key.wrist).multiplyScalar(this.reach).add(centre),
      elbow: vec(key.elbow),
      hand: handOrientation(key.hand.fingers!, key.hand.palm!),
      joints: this.jointsFor(key.hand),
    };
  }

  /**
   * Where the 21 points MediaPipe uses are on this avatar's hand (wrist, then thumb to little
   * finger from base to tip), in avatar space.
   */
  points(state: State): THREE.Vector3[] {
    const out = [state.wrist.clone()];
    const chain = (first: number) => {
      const at = state.wrist.clone();
      const turn = state.hand.clone();
      let step = new THREE.Vector3();
      for (let i = first; i < first + 3; i++) {
        step = this.flip(this.jointNodes[i].position.clone());
        out.push(at.add(step.clone().applyQuaternion(turn)).clone());
        turn.multiply(state.joints[i]);
      }
      // There is no fingertip bone: the last piece is a little shorter than the one before.
      out.push(at.add(step.multiplyScalar(0.85).applyQuaternion(turn)).clone());
    };
    chain(12); // the thumb is stored last
    for (let finger = 0; finger < 4; finger++) chain(finger * 3);
    return out.map((p) => this.flip(p));
  }

  /**
   * With a hand in front of the belly, the forearm would cut through the body. Point the elbow
   * outwards, and return how far the wrist must come forward (0 when it is clear of the body).
   */
  clearBody(state: State): number {
    const { smoothstep } = THREE.MathUtils;
    const r = this.reach;
    const below = smoothstep(this.shoulder.y - state.wrist.y, 0.1 * r, 0.3 * r);
    const beside = smoothstep(Math.abs(state.wrist.x), 0.3 * r, 0.5 * r);
    const front = this.shoulder.z + 0.45 * r;
    const risk = below * (1 - beside);
    // In right-arm space, outwards is always -x.
    state.elbow.normalize().addScaledVector(X, -0.9 * risk).normalize();
    return Math.max(0, front - state.wrist.z) * risk;
  }

  /** Move the wrist by a step given in avatar space. */
  shift(state: State, by: THREE.Vector3): void {
    state.wrist.add(this.flip(by.clone()));
  }

  /** This hand's half of woven fingers. `middle` is between the hands, `along` where they point. */
  woven(state: State, middle: THREE.Vector3, along: THREE.Vector3): State {
    const fingers = along.clone().add(X.clone().multiplyScalar(0.55)).normalize();
    const out: State = {
      wrist: new THREE.Vector3(),
      elbow: state.elbow.clone(),
      hand: handOrientation([fingers.x, fingers.y, fingers.z], [1, 0, 0]),
      joints: this.jointsFor(WOVEN),
    };
    const p = this.points(out).map((q) => this.flip(q));
    const knuckles = p[5].clone().add(p[9]).add(p[13]).add(p[17]).multiplyScalar(0.25);
    // Half a finger's width up on one hand and down on the other, so fingers alternate.
    const pitch = p[5].clone().sub(p[17]).multiplyScalar((this.mirrored ? 1 : -1) / 12);
    out.wrist
      .copy(this.flip(middle.clone()))
      .sub(knuckles)
      .add(new THREE.Vector3(-0.17 * this.palm, 0, 0))
      .add(pitch);
    return out;
  }

  private jointsFor(pose: HandPose): THREE.Quaternion[] {
    const out: THREE.Quaternion[] = [];
    for (const name of ["index", "middle", "ring", "little"] as const) {
      const [knuckle, middle, end, spread = 0]: Finger = pose[name];
      out.push(
        new THREE.Quaternion()
          .setFromAxisAngle(Y, spread * RAD)
          .multiply(new THREE.Quaternion().setFromAxisAngle(Z, knuckle * RAD)),
        new THREE.Quaternion().setFromAxisAngle(Z, middle * RAD),
        new THREE.Quaternion().setFromAxisAngle(Z, end * RAD),
      );
    }
    // Thumb: rotate each bone from its rest direction to the wanted one, as seen by its parent.
    const parent = new THREE.Quaternion();
    pose.thumb.forEach(([f, p, side], i) => {
      const wanted = new THREE.Vector3(-f, -p, side)
        .normalize()
        .applyQuaternion(parent.clone().invert());
      const local = new THREE.Quaternion().setFromUnitVectors(this.thumbRest[i], wanted);
      out.push(local);
      parent.multiply(local);
    });
    return out;
  }

  /** Write `current` to the bones. */
  apply(): void {
    this.jointNodes.forEach((n, i) => n.quaternion.copy(this.flipQ(this.current.joints[i].clone())));
    this.solve();
  }

  /**
   * Two-bone inverse kinematics: find the elbow that puts the wrist where we want it.
   * Shoulder, elbow and wrist form a triangle with known sides, so the law of cosines gives
   * the angle; the `elbow` direction picks which way it points.
   */
  private solve(): void {
    const a = this.upperLength;
    const b = this.lowerLength;
    const parent = this.upper.parent!;
    parent.updateWorldMatrix(true, false);
    const shoulder = this.flip(this.upper.position.clone().applyMatrix4(parent.matrixWorld));
    const toWrist = this.current.wrist.clone().sub(shoulder);
    // Never fully straight: a locked elbow snaps when it bends again.
    const d = THREE.MathUtils.clamp(toWrist.length(), Math.abs(a - b) + 1e-3, (a + b) * 0.995);
    const dir = toWrist.normalize();
    const pole = this.current.elbow.clone();
    pole.addScaledVector(dir, -pole.dot(dir));
    // An almost straight arm gives no usable elbow direction; let it hang.
    if (pole.lengthSq() < 0.01) pole.copy(vec(ELBOW_DOWN)).addScaledVector(dir, -vec(ELBOW_DOWN).dot(dir));
    pole.normalize();

    const cos = (a * a + d * d - b * b) / (2 * a * d);
    const sin = Math.sqrt(Math.max(0, 1 - cos * cos));
    const upperDir = dir.clone().multiplyScalar(cos).addScaledVector(pole, sin);
    const lowerDir = dir.clone().multiplyScalar(d).addScaledVector(upperDir, -a).normalize();
    const hinge = upperDir.clone().cross(lowerDir).normalize();

    const orient = (along: THREE.Vector3) => {
      const x = along.clone().negate();
      return new THREE.Quaternion().setFromRotationMatrix(
        new THREE.Matrix4().makeBasis(x, hinge, x.clone().cross(hinge)),
      );
    };
    const parentQ = this.flipQ(parent.getWorldQuaternion(new THREE.Quaternion()));
    const upperQ = orient(upperDir);
    const lowerQ = orient(lowerDir);

    // Turning the palm is done by the forearm, not the wrist. Give the forearm half of the
    // hand's roll so the wrist skin does not twist like a sweet wrapper.
    const rel = lowerQ.clone().invert().multiply(this.current.hand);
    const roll = 2 * Math.atan2(rel.x, rel.w);
    const wrapped = Math.atan2(Math.sin(roll), Math.cos(roll));
    lowerQ.multiply(new THREE.Quaternion().setFromAxisAngle(X, wrapped / 2));

    const set = (bone: THREE.Object3D, q: THREE.Quaternion) => bone.quaternion.copy(this.flipQ(q));
    set(this.upper, parentQ.invert().multiply(upperQ));
    set(this.lower, upperQ.clone().invert().multiply(lowerQ));
    set(this.hand, lowerQ.clone().invert().multiply(this.current.hand));
  }
}

/** Bring hands that touch in the recording together on the avatar. Changes both states. */
function join(leftArm: Arm, left: State, rightArm: Arm, right: State, together: Together): void {
  const { strength, pairs, gap, interlock } = together;
  if (strength > 0) {
    const l = leftArm.points(left);
    const r = rightArm.points(right);
    const now = new THREE.Vector3();
    for (const p of pairs) now.addScaledVector(l[p.left].clone().sub(r[p.right]), p.weight);
    // Each hand moves half of the way, so the sign stays where it was made.
    const half = vec(gap).sub(now).multiplyScalar(strength / 2);
    leftArm.shift(left, half);
    rightArm.shift(right, half.clone().negate());
  }
  if (interlock > 0) {
    const l = leftArm.points(left);
    const r = rightArm.points(right);
    const middle = l[9].clone().add(r[9]).multiplyScalar(0.5);
    // Woven fingers point roughly where both hands point on average, without the sideways part.
    const along = l[9].clone().sub(l[0]).add(r[9].clone().sub(r[0])).setX(0);
    if (along.length() < leftArm.palm * 0.3) along.set(0, 0.5, 1);
    along.normalize();
    mix(left, left, leftArm.woven(left, middle, along), interlock);
    mix(right, right, rightArm.woven(right, middle, along), interlock);
  }
}

/** Fit both arms of one recorded moment to this avatar. */
function fitPair(
  leftArm: Arm,
  leftKey: ArmKey | null,
  rightArm: Arm,
  rightKey: ArmKey | null,
  together: Together | null,
): { left: State | null; right: State | null } {
  const left = leftKey && leftArm.recorded(leftKey);
  const right = rightKey && rightArm.recorded(rightKey);
  if (left && right && together) join(leftArm, left, rightArm, right, together);
  const l = left ? leftArm.clearBody(left) : 0;
  const r = right ? rightArm.clearBody(right) : 0;
  // Hands that touch come forward together, or this would pull them apart again.
  const joined = together ? Math.max(together.strength, together.interlock) : 0;
  const both = Math.max(l, r);
  if (left) left.wrist.z += l + (both - l) * joined;
  if (right) right.wrist.z += r + (both - r) * joined;
  return { left, right };
}

/**
 * Fitting looks at one frame at a time, so its corrections can jump between frames. Average each
 * correction with its neighbours; the recorded movement itself stays as sharp as it was.
 */
function steady(fitted: State[], recorded: State[]): void {
  const moved = fitted.map((s, i) => s.wrist.clone().sub(recorded[i].wrist));
  const REACH = 3; // frames on each side
  fitted.forEach((s, i) => {
    const sum = new THREE.Vector3();
    let total = 0;
    for (let k = Math.max(0, i - REACH); k <= Math.min(moved.length - 1, i + REACH); k++) {
      const weight = REACH + 1 - Math.abs(k - i);
      sum.addScaledVector(moved[k], weight);
      total += weight;
    }
    s.wrist.copy(recorded[i].wrist).add(sum.divideScalar(total));
  });
}

/** A recorded sign fitted to this avatar. */
type Fitted = { left: State[] | null; right: State[] | null };
type Recording = Fitted & { times: number[]; rate: number; from: number; to: number; face: FaceKey[] | null };

/**
 * Shapes the standard VRM expressions cannot make on their own, such as eyebrows without the rest
 * of the face. Characters made with VRoid Studio have them under these names; on other characters
 * the nearest standard expression is used.
 */
const FACE_SHAPES: Record<Exclude<keyof FaceKey, "head">, { shape: string; standard: string; strength?: number }> = {
  // Stronger than the character was drawn for: this must be readable from a distance.
  browUp: { shape: "Fcl_BRW_Surprised", standard: "surprised", strength: 1.6 },
  browDown: { shape: "Fcl_BRW_Angry", standard: "angry", strength: 1.3 },
  browWorried: { shape: "Fcl_BRW_Sorrow", standard: "sad" },
  eyesClosed: { shape: "", standard: "blink" },
  eyesWide: { shape: "Fcl_EYE_Spread", standard: "surprised" },
  open: { shape: "Fcl_MTH_A", standard: "aa", strength: 1.8 },
  round: { shape: "Fcl_MTH_O", standard: "oh", strength: 1.25 },
  narrow: { shape: "", standard: "ou" },
  wide: { shape: "", standard: "ih" },
  half: { shape: "Fcl_MTH_E", standard: "ee", strength: 1.25 },
  grin: { shape: "Fcl_MTH_Joy", standard: "happy" },
  smile: { shape: "Fcl_MTH_Fun", standard: "relaxed" },
  frown: { shape: "Fcl_MTH_Down", standard: "sad" },
};
/** Shapes in one group move the same skin, so together they may not exceed 1. */
const FACE_GROUPS: Exclude<keyof FaceKey, "head">[][] = [
  ["browUp", "browDown", "browWorried"],
  ["eyesClosed", "eyesWide"],
  // Not "open" and "grin": readLips keeps those in balance, and limiting them shuts the mouth.
  ["round", "narrow", "wide", "half", "smile", "frown"],
  ["open"],
  ["grin"],
];

/** The avatar's face and head. */
class Face {
  private current = CALM_FACE;
  private readonly names = {} as Record<Exclude<keyof FaceKey, "head">, string>;

  constructor(private readonly vrm: VRM) {
    for (const [key, { shape, standard, strength = 1 }] of Object.entries(FACE_SHAPES)) {
      this.names[key as keyof typeof FACE_SHAPES] = (shape && this.addShape(shape, strength)) || standard;
    }
  }

  /** Make one of the character's own face shapes available by name. */
  private addShape(shape: string, weight: number): string | null {
    const expression = new VRMExpression(shape);
    let found = false;
    this.vrm.scene.traverse((o) => {
      const mesh = o as THREE.Mesh;
      const entry = Object.entries(mesh.morphTargetDictionary ?? {}).find(([n]) => n.endsWith(shape));
      if (!entry) return;
      found = true;
      expression.addBind(
        new VRMExpressionMorphTargetBind({ primitives: [mesh], index: entry[1], weight }),
      );
    });
    if (!found || !this.vrm.expressionManager) return null;
    this.vrm.expressionManager.registerExpression(expression);
    return shape;
  }

  /** Follow `goal`. `blink` closes the eyes when the goal says nothing about them. */
  update(goal: FaceKey | null, blink: number, dt: number, extraNod = 0, extraTurn = 0): void {
    // Quick with a recorded face, or blinks would get lost; gentle back to calm.
    this.current = mixFaces(this.current, goal ?? CALM_FACE, 1 - Math.exp(-dt * (goal ? 35 : 6)));
    const face = { ...this.current };
    if (!goal) face.eyesClosed = Math.max(face.eyesClosed, blink);
    const total = new Map<string, number>();
    for (const group of FACE_GROUPS) {
      const sum = group.reduce((n, key) => n + face[key], 0);
      for (const key of group) {
        const name = this.names[key];
        total.set(name, (total.get(name) ?? 0) + face[key] / Math.max(sum, 1));
      }
    }
    for (const [name, weight] of total) this.vrm.expressionManager?.setValue(name, Math.min(weight, 1));

    // The neck takes part of the turn, as in people.
    const limit = (degrees: number, most: number) => THREE.MathUtils.clamp(degrees, -most, most) * RAD;
    const nod = face.head[0] + extraNod;
    const turn = face.head[1] + extraTurn;
    const tilt = face.head[2];
    for (const [bone, share] of [["neck", 0.4], ["head", 0.6]] as const) {
      this.vrm.humanoid
        .getNormalizedBoneNode(bone)
        ?.rotation.set(limit(nod, 40) * share, limit(turn, 60) * share, limit(tilt, 35) * share, "YXZ");
    }
  }
}

export class Signer {
  private readonly left: Arm;
  private readonly right: Arm;
  private readonly face: Face;
  /** What the face should show now; null = calm. */
  private faceGoal: FaceKey | null = null;
  /** Extra turn of the head in degrees, [nod, turn], while she holds a letter. */
  glance: [number, number] = [0, 0];
  private pose: HandPose | null = null;
  private recording: Recording | null = null;
  private readonly fitted = new WeakMap<Motion, Fitted>();
  private live: ((dt: number) => LivePose) | null = null;
  /** Moving on her own rather than copying someone: softer, and with a little sway. */
  private relaxed = false;
  private sway = 0;
  /** The live position last worked out, and the arm states that came from it. */
  private seen: LivePose | null = null;
  private goals: { left: State | null; right: State | null } = { left: null, right: null };
  private elapsed = 0;
  private blend = REST_BLEND_S;
  private hold = 0;
  private repeat = false;
  private lastChar = "";
  private raised = false;
  private time = 0;
  private nextBlink = 2;

  constructor(
    private readonly vrm: VRM,
    private readonly poses: PoseSet,
  ) {
    vrm.scene.updateMatrixWorld(true);
    this.left = new Arm(vrm, "left");
    this.right = new Arm(vrm, "right");
    this.face = new Face(vrm);
  }

  /** Sign one character over `seconds`. Unknown characters (spaces) relax the hand in place. */
  sign(char: string, seconds: number): void {
    const pose = this.poses[char];
    // The same letter twice has no shape change, so a small sideways slide shows the second one.
    this.repeat = pose !== undefined && char === this.lastChar;
    // Raising the arm covers far more distance than changing letters, so it gets longer.
    const blend = this.raised
      ? Math.min(seconds * BLEND_SHARE, MAX_BLEND_S)
      : Math.min(seconds * 0.7, REST_BLEND_S);
    this.lastChar = char;
    this.raised = true;
    this.pose = pose ?? null;
    this.start(
      this.left.restState(),
      this.right.spelling(pose ?? { ...RELAXED, offset: [0, -0.7, 0] }),
      blend,
      Math.max(seconds - blend, 0.05),
    );
    // Lowering the other hand after a two-handed sign may go on during the next letters.
    this.left.blend = REST_BLEND_S;
  }

  /** Fit a recorded sign to this avatar. Done early for the next sign, so playing never waits. */
  prepare(motion: Motion): Fitted {
    const done = this.fitted.get(motion);
    if (done) return done;
    const fitted = motion.times.map((_, i) =>
      fitPair(this.left, motion.left?.[i] ?? null, this.right, motion.right?.[i] ?? null, motion.together[i]),
    );
    const left = motion.left && fitted.map((f) => f.left!);
    const right = motion.right && fitted.map((f) => f.right!);
    if (left) steady(left, motion.left!.map((k) => this.left.recorded(k)));
    if (right) steady(right, motion.right!.map((k) => this.right.recorded(k)));
    const result = { left, right };
    this.fitted.set(motion, result);
    return result;
  }

  /** Play `span` of a recorded sign. `rate` 1 = as recorded, 0.5 = half speed. */
  play(motion: Motion, rate: number, { from, to, lead }: Span): void {
    const { left, right } = this.prepare(motion);
    const { times } = motion;
    this.pose = null;
    this.repeat = false;
    this.lastChar = "";
    // A sign can end anywhere, so give a letter that follows it time to travel.
    this.raised = false;
    const first = Math.min(Math.max(0, times.findIndex((t) => t >= from)), times.length - 2);
    this.start(
      left?.[first] ?? this.left.restState(),
      right?.[first] ?? this.right.restState(),
      lead / rate,
      (to - from) / rate,
    );
    for (const [arm, states] of [[this.left, left], [this.right, right]] as const) {
      // A hand this sign does not use sinks slowly, while the other one is already signing.
      if (!states) arm.blend = REST_BLEND_S;
      else {
        const step = states[first + 1].wrist.clone().sub(states[first].wrist);
        arm.flow(step.multiplyScalar(rate / (times[first + 1] - times[first])));
      }
    }
    this.recording = { times, rate, from, to, left, right, face: motion.face };
    // The face moves on during the travel, or it would go blank between two signs.
    this.faceGoal = motion.face?.[first] ?? null;
  }

  /**
   * Copy someone in real time. `read` returns their latest position; it is asked every frame.
   * `relaxed` is for poses that are made up, not seen: they need no quick tracking.
   */
  follow(read: (dt: number) => LivePose, relaxed = false): void {
    this.rest();
    this.live = read;
    this.relaxed = relaxed;
  }

  /** Lower the arms. */
  rest(): void {
    this.pose = null;
    this.repeat = false;
    this.lastChar = "";
    this.raised = false;
    this.start(this.left.restState(), this.right.restState(), REST_BLEND_S, 0);
  }

  /** True while the arms are moving, so the caller can render less often when nothing happens. */
  get busy(): boolean {
    return (
      this.live !== null ||
      this.elapsed < Math.max(this.blend + this.hold, this.left.blend, this.right.blend)
    );
  }

  update(dt: number): void {
    this.time += dt;
    this.elapsed += dt;
    const { left, right } = this;
    const after = this.elapsed - this.blend;

    if (this.live) {
      const pose = this.live(dt);
      if (pose !== this.seen) {
        this.seen = pose;
        this.goals = fitPair(left, pose.left, right, pose.right, pose.together);
      }
      this.chase(left, this.goals.left, dt);
      this.chase(right, this.goals.right, dt);
      this.faceGoal = pose.face;
    } else if (this.recording && after > 0) {
      const { from, to, rate } = this.recording;
      this.sample(this.recording, Math.min(from + after * rate, to));
    } else {
      for (const arm of [left, right]) arm.approach(this.elapsed);
      // Letters drawn in the air start once the hand shape is formed.
      if (this.pose?.motion) {
        this.applyMotion(this.pose, THREE.MathUtils.clamp(after / (this.hold * 0.85), 0, 1));
      }
      if (this.repeat) right.current.wrist.x -= Math.sin(ease(Math.min(this.elapsed / this.blend, 1)) * Math.PI) * right.palm * 0.45;
    }

    for (const arm of [left, right]) {
      arm.measure(dt);
      arm.apply();
    }
    this.idle(dt);
    this.vrm.update(dt);
  }

  /**
   * Move part of the way to the newest position on every drawn frame. The camera delivers fewer
   * pictures than the screen shows; this fills in between and hides tracking jitter. Trembling is
   * small and movement is large, so the further behind the hand is, the faster it catches up.
   */
  private chase(arm: Arm, goal: State | null, dt: number): void {
    let speed = 5;
    if (goal && this.relaxed) speed = 8;
    else if (goal) speed = Math.min(16 + 150 * arm.current.wrist.distanceTo(goal.wrist), 45);
    mix(arm.current, arm.current, goal ?? arm.restState(), 1 - Math.exp(-dt * speed));
  }

  private start(left: State, right: State, blend: number, hold: number): void {
    this.left.aim(left, blend);
    this.right.aim(right, blend);
    this.recording = null;
    this.live = null;
    this.relaxed = false;
    this.faceGoal = null;
    this.blend = blend;
    this.hold = hold;
    this.elapsed = 0;
  }

  /** Position between the two recorded frames around `time`; holds the last frame at the end. */
  private sample({ times, left, right, face }: Recording, time: number): void {
    const last = times.length - 1;
    const found = times.findIndex((t) => t > time);
    const b = found < 0 ? last : Math.max(found, 1);
    const k = THREE.MathUtils.clamp((time - times[b - 1]) / (times[b] - times[b - 1]), 0, 1);
    if (face) this.faceGoal = mixFaces(face[b - 1], face[b], k);
    if (left) mix(this.left.current, left[b - 1], left[b], k);
    else this.left.approach(this.elapsed);
    if (right) mix(this.right.current, right[b - 1], right[b], k);
    else this.right.approach(this.elapsed);
  }

  private applyMotion(pose: HandPose, t: number): void {
    const keys = pose.motion!;
    if (pose.flowing) t = ease(t);
    const next = Math.max(1, keys.findIndex((k) => k.at >= t));
    const a = keys[next - 1];
    const b = keys[next];
    const part = (t - a.at) / (b.at - a.at);
    const k = pose.flowing ? part : ease(part);
    const turn = (key: typeof a) =>
      handOrientation(key.fingers ?? pose.fingers ?? [0, 1, 0], key.palm ?? pose.palm ?? [0, 0, 1]);
    // The target wrist already includes the first key, so add only the difference from it.
    const move = vec(a.move).lerp(vec(b.move), k).sub(vec(keys[0].move));
    const { current, palm } = this.right;
    current.wrist.addScaledVector(move, palm);
    if (t > 0) current.hand.slerpQuaternions(turn(a), turn(b), k);
  }

  /** Breathing and blinking: without them a still avatar looks frozen. */
  private idle(dt: number): void {
    const chest = this.vrm.humanoid.getNormalizedBoneNode("chest");
    if (chest) chest.rotation.x = Math.sin(this.time * 1.6) * 0.008;
    // Shifting her weight. It fades out before a sign, which must stay exactly where it was made.
    this.sway += ((this.relaxed ? 1 : 0) - this.sway) * (1 - Math.exp(-dt * 6));
    const spine = this.vrm.humanoid.getNormalizedBoneNode("spine");
    if (spine) {
      spine.rotation.z = Math.sin(this.time * 0.9) * 0.022 * this.sway;
      spine.rotation.y = Math.sin(this.time * 0.55) * 0.045 * this.sway;
    }
    const sinceBlink = this.time - this.nextBlink;
    const blink = sinceBlink < 0 ? 0 : Math.max(0, 1 - Math.abs(sinceBlink - 0.08) / 0.08);
    // Copying and recorded signs own the head; only a held letter leaves it free.
    const [nod, turn] = this.pose && !this.live && !this.recording ? this.glance : [0, 0];
    this.face.update(this.faceGoal, blink, dt, nod, turn);
    if (sinceBlink > 0.2) this.nextBlink = this.time + 2 + Math.random() * 3;
  }
}
