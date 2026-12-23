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
import type { VRM, VRMHumanBoneName } from "@pixiv/three-vrm";
import { RELAXED, type Finger, type HandPose, type PoseSet, type Vec3 } from "./aslPoses";
import { SIGN_LEAD_IN_S } from "./signClip";
import type { ArmKey, LivePose, Motion, Side } from "./signMotion";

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
  aim(target: State): void {
    this.from = copy(this.current);
    this.target = target;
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

/** A recorded sign fitted to this avatar. */
type Recording = { times: number[]; rate: number; left: State[] | null; right: State[] | null };

export class Signer {
  private readonly left: Arm;
  private readonly right: Arm;
  private pose: HandPose | null = null;
  private recording: Recording | null = null;
  private live: (() => LivePose) | null = null;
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
  }

  /** Play a recorded sign. `rate` 1 = as recorded, 0.5 = half speed. */
  play(motion: Motion, rate: number): void {
    const fit = (arm: Arm, keys: ArmKey[] | null) => keys?.map((k) => arm.recorded(k)) ?? null;
    const left = fit(this.left, motion.left);
    const right = fit(this.right, motion.right);
    this.pose = null;
    this.repeat = false;
    this.lastChar = "";
    // A sign can end anywhere, so give a letter that follows it time to travel.
    this.raised = false;
    this.start(
      left?.[0] ?? this.left.restState(),
      right?.[0] ?? this.right.restState(),
      SIGN_LEAD_IN_S,
      motion.duration / rate,
    );
    this.recording = { times: motion.times, rate, left, right };
  }

  /** Copy someone in real time. `read` returns their latest position; it is asked every frame. */
  follow(read: () => LivePose): void {
    this.rest();
    this.live = read;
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
    return this.live !== null || this.elapsed < this.blend + this.hold;
  }

  update(dt: number): void {
    this.time += dt;
    this.elapsed += dt;
    const { left, right } = this;
    const after = this.elapsed - this.blend;

    if (this.live) {
      const pose = this.live();
      this.chase(left, pose.left, dt);
      this.chase(right, pose.right, dt);
    } else if (this.recording && after > 0) {
      this.sample(this.recording, after * this.recording.rate);
    } else {
      const t = ease(Math.min(this.elapsed / this.blend, 1));
      for (const arm of [left, right]) mix(arm.current, arm.from, arm.target, t);
      // Letters drawn in the air start once the hand shape is formed.
      if (this.pose?.motion) {
        this.applyMotion(this.pose, THREE.MathUtils.clamp(after / (this.hold * 0.85), 0, 1));
      }
      if (this.repeat) right.current.wrist.x -= Math.sin(t * Math.PI) * right.palm * 0.45;
    }

    left.apply();
    right.apply();
    this.idle();
    this.vrm.update(dt);
  }

  /**
   * Move part of the way to the newest position on every drawn frame. The camera delivers fewer
   * pictures than the screen shows; this fills in between and hides tracking jitter.
   */
  private chase(arm: Arm, key: ArmKey | null, dt: number): void {
    const goal = key ? arm.recorded(key) : arm.restState();
    mix(arm.current, arm.current, goal, 1 - Math.exp(-dt * (key ? 14 : 5)));
  }

  private start(left: State, right: State, blend: number, hold: number): void {
    this.left.aim(left);
    this.right.aim(right);
    this.recording = null;
    this.live = null;
    this.blend = blend;
    this.hold = hold;
    this.elapsed = 0;
  }

  /** Position between the two recorded frames around `time`; holds the last frame at the end. */
  private sample({ times, left, right }: Recording, time: number): void {
    const last = times.length - 1;
    const found = times.findIndex((t) => t > time);
    const b = found < 0 ? last : Math.max(found, 1);
    const k = THREE.MathUtils.clamp((time - times[b - 1]) / (times[b] - times[b - 1]), 0, 1);
    if (left) mix(this.left.current, left[b - 1], left[b], k);
    if (right) mix(this.right.current, right[b - 1], right[b], k);
  }

  private applyMotion(pose: HandPose, t: number): void {
    const keys = pose.motion!;
    const next = Math.max(1, keys.findIndex((k) => k.at >= t));
    const a = keys[next - 1];
    const b = keys[next];
    const k = ease((t - a.at) / (b.at - a.at));
    const turn = (key: typeof a) =>
      handOrientation(key.fingers ?? pose.fingers ?? [0, 1, 0], key.palm ?? pose.palm ?? [0, 0, 1]);
    // The target wrist already includes the first key, so add only the difference from it.
    const move = vec(a.move).lerp(vec(b.move), k).sub(vec(keys[0].move));
    const { current, palm } = this.right;
    current.wrist.addScaledVector(move, palm);
    if (t > 0) current.hand.slerpQuaternions(turn(a), turn(b), k);
  }

  /** Breathing and blinking: without them a still avatar looks frozen. */
  private idle(): void {
    const chest = this.vrm.humanoid.getNormalizedBoneNode("chest");
    if (chest) chest.rotation.x = Math.sin(this.time * 1.6) * 0.008;
    const sinceBlink = this.time - this.nextBlink;
    this.vrm.expressionManager?.setValue(
      "blink",
      sinceBlink < 0 ? 0 : Math.max(0, 1 - Math.abs(sinceBlink - 0.08) / 0.08),
    );
    if (sinceBlink > 0.2) this.nextBlink = this.time + 2 + Math.random() * 3;
  }
}
