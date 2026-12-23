/**
 * Reads the signer's arms and hands from one picture. Used live (the avatar copies you) and for
 * recordings, so what you see while practising is what a recording will contain.
 */
import { downloadEngine, ENGINE, WASM_URL } from "../handLandmarker";
import { download, together, type OnProgress } from "../download";
import type { Vec3 } from "./aslPoses";
import { readFace } from "./face";
import type { ClipFrame } from "./signClip";
import type {
  Point,
  TrackerReply,
  TrackerRequest,
  TrackerResult,
  TrackerSetup,
} from "./tracker.worker";

/** MediaPipe's numbers for shoulders, elbows and wrists, in the order ClipFrame.body uses. */
const BODY_POINTS = [11, 12, 13, 14, 15, 16];

/** MediaPipe has y down and z away from the camera; clips use y up and z towards it. */
const toClip = (p: Point): Vec3 => [round(p.x), round(-p.y), round(-p.z)];
export const round = (n: number) => Math.round(n * 1e4) / 1e4; // 0.1 mm keeps files small

/** The files to download, with their sizes in bytes. */
const MODELS = {
  hands: { file: "hand_landmarker.task", size: 7_819_105 },
  body: { file: "pose_landmarker.task", size: 9_398_198 },
  face: { file: "face_landmarker.task", size: 3_758_596 },
};

/** A worker that answers one request at a time. */
class Tracker {
  private readonly worker = new Worker(new URL("./tracker.worker.ts", import.meta.url), {
    type: "module",
  });

  ask(message: TrackerSetup | TrackerRequest, transfer: Transferable[] = []): Promise<TrackerResult | null> {
    return new Promise((resolve, reject) => {
      this.worker.onmessage = ({ data }: MessageEvent<TrackerReply>) =>
        data.ok ? resolve(data.result) : reject(new Error(data.error));
      this.worker.onerror = () => reject(new Error("Movement tracking could not start."));
      this.worker.postMessage(message, transfer);
    });
  }

  close(): void {
    this.worker.terminate();
  }
}

export class FrameReader {
  private readonly hands = new Tracker();
  private readonly body = new Tracker();
  /** Null when it could not start: signs without a face are better than no signs. */
  private face: Tracker | null = new Tracker();
  /** Trackers need times that only go up, also from one video to the next. */
  private clock = 0;
  private queue: Promise<unknown> = Promise.resolve();

  async load(onProgress: OnProgress): Promise<this> {
    const { hands, body, face: faceModel } = MODELS;
    const [engineProgress, ...progress] = together(
      [ENGINE.worker.size, hands.size, body.size, faceModel.size],
      onProgress,
    );
    const progressOf = { hands: progress[0], body: progress[1], face: progress[2] };
    // One download for all three workers, which then find it in the browser's cache.
    const engine = downloadEngine("worker", engineProgress);
    const setUp = async (tracker: Tracker, model: keyof typeof MODELS) => {
      const { file, size } = MODELS[model];
      const modelFile = await download(import.meta.env.BASE_URL + file, size, progressOf[model]);
      await engine;
      await tracker.ask({ model, modelFile, wasmUrl: WASM_URL }, [modelFile.buffer]);
    };
    const face = setUp(this.face!, "face")
      .catch((err) => {
        console.warn("SignBridge: facial expressions are not available.", err);
        this.face?.close();
        this.face = null;
      });
    try {
      await Promise.all([
        setUp(this.hands, "hands"),
        setUp(this.body, "body"),
        face,
      ]);
    } catch (err) {
      this.hands.close();
      this.body.close();
      this.face?.close();
      throw err;
    }
    return this;
  }

  /**
   * Read the picture `video` shows now. `step` is the seconds since the previous picture.
   * Returns null when no person is seen. Calls wait for each other, never overlap.
   */
  read(video: HTMLVideoElement, step: number): Promise<ClipFrame | null> {
    const result = this.queue.then(() => this.readNow(video, step));
    this.queue = result.catch(() => {});
    return result;
  }

  private async readNow(video: HTMLVideoElement, step: number): Promise<ClipFrame | null> {
    this.clock += Math.max(1, Math.round(step * 1000));
    const aspect = video.videoWidth / video.videoHeight;
    // Each worker takes ownership of its copy of the picture.
    const faceTracker = this.face;
    const [a, b, c] = await Promise.all([
      createImageBitmap(video),
      createImageBitmap(video),
      faceTracker && createImageBitmap(video),
    ]);
    const [hands, body, face] = await Promise.all([
      this.hands.ask({ picture: a, time: this.clock }, [a]),
      this.body.ask({ picture: b, time: this.clock }, [b]),
      faceTracker && c ? faceTracker.ask({ picture: c, time: this.clock }, [c]).catch(() => null) : null,
    ]);
    const world = body?.worldLandmarks[0];
    const picture = body?.landmarks[0];
    if (!world || !picture || !hands) return null;
    const frame: ClipFrame = {
      t: 0,
      body: BODY_POINTS.map((n) => toClip(world[n])),
      left: null,
      right: null,
    };
    assignHands(frame, picture, hands, aspect);
    frame.face = face?.face
      ? readFace(face.face.scores, face.face.matrix, face.landmarks[0], hands.landmarks, aspect)
      : null;
    return frame;
  }
}

let shared: Promise<FrameReader> | null = null;
/** Everyone waiting for the reader; they all see the same download. */
const waiting = new Set<OnProgress>();
/** The one reader for the whole app. A failed start is forgotten, so trying again can work. */
export function getFrameReader(onProgress?: OnProgress): Promise<FrameReader> {
  if (onProgress) waiting.add(onProgress);
  shared ??= new FrameReader()
    .load((part) => waiting.forEach((tell) => tell(part)))
    .catch((err) => {
      shared = null;
      throw err;
    })
    .finally(() => waiting.clear());
  return shared;
}

/**
 * Decide which arm each hand belongs to by the nearest wrist of the body. The hand model's own
 * left/right label assumes a mirrored picture and flips when hands cross or touch.
 */
function assignHands(
  frame: ClipFrame,
  body: Point[],
  hands: { landmarks: Point[][]; worldLandmarks: Point[][] },
  aspect: number,
): void {
  const distance = (hand: Point[], wrist: Point) =>
    Math.hypot((hand[0].x - wrist.x) * aspect, hand[0].y - wrist.y);
  const pairs = hands.landmarks
    .flatMap((hand, i) => [
      { i, side: "left" as const, d: distance(hand, body[15]) },
      { i, side: "right" as const, d: distance(hand, body[16]) },
    ])
    .sort((a, b) => a.d - b.d);
  const used = new Set<number>();
  // Anything further from both wrists than this is not this person's hand.
  const reach = 0.6 * Math.hypot((body[11].x - body[12].x) * aspect, body[11].y - body[12].y);
  for (const { i, side, d } of pairs) {
    if (used.has(i) || frame[side] || d > reach) continue;
    used.add(i);
    frame[side] = hands.worldLandmarks[i].map(toClip);
    refineWrist(frame, side, hands.landmarks[i][0], body, aspect);
  }
}

/** Typical distance from the camera, in metres. Only corrects for things nearer looking bigger. */
const CAMERA_DISTANCE = 1.5;

/**
 * The body model guesses wrists to within several centimetres, enough to pull touching hands
 * apart. The hand model sees them precisely, but only in the flat picture. So take left/right
 * and up/down from the picture (using the shoulders as a ruler) and keep the body's depth.
 */
function refineWrist(
  frame: ClipFrame,
  side: "left" | "right",
  wrist: Point,
  body: Point[],
  aspect: number,
): void {
  const [leftShoulder, rightShoulder] = frame.body;
  const metres = Math.hypot(leftShoulder[0] - rightShoulder[0], leftShoulder[1] - rightShoulder[1]);
  const inPicture = Math.hypot((body[11].x - body[12].x) * aspect, body[11].y - body[12].y);
  if (inPicture < 0.05) return; // signer turned sideways: no ruler
  const point = frame.body[side === "left" ? 4 : 5];
  const depth = point[2] - (leftShoulder[2] + rightShoulder[2]) / 2;
  const scale = (metres / inPicture) * (1 - Math.min(Math.max(depth, 0), 0.6) / CAMERA_DISTANCE);
  const middle = { x: (body[11].x + body[12].x) / 2, y: (body[11].y + body[12].y) / 2 };
  point[0] = round((leftShoulder[0] + rightShoulder[0]) / 2 + (wrist.x - middle.x) * aspect * scale);
  point[1] = round((leftShoulder[1] + rightShoulder[1]) / 2 - (wrist.y - middle.y) * scale);
}
