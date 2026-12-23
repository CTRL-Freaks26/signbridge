import { useCallback, useEffect, useRef, useState } from "react";
import type { Landmark } from "../types";
import { createHandLandmarker } from "../lib/handLandmarker";
import type { RecognizerStatus } from "./useSignRecognizer";

/**
 * The camera with hand tracking and nothing else, for screens that do not use taught signs.
 * `onHands` runs for every new picture, outside React's rendering.
 */
export function useHandCamera(onHands: (hands: Landmark[][], video: HTMLVideoElement, seconds: number) => void) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [status, setStatus] = useState<RecognizerStatus>("off");
  const [progress, setProgress] = useState(0);
  /** Raised to start, or to try again; 0 is off. */
  const [attempt, setAttempt] = useState(0);
  const onHandsRef = useRef(onHands);
  onHandsRef.current = onHands;

  useEffect(() => {
    setProgress(0);
    if (attempt === 0) {
      setStatus("off");
      return;
    }
    setStatus("starting");
    const abort = new AbortController();
    const { signal } = abort;
    let rafId = 0;
    let stream: MediaStream | null = null;
    let landmarker: Awaited<ReturnType<typeof createHandLandmarker>> | null = null;
    const video = videoRef.current;

    const run = async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: "user" },
          audio: false,
        });
      } catch (err) {
        console.warn("SignBridge: the camera could not start.", err);
        if (!signal.aborted) setStatus("no-camera");
        return;
      }
      if (signal.aborted || !video) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      video.srcObject = stream;
      await video.play().catch(() => undefined);
      if (signal.aborted) return;

      setStatus("loading");
      const made = await createHandLandmarker((part) => !signal.aborted && setProgress(part), signal);
      if (signal.aborted) {
        made.close();
        return;
      }
      landmarker = made;
      setStatus("ready");

      let shown = -1;
      let last = performance.now();
      const loop = () => {
        rafId = requestAnimationFrame(loop);
        // Frames come slower than the screen refreshes; read each one once.
        if (video.readyState < 2 || video.currentTime === shown) return;
        shown = video.currentTime;
        const now = performance.now();
        try {
          const hands = made.detectForVideo(video, now).landmarks as Landmark[][];
          onHandsRef.current(hands, video, Math.min((now - last) / 1000, 0.2));
        } catch (err) {
          console.warn("SignBridge: hand tracking stopped.", err);
          cancelAnimationFrame(rafId);
          setStatus("failed");
        }
        last = now;
      };
      loop();
    };
    run().catch((err) => {
      if (signal.aborted) return;
      console.warn("SignBridge: hand tracking could not start.", err);
      setStatus("failed");
    });

    return () => {
      abort.abort();
      cancelAnimationFrame(rafId);
      stream?.getTracks().forEach((t) => t.stop());
      landmarker?.close();
      if (video) video.srcObject = null;
    };
  }, [attempt]);

  const start = useCallback(() => setAttempt((n) => n + 1), []);
  const stop = useCallback(() => setAttempt(0), []);
  return { videoRef, status, progress, start, stop };
}
