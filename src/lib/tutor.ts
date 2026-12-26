/**
 * The Learn tutor: turns what the camera saw into one short, kind tip, and says it out loud.
 *
 * Everything runs on the phone, so the tip comes at once and works without Gemma. One tip per
 * try, the one that matters most: fixing one thing at a time is easier to follow.
 */
import { shapeHint } from "./handCheck";
import { naturalSpeech } from "./naturalVoice";
import type { WordResult } from "./wordCheck";

/** A movement this much smaller or bigger than hers is worth a word. */
const TOO_SMALL = 0.6;
const TOO_BIG = 1.7;

/** Different words each time, so the tutor does not sound like a recording. */
const PRAISE = ["That's it!", "Well done, you've got it.", "Nice, that's the sign.", "Yes, that's right."];
const CLOSE = ["Close.", "Nearly there.", "Almost."];
const NOT_YET = ["Not yet.", "Keep going.", "Good try."];
let turn = 0;
const pick = (list: string[]) => list[turn++ % list.length];

/** The one change for a whole word, in plain words; empty when nothing stands out. */
export function wordTip(result: WordResult): string {
  if (result.weaker === "place") {
    return result.placeOff ? `Sign it ${result.placeOff === "higher" ? "lower" : "higher"}, where she does` : "Sign it where she does on her body";
  }
  if (result.weaker === "path") {
    const size = result.detail.size;
    if (size !== null && size < TOO_SMALL) return "Make the movement bigger, like hers";
    if (size !== null && size > TOO_BIG) return "Make the movement smaller, like hers";
    return "Follow the way her hands move";
  }
  const shape = result.detail.shape;
  const hint = shape ? shapeHint(shape.attempt, shape.reference, shape.missed) : "";
  return hint || "Match her hand shape more closely";
}

/**
 * What the tutor shows and says after a word: an opening, the score (shown only, so the spoken
 * phrases repeat and the natural voice can keep them ready), then the tip. In a test it only says
 * whether it was right, because a tip would give the answer away.
 */
export function wordFeedback(result: WordResult, inTest: boolean): { shown: string; spoken: string } {
  const score = `${result.score}% match.`;
  if (result.ok) {
    const praise = pick(PRAISE);
    return { shown: `${score} ${praise}`, spoken: praise };
  }
  const opening = result.score >= 50 ? pick(CLOSE) : pick(NOT_YET);
  if (inTest) return { shown: `${score} Not it yet. Try again.`, spoken: `${opening} Try again.` };
  const tip = `${wordTip(result)}.`;
  return { shown: `${score} ${tip} Then try again.`, spoken: `${opening} ${tip}` };
}

// ---- Saying it ----

const synth = typeof window !== "undefined" ? window.speechSynthesis : undefined;
/** The natural voice gets this long; a phrase it has not made yet takes longer, so the device speaks. */
const NATURAL_WAIT_MS = 2500;
let player: HTMLAudioElement | null = null;
let talking: AbortController | null = null;

function savedVoiceKind(): "natural" | "device" {
  try {
    return localStorage.getItem("signbridge.voiceKind") === "device" ? "device" : "natural";
  } catch {
    return "natural";
  }
}

/** A tenth of a second of silence, to wake the audio player up during a tap. */
const SILENCE = "data:audio/wav;base64,UklGRkQDAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YSADAACAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgA==";
let primed = false;

/**
 * Phones, iPhones above all, only let a page speak once it has spoken during a tap. Call this from
 * a tap: it says nothing, quietly, so later tips can be heard. Only the first call does anything.
 */
export function primeSpeech() {
  if (primed) return;
  primed = true;
  try {
    if (synth) {
      const nothing = new SpeechSynthesisUtterance(" ");
      nothing.volume = 0;
      synth.speak(nothing);
    }
    player ??= new Audio();
    player.src = SILENCE;
    void player.play().catch(() => undefined);
  } catch {
    // Without speech the tips still show on screen.
  }
}

/** Stops whatever the tutor is saying. */
export function hush() {
  talking?.abort();
  talking = null;
  player?.pause();
  synth?.cancel();
}

/**
 * Says `text`. With the natural voice chosen (under Speak's voice settings), it is used when the
 * server has the phrase ready in time; otherwise this device's voice speaks at once. The server
 * keeps making the phrase anyway, so the next time it is ready.
 */
export async function say(text: string) {
  hush();
  const controller = new AbortController();
  talking = controller;
  if (savedVoiceKind() === "natural") {
    const timer = setTimeout(() => controller.abort(), NATURAL_WAIT_MS);
    const result = await naturalSpeech(text, { signal: controller.signal }).catch(() => null);
    clearTimeout(timer);
    if (talking !== controller) return; // something newer is being said
    if (result && "audio" in result) {
      player ??= new Audio();
      player.src = result.audio;
      const played = await player.play().then(() => true, () => false);
      if (played) return;
    }
  }
  if (talking !== controller || !synth) return;
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = "en-US";
  synth.speak(utterance);
}

// ---- On or off ----

const TUTOR_KEY = "signbridge.tutor";
/** Spoken feedback is on unless turned off. */
export function tutorOn(): boolean {
  try {
    return localStorage.getItem(TUTOR_KEY) !== "off";
  } catch {
    return true;
  }
}
export function saveTutorOn(on: boolean) {
  try {
    localStorage.setItem(TUTOR_KEY, on ? "on" : "off");
  } catch {
    // Private browsing: the choice lasts until the page closes.
  }
}
