/**
 * Joins recorded signs into a sentence. Every recording starts by raising the hands and ends by
 * lowering them. Signers do that once per sentence, not once per word, so between two signs those
 * parts are left out. Kept free of 3D code: the main page needs the timing.
 */
import type { Vec3 } from "./aslPoses";
import type { ClipFrame, SignClip } from "./signClip";

/** The part of a recording to play, and the time to travel into it. All in seconds. */
export type Span = { from: number; to: number; lead: number };

/** Time to travel into a sign from rest or from a spelled letter. */
const LEAD_S = 0.35;
/** Below this height (metres from the shoulders) hands are resting, not signing. */
const LOW = -0.15;
/** A raise that takes longer than this is not a raise. */
const MAX_RAISE_S = 0.9;
/** What must be left of a sign for it to still be a sign. */
const MIN_LEFT_S = 0.3;

const distance = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** Both wrists, measured from the middle of the shoulders. */
const wristsOf = ({ body }: ClipFrame): [Vec3, Vec3] => {
  const at = (n: number): Vec3 => [
    body[n][0] - (body[0][0] + body[1][0]) / 2,
    body[n][1] - (body[0][1] + body[1][1]) / 2,
    body[n][2] - (body[0][2] + body[1][2]) / 2,
  ];
  return [at(4), at(5)];
};
const travel = (a: [Vec3, Vec3], b: [Vec3, Vec3]) =>
  Math.max(distance(a[0], b[0]), distance(a[1], b[1]));

/** Like travel, but depth counts little: the tracker guesses it, and drifts while hands rest. */
const seenTravel = (a: [Vec3, Vec3], b: [Vec3, Vec3]) => {
  const flat = ([x, y, z]: Vec3): Vec3 => [x, y, z * 0.3];
  return travel([flat(a[0]), flat(a[1])], [flat(b[0]), flat(b[1])]);
};

/** The middle value of the first few frames, because any one of them can be misread. */
function restingPlace(wrists: [Vec3, Vec3][]): [Vec3, Vec3] {
  const few = wrists.slice(0, 5);
  const middle = (side: 0 | 1, axis: number) =>
    few.map((w) => w[side][axis]).sort((a, b) => a - b)[few.length >> 1];
  const place = (side: 0 | 1): Vec3 => [middle(side, 0), middle(side, 1), middle(side, 2)];
  return [place(0), place(1)];
}

/**
 * Frames to skip at the start of a recording. `wait`: the hands have not moved yet. `raise`: they
 * are also on their way up from rest. They move fast on the way and slow down where the sign
 * begins. `share` of that time is skipped, never all of it: if the way up was part of the sign
 * after all, its direction stays visible.
 */
function framesToSkip(wrists: [Vec3, Vec3][], fps: number, share: number) {
  const nothing = { wait: 0, raise: 0 };
  const rest = restingPlace(wrists);
  if (wrists.length < 8 || rest.some((w) => w[1] > LOW)) return nothing;
  const away = wrists.map((w) => seenTravel(rest, w));
  const left = away.findIndex((_, i) => away.slice(i, i + 3).every((d) => d > 0.07));
  if (left < 0) return nothing; // only the fingers moved
  // A fifth of a second before the first movement, so it does not start abruptly.
  const wait = Math.max(0, left - Math.round(fps / 5));

  // Compare two frames apart on each side, which evens out tracking jitter.
  const speed = wrists.map((_, i) => {
    const a = Math.max(0, i - 2);
    const b = Math.min(wrists.length - 1, i + 2);
    return (seenTravel(wrists[a], wrists[b]) / (b - a)) * fps;
  });
  let fastest = 0;
  let arrived = -1;
  for (let i = left; i < wrists.length - 1; i++) {
    fastest = Math.max(fastest, speed[i]);
    // Close to rest, slowing down is only a wobble at the start of the movement.
    if (away[i] > 0.12 && speed[i] < fastest * 0.4 && speed[i] <= speed[i + 1]) {
      arrived = i;
      break;
    }
  }
  // Never slowed down, or never came up: the movement IS the sign.
  if (arrived < 0 || wrists[arrived].every((w) => w[1] < LOW)) return { wait, raise: wait };
  if ((arrived - left) / fps > MAX_RAISE_S) return { wait, raise: wait };
  // A share of the time, not of the distance: the distance jumps when a hidden hand is found.
  return { wait, raise: left + Math.round((arrived - left) * share) };
}

/** Frame numbers: the recording without waiting, and the sign itself without raise and drop. */
type Cuts = { wake: number; start: number; end: number; sleep: number };
const cuts = new WeakMap<SignClip, Cuts>();
function findCuts(clip: SignClip): Cuts {
  let found = cuts.get(clip);
  if (!found) {
    const { frames } = clip;
    const last = frames.length - 1;
    const fps = last / (frames[last].t || 1);
    const wrists = frames.map(wristsOf);
    const head = framesToSkip(wrists, fps, 0.7);
    // Lowering the hands is raising them, backwards. Less is kept: a sign is over once it ends.
    const tail = framesToSkip([...wrists].reverse(), fps, 0.85);
    found = { wake: head.wait, start: head.raise, end: last - tail.raise, sleep: last - tail.wait };
    if ((found.end - found.start) / fps < MIN_LEFT_S) found = { wake: 0, start: 0, end: last, sleep: last };
    cuts.set(clip, found);
  }
  return found;
}

/**
 * How to play `clip` between its neighbours. A neighbour is a recorded sign, "letter" for
 * fingerspelling, or null at the edge of the sentence, where the hands do come from rest.
 */
export function spanOf(
  before: SignClip | "letter" | null,
  clip: SignClip,
  after: SignClip | "letter" | null,
): Span {
  const { frames } = clip;
  const { wake, start, end, sleep } = findCuts(clip);
  const first = before ? start : wake;
  let lead = LEAD_S;
  if (before && before !== "letter") {
    // Far apart takes longer, but less than in proportion, as with real hands.
    const way = travel(wristsOf(before.frames[findCuts(before).end]), wristsOf(frames[first]));
    lead = Math.min(Math.max(0.16 + 0.55 * way, 0.2), 0.5);
  }
  return { from: frames[first].t, to: frames[after ? end : sleep].t, lead };
}

/** How long a span takes. `rate` 1 = as recorded. */
export const spanSeconds = ({ from, to, lead }: Span, rate: number): number =>
  (lead + to - from) / rate;
