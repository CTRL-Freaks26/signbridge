import { FilesetResolver, PoseLandmarker } from "@mediapipe/tasks-vision";
import { download } from "./download";
import { downloadEngine, WASM_URL } from "./handLandmarker";

/**
 * Finds the learner's shoulders on the Learn screen, so the word check can tell where on the body
 * a sign is made. The hand tracker alone cannot: a sign at the chin and the same sign at the chest
 * look the same to it.
 *
 * It uses the same body model as the recorder (pose_landmarker.task), so a browser that has
 * recorded a sign already has it. Shoulders hardly move, so the screen only asks every few pictures.
 */
const MODEL_URL = `${import.meta.env.BASE_URL}pose_landmarker.task`;
const MODEL_BYTES = 9_398_198;
/** The body model's points for the left and right shoulder. */
const LEFT_SHOULDER = 11;
const RIGHT_SHOULDER = 12;
/** How sure the model must be that a shoulder is in the picture. */
const VISIBLE = 0.5;

/** In picture units with the width scaled by the aspect ratio, y up: the same as the hands. */
export type Shoulders = { left: { x: number; y: number }; right: { x: number; y: number } };

export class ShoulderReader {
  private constructor(private readonly pose: PoseLandmarker) {}

  static async create(signal?: AbortSignal): Promise<ShoulderReader> {
    const [model] = await Promise.all([download(MODEL_URL, MODEL_BYTES, undefined, signal), downloadEngine("page", undefined, signal)]);
    signal?.throwIfAborted();
    const fileset = await FilesetResolver.forVisionTasks(WASM_URL);
    const make = (delegate: "GPU" | "CPU") =>
      PoseLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetBuffer: model, delegate },
        runningMode: "VIDEO",
        numPoses: 1,
      });
    const pose = await make("GPU").catch(() => make("CPU"));
    return new ShoulderReader(pose);
  }

  /** Both shoulders in this picture, or null when either is out of view or unclear. */
  read(video: HTMLVideoElement, now: number, aspect: number): Shoulders | null {
    const points = this.pose.detectForVideo(video, now).landmarks[0];
    if (!points) return null;
    const l = points[LEFT_SHOULDER];
    const r = points[RIGHT_SHOULDER];
    const seen = (p: typeof l) => (p.visibility ?? 1) >= VISIBLE && p.x > 0 && p.x < 1 && p.y > 0 && p.y < 1;
    if (!l || !r || !seen(l) || !seen(r)) return null;
    return { left: { x: l.x * aspect, y: -l.y }, right: { x: r.x * aspect, y: -r.y } };
  }

  close() {
    this.pose.close();
  }
}
