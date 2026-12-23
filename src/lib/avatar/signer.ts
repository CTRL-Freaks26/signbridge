/**
 * Drives a VRM avatar's right arm and hand from HandPose data.
 *
 * VRM is a standard for humanoid avatars: every file names its bones the same way, and
 * three-vrm's "normalized" bones all start unrotated in a T-pose. So the maths below works
 * for any VRM 1.0 file, and swapping the character is only a file change.
 *
 * T-pose reference for the RIGHT hand (avatar faces +z, its right side is -x):
 *   fingers point to -x, the palm faces -y, the thumb side faces +z.
 */
import * as THREE from "three";
import type { VRM, VRMHumanBoneName } from "@pixiv/three-vrm";
import { RELAXED, type Finger, type HandPose, type PoseSet, type Vec3 } from "./aslPoses";

const FINGERS = ["index", "middle", "ring", "little"] as const;
const JOINTS = ["Proximal", "Intermediate", "Distal"] as const;
const THUMB_JOINTS = ["Metacarpal", "Proximal", "Distal"] as const;

const RAD = Math.PI / 180;
const Y = new THREE.Vector3(0, 1, 0);
const Z = new THREE.Vector3(0, 0, 1);

/** Share of a letter's time spent moving into it; the rest is held so it can be read. */
const BLEND_SHARE = 0.45;
const MAX_BLEND_S = 0.35;
const REST_BLEND_S = 0.7;

/** Everything that is blended. The arm is not here: it is solved from `wrist` every frame. */
type State = {
  wrist: THREE.Vector3;
  hand: THREE.Quaternion; // orientation in avatar space
  joints: THREE.Quaternion[]; // 12 finger joints, then 3 thumb joints
};

const vec = (v: Vec3) => new THREE.Vector3(...v);
/** Starts and stops gently. */
const ease = (t: number) => t * t * (3 - 2 * t);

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

export class Signer {
  private readonly bones: Record<"upper" | "lower" | "hand", THREE.Object3D>;
  private readonly jointNodes: THREE.Object3D[];
  private readonly thumbRest: THREE.Vector3[];
  private readonly upperLength: number;
  private readonly lowerLength: number;
  /** Palm length: the unit for `offset` and `move`, so poses fit any avatar size. */
  private readonly palm: number;
  private readonly shoulder: THREE.Vector3;

  private readonly current: State;
  private from: State;
  private target: State;
  private pose: HandPose | null = null;
  private elapsed = 0;
  private blend = REST_BLEND_S;
  private hold = 0;
  private repeat = false;
  private lastChar = "";
  private time = 0;
  private nextBlink = 2;

  constructor(
    private readonly vrm: VRM,
    private readonly poses: PoseSet,
  ) {
    const node = (name: string) => {
      const found = vrm.humanoid.getNormalizedBoneNode(name as VRMHumanBoneName);
      // Finger bones are optional in VRM, but an avatar without them cannot sign.
      if (!found) throw new Error(`Avatar has no "${name}" bone, so it cannot sign.`);
      return found;
    };
    this.bones = { upper: node("rightUpperArm"), lower: node("rightLowerArm"), hand: node("rightHand") };
    const thumbNodes = THUMB_JOINTS.map((j) => node(`rightThumb${j}`));
    this.jointNodes = [
      ...FINGERS.flatMap((f) => JOINTS.map((j) => node(`right${f[0].toUpperCase()}${f.slice(1)}${j}`))),
      ...thumbNodes,
    ];

    vrm.scene.updateMatrixWorld(true);
    // Each bone's length/direction is the position of the next bone relative to it.
    this.upperLength = this.bones.lower.position.length();
    this.lowerLength = this.bones.hand.position.length();
    this.palm = node("rightMiddleProximal").position.length();
    this.shoulder = this.bones.upper.getWorldPosition(new THREE.Vector3());
    const toProximal = thumbNodes[1].position.clone().normalize();
    const toDistal = thumbNodes[2].position.clone().normalize();
    // There is no fingertip bone; the thumb is straight at rest, so reuse the last direction.
    this.thumbRest = [toProximal, toDistal, toDistal.clone()];

    this.relaxLeftArm();
    this.target = this.restState();
    this.current = this.copy(this.target);
    this.from = this.copy(this.target);
  }

  /** Sign one character over `seconds`. Unknown characters (spaces) relax the hand in place. */
  sign(char: string, seconds: number): void {
    const pose = this.poses[char];
    // The same letter twice has no shape change, so a small sideways slide shows the second one.
    this.repeat = pose !== undefined && char === this.lastChar;
    const raising = this.lastChar === "";
    this.lastChar = char;
    this.pose = pose ?? null;
    this.start(
      pose ? this.stateFor(pose) : this.stateFor({ ...RELAXED, offset: [0, -0.7, 0] }),
      // Raising the arm covers far more distance than changing letters, so it gets longer.
      raising ? Math.min(seconds * 0.7, REST_BLEND_S) : Math.min(seconds * BLEND_SHARE, MAX_BLEND_S),
    );
    this.hold = Math.max(seconds - this.blend, 0.05);
  }

  /** Lower the arm. */
  rest(): void {
    this.pose = null;
    this.repeat = false;
    this.lastChar = "";
    this.start(this.restState(), REST_BLEND_S);
  }

  /** True while the arm is moving, so the caller can render less often when nothing happens. */
  get busy(): boolean {
    return this.elapsed < this.blend + this.hold;
  }

  update(dt: number): void {
    this.time += dt;
    this.elapsed += dt;

    const t = ease(Math.min(this.elapsed / this.blend, 1));
    const { current, from, target } = this;
    current.wrist.lerpVectors(from.wrist, target.wrist, t);
    current.hand.slerpQuaternions(from.hand, target.hand, t);
    current.joints.forEach((q, i) => q.slerpQuaternions(from.joints[i], target.joints[i], t));

    // Letters drawn in the air start once the hand shape is formed.
    const m = THREE.MathUtils.clamp((this.elapsed - this.blend) / (this.hold * 0.85), 0, 1);
    if (this.pose?.motion) this.applyMotion(this.pose, m);
    if (this.repeat) current.wrist.x -= Math.sin(t * Math.PI) * this.palm * 0.45;

    this.jointNodes.forEach((n, i) => n.quaternion.copy(current.joints[i]));
    this.solveArm();
    this.idle();
    this.vrm.update(dt);
  }

  // ---- Targets ----

  /** Usual fingerspelling spot: in front of the right shoulder, slightly outwards. */
  private get signingSpot(): THREE.Vector3 {
    const reach = this.upperLength + this.lowerLength;
    return this.shoulder.clone().add(new THREE.Vector3(-0.16 * reach, -0.08 * reach, 0.5 * reach));
  }

  private stateFor(pose: HandPose): State {
    const wrist = this.signingSpot;
    if (pose.offset) wrist.addScaledVector(vec(pose.offset), this.palm);
    const first = pose.motion?.[0];
    if (first) wrist.addScaledVector(vec(first.move), this.palm);
    return {
      wrist,
      hand: handOrientation(pose.fingers ?? [0, 1, 0], pose.palm ?? [0, 0, 1]),
      joints: this.jointsFor(pose),
    };
  }

  private restState(): State {
    const reach = this.upperLength + this.lowerLength;
    return {
      wrist: this.shoulder.clone().add(new THREE.Vector3(-0.22 * reach, -0.94 * reach, 0.08 * reach)),
      hand: handOrientation([-0.1, -1, 0.1], [1, 0, 0]),
      joints: this.jointsFor(RELAXED),
    };
  }

  private jointsFor(pose: HandPose): THREE.Quaternion[] {
    const out: THREE.Quaternion[] = [];
    for (const name of FINGERS) {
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
      const wanted = new THREE.Vector3(-f, -p, side).normalize().applyQuaternion(parent.clone().invert());
      const local = new THREE.Quaternion().setFromUnitVectors(this.thumbRest[i], wanted);
      out.push(local);
      parent.multiply(local);
    });
    return out;
  }

  // ---- Per-frame pieces ----

  private applyMotion(pose: HandPose, t: number): void {
    const keys = pose.motion!;
    const next = Math.max(1, keys.findIndex((k) => k.at >= t));
    const a = keys[next - 1];
    const b = keys[next];
    const k = ease((t - a.at) / (b.at - a.at));
    const turn = (key: typeof a) =>
      handOrientation(key.fingers ?? pose.fingers ?? [0, 1, 0], key.palm ?? pose.palm ?? [0, 0, 1]);
    // `target.wrist` already includes the first key, so add only the difference from it.
    const move = vec(a.move).lerp(vec(b.move), k).sub(vec(keys[0].move));
    this.current.wrist.addScaledVector(move, this.palm);
    if (t > 0) this.current.hand.slerpQuaternions(turn(a), turn(b), k);
  }

  /**
   * Two-bone inverse kinematics: find the elbow that puts the wrist where we want it.
   * Shoulder, elbow and wrist form a triangle with known sides, so the law of cosines gives
   * the angle; a "pole" direction (down and outwards) picks which way the elbow points.
   */
  private solveArm(): void {
    const { upper, lower, hand } = this.bones;
    const a = this.upperLength;
    const b = this.lowerLength;
    upper.parent!.updateWorldMatrix(true, false);
    const shoulder = upper.position.clone().applyMatrix4(upper.parent!.matrixWorld);
    const toWrist = this.current.wrist.clone().sub(shoulder);
    // Never fully straight: a locked elbow snaps when it bends again.
    const d = THREE.MathUtils.clamp(toWrist.length(), Math.abs(a - b) + 1e-3, (a + b) * 0.995);
    const dir = toWrist.normalize();
    const pole = new THREE.Vector3(-0.45, -1, -0.25);
    pole.addScaledVector(dir, -pole.dot(dir)).normalize();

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
    const parentQ = upper.parent!.getWorldQuaternion(new THREE.Quaternion());
    const upperQ = orient(upperDir);
    const lowerQ = orient(lowerDir);

    // Turning the palm is done by the forearm, not the wrist. Give the forearm half of the
    // hand's roll so the wrist skin does not twist like a sweet wrapper.
    const rel = lowerQ.clone().invert().multiply(this.current.hand);
    const roll = 2 * Math.atan2(rel.x, rel.w);
    const wrapped = Math.atan2(Math.sin(roll), Math.cos(roll));
    lowerQ.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), wrapped / 2));

    upper.quaternion.copy(parentQ.invert().multiply(upperQ));
    lower.quaternion.copy(upperQ.invert().multiply(lowerQ));
    hand.quaternion.copy(lowerQ.invert().multiply(this.current.hand));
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

  private relaxLeftArm(): void {
    const set = (name: VRMHumanBoneName, x: number, y: number, z: number) =>
      this.vrm.humanoid.getNormalizedBoneNode(name)?.rotation.set(x, y, z);
    set("leftUpperArm", 0, 0, -1.25);
    set("leftLowerArm", 0, -0.25, -0.05);
    for (const f of ["Index", "Middle", "Ring", "Little"]) {
      for (const j of JOINTS) set(`left${f}${j}` as VRMHumanBoneName, 0, 0, -0.35);
    }
  }

  private start(target: State, blend: number): void {
    // Always leave from where the hand IS, so interrupting a letter never makes it jump.
    this.from = this.copy(this.current);
    this.target = target;
    this.blend = blend;
    this.hold = 0;
    this.elapsed = 0;
  }

  private copy(s: State): State {
    return { wrist: s.wrist.clone(), hand: s.hand.clone(), joints: s.joints.map((q) => q.clone()) };
  }
}
