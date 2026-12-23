/**
 * Picks how sharply to draw the avatar.
 *
 * It starts at the sharpest useful setting and goes lower only when that demonstrably helps.
 * If frames are slow because the computer is busy with something else (hand tracking), a
 * blurrier avatar would not be any smoother, so the sharp picture is restored and kept.
 */
const SLOW_FRAME_S = 1 / 24;
const FAST_FRAME_S = 1 / 45;
/** Frames averaged before deciding, so one hiccup changes nothing. */
const WINDOW = 20;
/** On a very slow device 20 frames take too long; a few long ones are proof enough. */
const WINDOW_S = 1;
const FEWEST = 3;
const STEP = 0.7;
const MIN_RATIO = 0.35;

export class PictureQuality {
  ratio: number;
  private readonly best: number;
  private sum = 0;
  private frames = 0;
  /** Average frame time before the last step down, while waiting to see if it helped. */
  private before: number | null = null;
  private settled = false;
  /** Every return to a sharper picture that fails makes the next attempt wait longer. */
  private goodWindows = 0;
  private patience = 6;

  constructor(devicePixelRatio: number) {
    // On an ordinary screen, draw 1.5x too large and shrink: it smooths fingers and outlines.
    this.best = devicePixelRatio < 1.5 ? 1.5 : Math.min(devicePixelRatio, 2);
    this.ratio = this.best;
  }

  /** Report one frame's duration. Returns true when `ratio` changed. */
  frame(seconds: number): boolean {
    this.sum += seconds;
    this.frames++;
    if (this.frames < WINDOW && !(this.sum > WINDOW_S && this.frames >= FEWEST)) return false;
    const average = this.sum / this.frames;
    this.sum = 0;
    this.frames = 0;
    if (this.settled) return false;

    const { before } = this;
    this.before = null;
    if (before !== null && average > before * 0.85) {
      // Drawing half the pixels saved almost nothing: the picture was not the problem.
      this.settled = true;
      return this.change(this.best);
    }
    if (average > SLOW_FRAME_S && this.ratio > MIN_RATIO) {
      this.goodWindows = 0;
      this.before = average;
      return this.change(Math.max(this.ratio * STEP, MIN_RATIO));
    }
    if (average < FAST_FRAME_S && this.ratio < this.best && ++this.goodWindows >= this.patience) {
      this.goodWindows = 0;
      this.patience *= 3;
      return this.change(Math.min(this.ratio / STEP, this.best));
    }
    return false;
  }

  private change(ratio: number): boolean {
    const changed = ratio !== this.ratio;
    this.ratio = ratio;
    return changed;
  }
}
