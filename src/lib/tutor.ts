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

/** A short word of praise, different each time. */
export const praise = () => pick(PRAISE);

/**
 * What the app measured about one try, for the AI tutor to put in its own words. Plain facts only:
 * the AI is told never to invent a fix that is not given here. In a test the sign's name stays out.
 */
export function coachNote(attempt: {
  sign: string;
  kind: "letter" | "word";
  tries: number;
  result?: WordResult;
  inTest?: boolean;
}): string {
  const { sign, kind, tries, result, inTest } = attempt;
  const lines = [inTest ? `A ${kind} in a test (do not name it).` : `${kind === "letter" ? "Letter" : "Sign"}: ${sign}.`];
  if (!result || result.ok) {
    lines.push(tries > 1 ? `Result: correct, after ${tries} tries.` : "Result: correct, first try.");
  } else {
    lines.push(`Result: not right yet${result.score >= 50 ? ", but close" : ""}. Tries at this sign so far: ${tries}.`);
    lines.push(inTest ? "This is a test, so give no fix; encourage another try." : `The one fix: ${wordTip(result)}.`);
  }
  return lines.join("\n");
}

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

/** Looked up when needed: some in-app browsers have no speech at all. */
const device = () => (typeof window !== "undefined" ? window.speechSynthesis : undefined);
/** After the natural voice fails, this device speaks for this long before the natural voice is tried again. */
const NATURAL_RETRY_MS = 60_000;
let player: HTMLAudioElement | null = null;
/** The natural voice request or clip under way, if any. */
let talking: AbortController | null = null;
/** The newest tip that came while the natural voice was busy; older ones are dropped. */
let waiting: string | null = null;
/** Until when the natural voice counts as down (Kokoro stopped or unreachable). */
let naturalDownUntil = 0;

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
    const synth = device();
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

/** Stops whatever the tutor is saying, and forgets any tip waiting its turn. */
export function hush() {
  talking?.abort();
  talking = null;
  waiting = null;
  player?.pause();
  device()?.cancel();
}

function sayOnDevice(text: string) {
  const synth = device();
  if (!synth) return;
  synth.cancel();
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = "en-US";
  synth.speak(utterance);
}

/**
 * Says `text` in one voice only. With the natural voice chosen (under Speak's voice settings) and
 * working, the tutor always waits for it, however long a new phrase takes, so the voice never
 * switches between tips. A tip that comes while one is being made or played waits its turn; only
 * the newest waits. If the natural voice cannot be reached (Kokoro is off), this device speaks
 * instead, and keeps speaking for a minute before the natural voice is tried again.
 */
export function say(text: string) {
  if (savedVoiceKind() === "device" || Date.now() < naturalDownUntil) {
    talking?.abort();
    talking = null;
    waiting = null;
    return sayOnDevice(text);
  }
  if (talking) {
    waiting = text;
    return;
  }
  void sayNaturally(text);
}

async function sayNaturally(text: string) {
  const controller = new AbortController();
  talking = controller;
  const result = await naturalSpeech(text, { signal: controller.signal }).catch(() => null);
  if (controller.signal.aborted) return; // stopped meanwhile
  if (!result || !("audio" in result)) {
    // The natural voice is down: speak this tip, and the next ones, on the device for a while.
    talking = null;
    naturalDownUntil = Date.now() + NATURAL_RETRY_MS;
    const next = waiting ?? text;
    waiting = null;
    return sayOnDevice(next);
  }
  player ??= new Audio();
  const done = new Promise<void>((resolve) => {
    player!.onended = () => resolve();
    player!.onerror = () => resolve();
    controller.signal.addEventListener("abort", () => resolve(), { once: true });
  });
  player.src = result.audio;
  const played = await player.play().then(() => true, () => false);
  if (played) await done;
  if (controller.signal.aborted) return;
  talking = null;
  if (!played) sayOnDevice(text); // the phone refused to play audio; the device voice still works
  const next = waiting;
  waiting = null;
  if (next) say(next);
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
