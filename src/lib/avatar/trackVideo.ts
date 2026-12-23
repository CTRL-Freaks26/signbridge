/**
 * Turn a short video of a sign into a SignClip.
 *
 * Tracking runs AFTER filming, one frame at a time. Live tracking drops frames on a slow
 * laptop and the sign is lost; this way a slow laptop only takes longer, with equal quality.
 * The video never leaves the browser and is not stored: only the points are kept.
 */
import { FilesetResolver, HandLandmarker, PoseLandmarker } from "@mediapipe/tasks-vision";
import { createHandLandmarker, WASM_URL } from "../handLandmarker";
import type { ClipFrame, SignClip, SignLanguage } from "./signClip";
import { trimClip } from "./signMotion";
import type { Vec3 } from "./aslPoses";

const POSE_MODEL_URL = `${import.meta.env.BASE_URL}pose_landmarker.task`;
/** Frames per second to track. Fast signs blur below about 20. */
const FPS = 25;
/** Longer videos are cut: this is for single signs. */
export const MAX_SECONDS = 8;
/** MediaPipe's numbers for shoulders, elbows and wrists, in the order ClipFrame.body uses. */
const BODY_POINTS = [11, 12, 13, 14, 15, 16];

type Point = { x: number; y: number; z: number };

async function createPoseLandmarker(): Promise<PoseLandmarker> {
  const fileset = await FilesetResolver.forVisionTasks(WASM_URL);
  return PoseLandmarker.createFromOptions(fileset, {
    baseOptions: { modelAssetPath: POSE_MODEL_URL, delegate: "CPU" },
    runningMode: "VIDEO",
  });
}

let trackers: Promise<[HandLandmarker, PoseLandmarker]> | null = null;
/**
 * Load the two models once. They run on the CPU: nothing here is live, and a weak or missing
 * GPU is far slower than the CPU.
 * A failed download is forgotten, so trying again can work.
 */
function loadTrackers() {
  trackers ??= Promise.all([createHandLandmarker("CPU", 0.3), createPoseLandmarker()]).catch((err) => {
    trackers = null;
    throw err;
  });
  return trackers;
}

/** MediaPipe has y down and z away from the camera; clips use y up and z towards it. */
const toClip = (p: Point): Vec3 => [round(p.x), round(-p.y), round(-p.z)];
const round = (n: number) => Math.round(n * 1e4) / 1e4; // 0.1 mm keeps files small

function once(video: HTMLVideoElement, event: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => done(new Error("The video stopped responding.")), 10_000);
    const ok = () => done();
    const bad = () => done(new Error("This video cannot be read by the browser."));
    const done = (err?: Error) => {
      clearTimeout(timer);
      video.removeEventListener(event, ok);
      video.removeEventListener("error", bad);
      if (err) reject(err);
      else resolve();
    };
    video.addEventListener(event, ok);
    video.addEventListener("error", bad);
  });
}

async function seek(video: HTMLVideoElement, time: number): Promise<void> {
  const seeked = once(video, "seeked");
  video.currentTime = time;
  await seeked;
}

// Trackers require timestamps that only go up, also from one video to the next.
let clock = 0;

export async function trackVideo(
  file: Blob,
  word: string,
  language: SignLanguage,
  onProgress: (fraction: number) => void,
): Promise<{ clip: SignClip; filmed: number }> {
  const [handTracker, poseTracker] = await loadTrackers();
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  const url = URL.createObjectURL(file);
  try {
    const loaded = once(video, "loadeddata");
    video.src = url;
    await loaded;
    // Browser recordings carry no length. Seeking far past the end makes the browser find it.
    if (!Number.isFinite(video.duration)) await seek(video, 1e6);
    const duration = Math.min(
      Number.isFinite(video.duration) ? video.duration : video.currentTime,
      MAX_SECONDS,
    );

    const frames: ClipFrame[] = [];
    clock += 1000; // a pause, so the trackers do not link this video to the previous one
    const start = clock;
    const count = Math.floor(duration * FPS);
    for (let i = 0; i < count; i++) {
      const t = i / FPS;
      await seek(video, t);
      clock = start + t * 1000;
      const pose = poseTracker.detectForVideo(video, clock);
      const hands = handTracker.detectForVideo(video, clock);
      const world = pose.worldLandmarks[0];
      const image = pose.landmarks[0];
      if (world && image) {
        const frame: ClipFrame = {
          t: round(t),
          body: BODY_POINTS.map((n) => toClip(world[n])),
          left: null,
          right: null,
        };
        assignHands(frame, image, hands, video.videoWidth / video.videoHeight);
        frames.push(frame);
      }
      onProgress((i + 1) / count);
      // Let the page repaint: a hidden "seeked" loop would freeze the progress bar.
      await new Promise((r) => setTimeout(r));
    }
    // Shoulders are needed throughout; a few lost frames are fine, most of them are not.
    if (frames.length < count * 0.6 || frames.length < 5) {
      throw new Error("Could not see the signer clearly. Show head, shoulders and both hands.");
    }
    if (!frames.some((f) => f.left || f.right)) {
      throw new Error("No hands were seen. Try more light and keep your hands in view.");
    }
    return { clip: trimClip({ version: 1, language, word, frames }), filmed: duration };
  } finally {
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(url);
  }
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
