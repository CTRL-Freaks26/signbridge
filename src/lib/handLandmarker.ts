import { FilesetResolver, HandLandmarker } from "@mediapipe/tasks-vision";
import { download, together, type OnProgress } from "./download";

// The wasm runtime is fetched from a CDN. Pin the version to the installed
// package so the JS API and the wasm binary always match.
export const WASM_URL = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.2.0/wasm";

/** MediaPipe's engine: a different file for the page and for the tracking workers. */
export const ENGINE = {
  page: { file: "vision_wasm_internal.wasm", size: 14_466_654 },
  worker: { file: "vision_wasm_module_internal.wasm", size: 14_466_676 },
};

/**
 * MediaPipe downloads its engine without saying how far it is. Fetching it first puts it in the
 * browser's cache, so the wait shows up in the progress and MediaPipe then starts at once.
 */
export async function downloadEngine(
  kind: keyof typeof ENGINE,
  onProgress?: OnProgress,
  signal?: AbortSignal,
): Promise<void> {
  const { file, size } = ENGINE[kind];
  // Not fatal: MediaPipe tries for itself and reports what is wrong.
  await download(`${WASM_URL}/${file}`, size, onProgress, signal).catch(() => undefined);
}

// The model itself is served from /public, so it works without internet once
// the wasm files are cached by the browser. `BASE_URL` keeps this working when
// the app is deployed under a sub-path.
const MODEL_URL = `${import.meta.env.BASE_URL}hand_landmarker.task`;
const MODEL_BYTES = 7_819_105;

/**
 * Create a HandLandmarker in VIDEO mode (it tracks between frames, which is
 * faster and steadier than treating each frame as an unrelated photo).
 * Tries the GPU first and falls back to CPU if the GPU delegate fails.
 */
export async function createHandLandmarker(
  onProgress: OnProgress = () => {},
  signal?: AbortSignal,
): Promise<HandLandmarker> {
  const [engineProgress, modelProgress] = together([ENGINE.page.size, MODEL_BYTES], onProgress);
  const [model] = await Promise.all([
    download(MODEL_URL, MODEL_BYTES, modelProgress, signal),
    downloadEngine("page", engineProgress, signal),
  ]);
  signal?.throwIfAborted();
  const fileset = await FilesetResolver.forVisionTasks(WASM_URL);

  const make = (delegate: "GPU" | "CPU") =>
    HandLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetBuffer: model, delegate },
      runningMode: "VIDEO",
      numHands: 2, // sign language uses both hands; features are padded to a fixed length
    });

  try {
    return await make("GPU");
  } catch (err) {
    console.warn("GPU delegate unavailable, falling back to CPU:", err);
    return await make("CPU");
  }
}
