import { HandLandmarker } from "@mediapipe/tasks-vision";
import type { Landmark } from "../types";

/**
 * Draw one skeleton per visible hand over the video. There is no mirroring here: CSS flips the
 * video AND the canvas together (see .camera).
 */
export function drawHands(canvas: HTMLCanvasElement, video: HTMLVideoElement, hands: Landmark[][]): void {
  if (video.videoWidth === 0) return;
  // Match the canvas bitmap to the video's real pixels so lines line up exactly.
  if (canvas.width !== video.videoWidth) canvas.width = video.videoWidth;
  if (canvas.height !== video.videoHeight) canvas.height = video.videoHeight;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.lineCap = "round";
  // Landmarks are normalized 0..1, so multiply by the canvas size.
  for (const lm of hands) {
    ctx.beginPath();
    for (const { start, end } of HandLandmarker.HAND_CONNECTIONS) {
      ctx.moveTo(lm[start].x * canvas.width, lm[start].y * canvas.height);
      ctx.lineTo(lm[end].x * canvas.width, lm[end].y * canvas.height);
    }
    // A dark edge keeps the yellow readable on any skin tone and background.
    ctx.lineWidth = 9;
    ctx.strokeStyle = "#0e1b4d";
    ctx.stroke();
    ctx.lineWidth = 5;
    ctx.strokeStyle = "#ffc933";
    ctx.stroke();
  }
}
