import { useEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import type { SignItem } from "../components/SignAvatar";
import type { LivePose } from "../lib/avatar/signMotion";

/** Which parts of the signer the camera sees. */
export type Seen = { face: boolean; body: boolean; left: boolean; right: boolean };

const REST: LivePose = { left: null, right: null, together: null, face: null };
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

type LiveCopyOptions = {
  videoRef: RefObject<HTMLVideoElement | null>;
  /** Copy now. Turning it off lowers the arms. */
  active: boolean;
  /** The signer says that touching hands are woven together; the camera cannot see it. */
  interlockRef?: RefObject<boolean>;
  /** True while something else needs the processor more: read fewer pictures. */
  easyRef?: RefObject<boolean>;
  onFail: () => void;
};

/** Reads the signer's movement from the camera, for an avatar that copies it like a mirror. */
export function useLiveCopy({ videoRef, active, interlockRef, easyRef, onFail }: LiveCopyOptions) {
  const [seen, setSeen] = useState<Seen | null>(null); // null while the trackers load
  const [speed, setSpeed] = useState(0); // camera pictures read per second
  /** Download of the trackers, 0..1. */
  const [progress, setProgress] = useState(0);
  const pose = useRef<LivePose>(REST);
  const [item] = useState<SignItem>(() => ({ kind: "live", read: () => pose.current }));
  const onFailRef = useRef(onFail);
  onFailRef.current = onFail;

  useEffect(() => {
    if (!active) return;
    let stopped = false;
    const run = async () => {
      const [{ getFrameReader }, { LiveMotion }] = await Promise.all([
        import("../lib/avatar/frameReader"),
        import("../lib/avatar/signMotion"),
      ]);
      const reader = await getFrameReader(
        (part) => !stopped && setProgress(Math.round(part * 100) / 100),
      );
      const motion = new LiveMotion();
      let last = performance.now();
      let shown = "";
      let counted = 0;
      let countedFrom = last;
      while (!stopped) {
        const video = videoRef.current;
        // A hidden tab gets no new pictures, and need not use the processor.
        if (!video || video.readyState < 2 || document.hidden) {
          await wait(200);
          continue;
        }
        const now = performance.now();
        const frame = await reader.read(video, (now - last) / 1000);
        last = now;
        if (stopped) return;
        pose.current = motion.next(frame, now / 1000, interlockRef?.current ?? false);
        const next: Seen = { face: !!frame?.face, body: !!frame, left: !!frame?.left, right: !!frame?.right };
        // Re-render only when something changed, not for every camera picture.
        if (JSON.stringify(next) !== shown) {
          shown = JSON.stringify(next);
          setSeen(next);
        }
        counted++;
        if (now - countedFrom > 2000) {
          setSpeed(Math.round((counted * 1000) / (now - countedFrom)));
          counted = 0;
          countedFrom = now;
        }
        // Never faster than the camera, and when asked to go easy, rest as long as reading took.
        const took = performance.now() - now;
        await wait(Math.max(easyRef?.current ? took : 0, 33 - took));
      }
    };
    run().catch((err) => {
      console.warn("SignBridge: live copying stopped.", err);
      if (!stopped) onFailRef.current();
    });
    return () => {
      stopped = true;
      pose.current = REST;
    };
  }, [active, videoRef, interlockRef, easyRef]);

  return { item, seen, speed, progress };
}
