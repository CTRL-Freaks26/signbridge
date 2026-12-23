import { useEffect, useRef, useState, type MouseEvent } from "react";
import * as THREE from "three";
import { VRMUtils } from "@pixiv/three-vrm";
import { loadAvatar } from "../lib/avatar/loadAvatar";
import { Signer } from "../lib/avatar/signer";
import { ASL_POSES } from "../lib/avatar/aslPoses";
import { Company, type Touch } from "../lib/avatar/company";
import { spanOf, type Span } from "../lib/avatar/sentence";
import { toMotion, type LivePose, type Motion } from "../lib/avatar/signMotion";
import { PictureQuality } from "../lib/avatar/pictureQuality";
import type { SignClip } from "../lib/avatar/signClip";
import { Loader } from "./ui/Hand";

/** What to do: a letter (or a space, which relaxes the hand), a recorded sign, or copy someone live. */
export type SignItem =
  | { kind: "letter"; char: string; seconds: number }
  | { kind: "sign"; label: string; clip: SignClip; span?: Span }
  | { kind: "live"; read: () => LivePose };

type SignAvatarProps = {
  /** What to sign now, or null to lower the arms. */
  item: SignItem | null;
  /** Changes on every new item, so the second "L" of "LL" is signed too. */
  step: number;
  /** Speed of recorded signs: 1 = as recorded. */
  rate: number;
  /** Called once the avatar can sign, or has failed for good, so playback may begin. */
  onSettled?: () => void;
  /** She has finished a letter or a sign. On a slow device that is later than its length says. */
  onDone?: () => void;
  /** The recorded sign that comes after `item`, to get it ready in time. */
  upcoming?: SignClip | null;
  /** Stop drawing, to leave the processor to something more urgent. */
  paused?: boolean;
  /** Show the picture flipped, like a mirror. Only the view changes, never the sign. */
  mirror?: boolean;
  /** Keep the viewer company between signs: look around, wave, and react to touches. */
  lively?: boolean;
  /** Someone is speaking to her. Only with `lively`. */
  listening?: boolean;
  /** Show spelled letters from nearer, for someone who copies the hand. */
  near?: boolean;
  /** Reacts to a touch even while she shows something, and carries on afterwards. */
  touchable?: boolean;
};

/** Frame rate while the avatar only breathes. Saves CPU for the hand tracking. */
const IDLE_FPS = 15;
/** Frame rate while she only keeps the viewer company. Saves the battery of a phone. */
const LIVELY_FPS = 32;

/** Camera framing: view angle in degrees, and offset from the head in metres. */
const CLOSE_UP = { angle: 19, x: -0.13, y: -0.05 }; // face and the spelling hand
const NEAR = { angle: 13, x: -0.17, y: -0.11 }; // the spelling hand first, and most of the face
const WIDE = { angle: 25, x: 0, y: -0.17 }; // both arms, down to the waist


/** 3D character that fingerspells and performs recorded signs. Decorative for screen readers: the text is shown beside it. */
const motions = new WeakMap<SignClip, Motion>();
const motionOf = (clip: SignClip): Motion => {
  let motion = motions.get(clip);
  if (!motion) motions.set(clip, (motion = toMotion(clip)));
  return motion;
};

export default function SignAvatar({ item: asked, step, rate, onSettled, onDone, upcoming = null, paused = false, mirror = false, lively = false, listening = false, near = false, touchable = false }: SignAvatarProps) {
  /** Touched while she was showing something: she reacts first, then carries on with it. */
  const [reacting, setReacting] = useState(false);
  const reactingRef = useRef(reacting);
  reactingRef.current = reacting;
  const item = reacting ? null : asked;
  const hostRef = useRef<HTMLDivElement | null>(null);
  const signerRef = useRef<Signer | null>(null);
  // Signs use both arms. Keep the last framing at rest, so the view does not wander.
  const wideRef = useRef(false);
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;
  const nearRef = useRef(near);
  nearRef.current = near;
  const mirrorRef = useRef(mirror);
  mirrorRef.current = mirror;
  if (item) wideRef.current = item.kind !== "letter";
  else if (lively || reacting) wideRef.current = true; // her gestures use both arms
  const [company] = useState(() => new Company());
  company.listening = listening;
  const aloneRef = useRef(false);
  aloneRef.current = (lively || reacting) && !item;
  const touchableRef = useRef(touchable);
  touchableRef.current = touchable;
  /** Where a spot on the screen is, in metres from her head. Set once the scene exists. */
  const locateRef = useRef<((x: number, y: number) => { x: number; y: number }) | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "failed">("loading");
  const [progress, setProgress] = useState(0);

  // ---- Scene: created once ----
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let disposed = false;
    let cleanup = () => {};

    const start = async () => {
      // Throws when WebGL is unavailable; handled below like a failed download.
      const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
      cleanup = () => {
        renderer.dispose();
        renderer.domElement.remove();
      };
      const vrm = await loadAvatar((part) => !disposed && setProgress(Math.round(part * 100) / 100));
      if (disposed) {
        VRMUtils.deepDispose(vrm.scene);
        return;
      }

      const quality = new PictureQuality(window.devicePixelRatio);
      renderer.setPixelRatio(quality.ratio);
      renderer.domElement.setAttribute("aria-hidden", "true");
      host.append(renderer.domElement);

      const scene = new THREE.Scene();
      scene.add(vrm.scene, new THREE.AmbientLight(0xffffff, 1.2));
      const light = new THREE.DirectionalLight(0xffffff, 2.2);
      light.position.set(-1, 1.5, 2);
      scene.add(light);

      const signer = new Signer(vrm, ASL_POSES);
      signerRef.current = signer;

      const head = vrm.humanoid
        .getNormalizedBoneNode("head")!
        .getWorldPosition(new THREE.Vector3());
      const camera = new THREE.PerspectiveCamera(CLOSE_UP.angle, 1, 0.1, 20);
      const view = { ...CLOSE_UP };
      const aimCamera = (blend: number) => {
        const goal = wideRef.current ? WIDE : nearRef.current ? NEAR : CLOSE_UP;
        view.angle += (goal.angle - view.angle) * blend;
        view.x += (goal.x - view.x) * blend;
        view.y += (goal.y - view.y) * blend;
        // The angle is vertical. On a stage taller than wide, open it so the arms still fit.
        const half = Math.tan((view.angle * Math.PI) / 360) / Math.min(camera.aspect, 1);
        camera.fov = (Math.atan(half) * 360) / Math.PI;
        camera.position.set(view.x, head.y + view.y, 2);
        camera.lookAt(view.x, head.y + view.y, 0);
        camera.updateProjectionMatrix();
      };
      aimCamera(1);

      const resize = () => {
        const { clientWidth: w, clientHeight: h } = host;
        if (!w || !h) return;
        renderer.setSize(w, h, false);
        camera.aspect = w / h;
        aimCamera(0);
      };
      const resizeObserver = new ResizeObserver(resize);
      resizeObserver.observe(host);
      resize();

      // Prepare the materials first. Doing it during the first sign makes that sign stutter.
      await renderer.compileAsync(scene, camera);
      if (disposed) {
        resizeObserver.disconnect();
        VRMUtils.deepDispose(vrm.scene);
        return;
      }

      locateRef.current = (clientX, clientY) => {
        const box = host.getBoundingClientRect();
        const half = Math.tan((camera.fov * Math.PI) / 360) * 2; // she stands 2 m away
        const x = (((clientX - box.left) / box.width) * 2 - 1) * (mirrorRef.current ? -1 : 1);
        const y = 1 - ((clientY - box.top) / box.height) * 2;
        return { x: x * half * camera.aspect + view.x, y: y * half + view.y };
      };

      let visible = true;
      const visibility = new IntersectionObserver(([entry]) => {
        visible = entry.isIntersecting;
      });
      visibility.observe(host);

      let last = performance.now();
      renderer.setAnimationLoop(() => {
        const now = performance.now();
        const dt = (now - last) / 1000;
        if (!visible || pausedRef.current || dt < 1 / (aloneRef.current || (!signer.busy && touchableRef.current && company.looking) ? LIVELY_FPS : signer.busy ? 1000 : IDLE_FPS)) return;
        last = now;
        // Idle frames are slow on purpose, so only signing frames say anything about speed.
        if (signer.busy && !aloneRef.current && quality.frame(dt)) renderer.setPixelRatio(quality.ratio);
        // After a hidden tab the gap can be minutes; hair physics would explode.
        if (touchableRef.current && !aloneRef.current) signer.glance = company.glance(Math.min(dt, 0.1));
        const wasBusy = signer.busy;
        signer.update(Math.min(dt, 0.1));
        if (wasBusy && !signer.busy && itemRef.current) onDoneRef.current?.();
        aimCamera(1 - Math.exp(-dt * 5)); // glides, at the same speed at any frame rate
        renderer.render(scene, camera);
      });

      cleanup = () => {
        signerRef.current = null;
        renderer.setAnimationLoop(null);
        resizeObserver.disconnect();
        visibility.disconnect();
        VRMUtils.deepDispose(vrm.scene);
        renderer.dispose();
        renderer.domElement.remove();
      };
      setStatus("ready");
    };

    start().catch((err) => {
      console.warn("SignBridge: the 3D signer could not start.", err);
      if (!disposed) setStatus("failed");
    });
    return () => {
      disposed = true;
      cleanup();
    };
  }, []);

  const onSettledRef = useRef(onSettled);
  onSettledRef.current = onSettled;
  useEffect(() => {
    if (status !== "loading") onSettledRef.current?.();
  }, [status]);

  // ---- Follow playback ----
  // Read through refs: moving the speed slider must not restart the current sign.
  const itemRef = useRef(item);
  itemRef.current = item;
  const rateRef = useRef(rate);
  rateRef.current = rate;
  const clip = item?.kind === "sign" ? item.clip : null;
  const char = item?.kind === "letter" ? item.char : null;
  const live = item?.kind === "live";
  useEffect(() => {
    const signer = signerRef.current;
    if (status !== "ready" || !signer) return;
    const now = itemRef.current;
    if (!now && (lively || reacting)) {
      company.still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      signer.follow((dt) => {
        const pose = company.next(dt);
        if (reactingRef.current && !company.reacting) setReacting(false);
        return pose;
      }, !company.still);
      return () => company.settle();
    }
    if (!now) signer.rest();
    else if (now.kind === "letter") signer.sign(now.char, now.seconds);
    else if (now.kind === "live") signer.follow(now.read);
    else signer.play(motionOf(now.clip), rateRef.current, now.span ?? spanOf(null, now.clip, null));
  }, [clip, char, live, step, status, lively, reacting, company]);

  // Working out a sign takes long enough to drop frames, so do it while the previous one plays.
  useEffect(() => {
    if (status !== "ready" || !upcoming) return;
    const timer = setTimeout(() => signerRef.current?.prepare(motionOf(upcoming)), 50);
    return () => clearTimeout(timer);
  }, [upcoming, status]);

  const canTouch = status === "ready" && (touchable || (lively && !item));
  // On a large screen she follows the pointer, wherever on the page it is.
  useEffect(() => {
    if (!canTouch) return;
    const look = (e: PointerEvent) => {
      const at = locateRef.current?.(e.clientX, e.clientY);
      if (at) company.lookAt(at.x / 0.6, at.y / 0.6);
    };
    window.addEventListener("pointermove", look, { passive: true });
    return () => window.removeEventListener("pointermove", look);
  }, [canTouch, company]);

  const touch = (e: MouseEvent<HTMLButtonElement>) => {
    // From the keyboard there is no spot, so greet.
    const at = e.detail === 0 ? null : locateRef.current?.(e.clientX, e.clientY);
    let where: Touch = "air";
    if (at) {
      company.lookAt(at.x / 0.6, at.y / 0.6);
      const side = Math.abs(at.x);
      if (Math.hypot(at.x, at.y - 0.07) < 0.16) where = "head";
      else if (at.y < 0 && side < 0.13) where = "body";
      else if (at.y < 0 && side < 0.32) where = "arm";
    }
    company.touch(where);
    if (asked) setReacting(true);
  };

  const caption = asked?.kind === "sign" ? asked.label : asked?.kind === "letter" ? asked.char.trim() : "";

  return (
    <div className={`avatar${mirror ? " is-mirror" : ""}`} ref={hostRef}>
      {status === "loading" &&
        (progress < 1 ? (
          <Loader label="Downloading the signer" value={progress} />
        ) : (
          <Loader label="Getting the signer ready" />
        ))}
      {status === "failed" && (
        <p className="avatar-failed" role="status">
          The 3D signer cannot run on this device.
          {!mirror && " Follow the highlighted letters instead."}
        </p>
      )}
      {canTouch && (
        <button type="button" className="avatar-touch" onClick={touch} aria-label="Say hello to the signer" />
      )}
      {status === "ready" && caption && (
        <span
          className={`avatar-letter${asked?.kind === "sign" ? " is-word" : ""}`}
          aria-hidden="true"
        >
          {caption}
        </span>
      )}
    </div>
  );
}
