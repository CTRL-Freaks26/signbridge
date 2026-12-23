/**
 * Runs one MediaPipe model on its own thread, so tracking never freezes the page or avatar.
 * Always on the CPU: speed is then predictable, and the graphics card is left to the avatar.
 */
import { FilesetResolver, HandLandmarker, PoseLandmarker } from "@mediapipe/tasks-vision";

export type Point = { x: number; y: number; z: number };
export type TrackerSetup = { model: "hands" | "body"; modelUrl: string; wasmUrl: string };
export type TrackerRequest = { picture: ImageBitmap; time: number };
/** One entry per hand or person: positions in the picture (0..1) and in space (metres). */
export type TrackerResult = { landmarks: Point[][]; worldLandmarks: Point[][] };
export type TrackerReply = { ok: true; result: TrackerResult | null } | { ok: false; error: string };

const reply = (message: TrackerReply) => self.postMessage(message);
let tracker: HandLandmarker | PoseLandmarker | null = null;

async function setUp({ model, modelUrl, wasmUrl }: TrackerSetup): Promise<void> {
  // `true`: module workers cannot use the classic script loader.
  const files = await FilesetResolver.forVisionTasks(wasmUrl, true);
  const shared = {
    baseOptions: { modelAssetPath: modelUrl, delegate: "CPU" },
    runningMode: "VIDEO",
  } as const;
  tracker =
    model === "body"
      ? await PoseLandmarker.createFromOptions(files, shared)
      : await HandLandmarker.createFromOptions(files, {
          ...shared,
          numHands: 2,
          // Below the usual 0.5: losing a blurred hand halfway through a sign is worse than an
          // uncertain guess.
          minHandDetectionConfidence: 0.3,
          minHandPresenceConfidence: 0.3,
          minTrackingConfidence: 0.3,
        });
}

self.onmessage = async ({ data }: MessageEvent<TrackerSetup | TrackerRequest>) => {
  try {
    if ("model" in data) {
      await setUp(data);
      reply({ ok: true, result: null });
      return;
    }
    if (!tracker) throw new Error("The tracker is not ready.");
    const { landmarks, worldLandmarks } = tracker.detectForVideo(data.picture, data.time);
    data.picture.close();
    reply({ ok: true, result: { landmarks, worldLandmarks } });
  } catch (err) {
    reply({ ok: false, error: err instanceof Error ? err.message : String(err) });
  }
};
