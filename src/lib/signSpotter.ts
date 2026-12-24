/**
 * Reads whole signs: every word recorded in the recorder (in either language) can be recognised
 * in Sign to text. One try runs from the moment a hand comes into view until the hands have been
 * gone a moment. That try is compared with every recording, the same way the Learn screen checks
 * a word (wordCheck.ts), and the closest one wins if it is close enough and clearly closer than
 * the next best.
 *
 * Nothing is trained: a word is known as soon as someone records it. Letters, taught signs and
 * this reader run side by side; a recognised word replaces the stray letters typed during the try.
 */
import type { Landmark } from "../types";
import { findSigns, type SignLanguage } from "./avatar/signLibrary";
import { compareSteps, stepsFromCamera, stepsFromClip, WordRecorder, type Step } from "./wordCheck";

/** A word counts as read at or above this score. Higher than the Learn pass mark: nobody asked for this word. */
export const READ_SCORE = 80;
/** The winner must beat the next word by this much, or the two look too much alike to choose. */
const MARGIN = 8;
/** One try lasts at most this long, in seconds. */
const LONGEST_TRY = 6;
/** A try that typed more letters than this was fingerspelling, not a sign. */
export const MOST_LETTERS = 2;

export type Known = { word: string; steps: Step[]; summary?: Summary };

/** A rough picture of a whole sign: its average hand shape, and how often two hands show. */
type Summary = { shape: number[]; twoHands: number };
/** Only this many of the roughly closest words get the full comparison, so it stays quick on a phone. */
const SHORTLIST = 25;

function summarise(steps: Step[]): Summary {
  const hands = steps.flatMap((s) => s.filter((h) => h !== null));
  const shape = new Array<number>(hands[0]?.shape.length ?? 0).fill(0);
  for (const h of hands) h!.shape.forEach((n, i) => (shape[i] += n / hands.length));
  const twoHands = steps.filter((s) => s[0] && s[1]).length / (steps.length || 1);
  return { shape, twoHands };
}
const roughlyApart = (a: Summary, b: Summary) => {
  let sum = 0;
  for (let i = 0; i < Math.min(a.shape.length, b.shape.length); i++) sum += (a.shape[i] - b.shape[i]) ** 2;
  return Math.sqrt(sum) + 4 * Math.abs(a.twoHands - b.twoHands);
};
export type Read = { word: string; score: number };

/** All recorded words, ready to compare. Words recorded in both languages are kept once per language. */
export async function loadKnownSigns(languages: SignLanguage[] = ["usl", "asl"]): Promise<Known[]> {
  const known: Known[] = [];
  for (const language of languages) {
    const signs = await findSigns(language);
    for (const [word, load] of signs) {
      try {
        const steps = stepsFromClip(await load());
        if (steps.length >= 2) known.push({ word, steps, summary: summarise(steps) });
      } catch {
        /* a sign that fails to load is simply not read */
      }
    }
  }
  return known;
}

/** The best word for one try, or null when none is close enough or two are too alike. */
export function readSign(known: Known[], attempt: Step[]): Read | null {
  // First a quick rough sort, then the full comparison for the closest few only.
  const mine = summarise(attempt);
  const shortlist =
    known.length <= SHORTLIST
      ? known
      : known
          .map((k) => ({ k, apart: roughlyApart(k.summary ?? (k.summary = summarise(k.steps)), mine) }))
          .sort((x, y) => x.apart - y.apart)
          .slice(0, SHORTLIST)
          .map((x) => x.k);
  let best: Read | null = null;
  let second = 0;
  for (const k of shortlist) {
    const result = compareSteps(k.steps, attempt);
    if (!result) return null; // too little movement to read anything
    if (!best || result.score > best.score) {
      if (best && best.word !== k.word) second = Math.max(second, best.score);
      best = { word: k.word, score: result.score };
    } else if (k.word !== best.word) {
      second = Math.max(second, result.score);
    }
  }
  if (!best || best.score < READ_SCORE || best.score - second < MARGIN) return null;
  return best;
}

/** Follows the camera, one try at a time. */
export class SignSpotter {
  private recorder = new WordRecorder(LONGEST_TRY);
  constructor(private known: Known[]) {}

  /** Swap in a new list of words, for example after one was recorded. A try under way carries on. */
  setKnown(known: Known[]): void {
    this.known = known;
  }

  /** True from the first picture of a try until it ends. */
  isWatching(): boolean {
    return this.recorder.isRecording();
  }

  /** Feed every picture. When a try ends, returns the word read (or null) and starts afresh. */
  next(hands: Landmark[][], aspect: number, seconds: number): { done: false } | { done: true; read: Read | null } {
    const pictures = this.recorder.next(hands, aspect, seconds);
    if (!pictures) return { done: false };
    this.recorder = new WordRecorder(LONGEST_TRY);
    return { done: true, read: this.known.length > 0 ? readSign(this.known, stepsFromCamera(pictures)) : null };
  }
}
