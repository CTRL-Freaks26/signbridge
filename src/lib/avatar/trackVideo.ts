/**
 * Turn a short video of a sign into a SignClip.
 *
 * Tracking runs AFTER filming, one frame at a time. Live tracking drops frames on a slow
 * laptop and the sign is lost; this way a slow laptop only takes longer, with equal quality.
 * The video never leaves the browser and is not stored: only the points are kept.
 */
import type { OnProgress } from "../download";
import { getFrameReader, round } from "./frameReader";
import { neutralFace } from "./face";
import type { ClipFrame, SignClip, SignLanguage } from "./signClip";
import { trimClip } from "./signMotion";

/** Frames per second to track. Fast signs blur below about 20. */
const FPS = 25;
/** Longer videos are cut: this is for single signs. */
export const MAX_SECONDS = 12;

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

export async function trackVideo(
  file: Blob,
  word: string,
  language: SignLanguage,
  onProgress: (fraction: number) => void,
  onDownload?: OnProgress,
): Promise<{ clip: SignClip; filmed: number }> {
  const reader = await getFrameReader(onDownload);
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
    const count = Math.floor(duration * FPS);
    for (let i = 0; i < count; i++) {
      const t = i / FPS;
      await seek(video, t);
      // A full second before the first picture tells the trackers this is a new scene.
      const frame = await reader.read(video, i === 0 ? 1 : 1 / FPS);
      if (frame) frames.push({ ...frame, t: round(t) });
      onProgress((i + 1) / count);
    }
    // Shoulders are needed throughout; a few lost frames are fine, most of them are not.
    if (frames.length < count * 0.6 || frames.length < 5) {
      throw new Error("Could not see the signer clearly. Show head, shoulders and both hands.");
    }
    if (!frames.some((f) => f.left || f.right)) {
      throw new Error("No hands were seen. Try more light and keep your hands in view.");
    }
    // The first third of a second, before trimming: the signer is still getting ready.
    const neutral = neutralFace(frames.slice(0, 8).flatMap((f) => f.face ?? []));
    return { clip: trimClip({ version: 1, language, word, frames, neutral }), filmed: duration };
  } finally {
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(url);
  }
}
