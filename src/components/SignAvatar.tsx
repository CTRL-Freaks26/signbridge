import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { VRMUtils } from "@pixiv/three-vrm";
import { loadAvatar } from "../lib/avatar/loadAvatar";
import { Signer } from "../lib/avatar/signer";
import { ASL_POSES } from "../lib/avatar/aslPoses";

type SignAvatarProps = {
  /** Character being signed, a space between words, or null when nothing is playing. */
  char: string | null;
  /** Changes on every new character, so the second "L" of "LL" is signed too. */
  step: number;
  /** How long the current character lasts. */
  seconds: number;
  /** Called once the avatar can sign, or has failed for good, so playback may begin. */
  onSettled: () => void;
};

/** Frame rate while the avatar only breathes. Saves CPU for the hand tracking. */
const IDLE_FPS = 15;
/** Slower than this while signing looks choppy, so the picture is drawn smaller instead. */
const SLOW_FRAME_S = 1 / 24;
const MIN_PIXEL_RATIO = 0.35;

/** 3D character that fingerspells. Decorative for screen readers: the text is shown beside it. */
export default function SignAvatar({ char, step, seconds, onSettled }: SignAvatarProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const signerRef = useRef<Signer | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "failed">("loading");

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
      const vrm = await loadAvatar();
      if (disposed) {
        VRMUtils.deepDispose(vrm.scene);
        return;
      }

      let pixelRatio = Math.min(window.devicePixelRatio, 1.5);
      renderer.setPixelRatio(pixelRatio);
      renderer.domElement.setAttribute("aria-hidden", "true");
      host.append(renderer.domElement);

      const scene = new THREE.Scene();
      scene.add(vrm.scene, new THREE.AmbientLight(0xffffff, 1.2));
      const light = new THREE.DirectionalLight(0xffffff, 2.2);
      light.position.set(-1, 1.5, 2);
      scene.add(light);

      const signer = new Signer(vrm, ASL_POSES);
      signerRef.current = signer;

      // Frame head, shoulders and the signing hand, which sits left of the face on screen.
      const head = vrm.humanoid
        .getNormalizedBoneNode("head")!
        .getWorldPosition(new THREE.Vector3());
      const camera = new THREE.PerspectiveCamera(19, 1, 0.1, 20);
      camera.position.set(-0.13, head.y - 0.05, 2);
      camera.lookAt(-0.13, head.y - 0.05, 0);

      const resize = () => {
        const { clientWidth: w, clientHeight: h } = host;
        if (!w || !h) return;
        renderer.setSize(w, h, false);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
      };
      const resizeObserver = new ResizeObserver(resize);
      resizeObserver.observe(host);
      resize();

      let visible = true;
      const visibility = new IntersectionObserver(([entry]) => {
        visible = entry.isIntersecting;
      });
      visibility.observe(host);

      let last = performance.now();
      let slowFrames = 0;
      renderer.setAnimationLoop(() => {
        const now = performance.now();
        const dt = (now - last) / 1000;
        if (!visible || (!signer.busy && dt < 1 / IDLE_FPS)) return;
        last = now;
        // A few slow frames in a row (not one hiccup) means the device cannot keep up.
        slowFrames = signer.busy && dt > SLOW_FRAME_S ? slowFrames + 1 : 0;
        if (slowFrames >= 5 && pixelRatio > MIN_PIXEL_RATIO) {
          pixelRatio = Math.max(pixelRatio * 0.7, MIN_PIXEL_RATIO);
          renderer.setPixelRatio(pixelRatio);
          slowFrames = 0;
        }
        // After a hidden tab the gap can be minutes; hair physics would explode.
        signer.update(Math.min(dt, 0.1));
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
    if (status !== "loading") onSettledRef.current();
  }, [status]);

  // ---- Follow playback ----
  // `seconds` is read through a ref: moving the speed slider must not restart the letter.
  const secondsRef = useRef(seconds);
  secondsRef.current = seconds;
  useEffect(() => {
    if (status !== "ready") return;
    if (char === null) signerRef.current?.rest();
    else signerRef.current?.sign(char, secondsRef.current);
  }, [char, step, status]);

  return (
    <div className="avatar" ref={hostRef}>
      {status === "loading" && <p role="status">Loading the signer…</p>}
      {status === "failed" && (
        <p role="status">The 3D signer cannot run on this device. Use the letters below.</p>
      )}
      {status === "ready" && char?.trim() && (
        <span className="avatar-letter" aria-hidden="true">
          {char}
        </span>
      )}
    </div>
  );
}
