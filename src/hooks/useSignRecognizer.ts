import { useCallback, useEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import type { Guess, Landmark, Prediction, Sample } from "../types";
import { createHandLandmarker } from "../lib/handLandmarker";
import { FEATURE_LENGTH, normalizeHands } from "../lib/normalize";
import { ASL_CONFIDENCE, loadAslReader, spellingHand, type AslReader } from "../lib/aslReader";
import { predict } from "../lib/knn";
import { MoveFollower } from "../lib/moveCheck";
import { loadKnownSigns, MOST_LETTERS, SignSpotter } from "../lib/signSpotter";
import { onSignsChange } from "../lib/avatar/signLibrary";
import { onHardLettersChange, readHardLetters, toggleHardLetter } from "../lib/hardLetters";

// ---------------------------------------------------------------------------
// Tuning constants. They are all in one place because you WILL want to tweak them.
// ---------------------------------------------------------------------------

/** A prediction must be this confident (0..1) for a frame to count toward stability. */
const MIN_CONFIDENCE = 0.6;
/** ...and the same label must hold for this many consecutive frames (~1/3 s at 30 fps). */
const STABLE_FRAMES = 10;
/**
 * The hand must be missing for this many consecutive frames before we treat it as
 * "left the frame". MediaPipe occasionally drops a single frame while tracking, and
 * without this tolerance a hand held perfectly still could type the same letter twice.
 */
const HAND_GONE_FRAMES = 5;
/**
 * A *different* confident label must be seen this many frames in a row before it
 * counts as "the label changed". Stops a one-frame misclassification from re-arming
 * the current letter.
 */
const LABEL_CHANGE_FRAMES = 3;

export const SAMPLES_PER_RECORDING = 30;
/** Minimum gap between captured frames, so 30 samples span about one second. */
const MIN_CAPTURE_GAP_MS = 30;
/** Pause between pressing "Record" and the first capture, so you can get your hand in place. */
const GET_READY_MS = 1500;
/** Give up if the hand was not visible long enough to collect all samples. */
const RECORDING_TIMEOUT_MS = 6000;

/** A taught sign this near is surely meant, even if it also looks like an ASL letter. */
const SURELY_TAUGHT = 0.7;
/** Drawing J starts as an I, and Z as a pointing finger, which may be typed before the line is done. */
const TYPED_ON_THE_WAY: Record<string, string> = { J: "I", Z: "DXGLU" };
const ON_THE_WAY_MS = 4000;
/** After a drawn letter the hand is still in a half-turned shape; do not read that as a letter. */
const AFTER_DRAWING_MS = 1000;

// v2: features grew from 63 (one hand) to 129 (two hands). Old v1 samples are incompatible.
export const SAMPLES_KEY = "signbridge.samples.v2";
/** The text so far survives a visit to the recorder, which needs the camera for itself. */
const TRANSCRIPT_KEY = "signbridge.transcript";

/** Whether recorded words are read as whole signs. On until someone turns it off. */
const WORDS_KEY = "signbridge.words";
function wordsChoice(): boolean {
  try {
    return localStorage.getItem(WORDS_KEY) !== "off";
  } catch {
    return true; // storage can be blocked
  }
}

/** Whether the ASL letters are read without being taught. On until someone turns it off. */
const ASL_KEY = "signbridge.asl";
function aslChoice(): boolean {
  try {
    return localStorage.getItem(ASL_KEY) !== "off";
  } catch {
    return true; // storage can be blocked
  }
}

/** "off" until someone turns the camera on; "starting" waits for the camera and permission. */
export type RecognizerStatus = "off" | "starting" | "loading" | "ready" | "no-camera" | "failed";
export type RecordingPhase = "idle" | "get-ready" | "recording";

// ---------------------------------------------------------------------------
// Sample (de)serialization helpers
// ---------------------------------------------------------------------------

/** Runtime check, because imported JSON is untrusted: a bad file must not crash the classifier. */
function isSample(value: unknown): value is Sample {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.label === "string" &&
    v.label.length > 0 &&
    Array.isArray(v.features) &&
    v.features.length === FEATURE_LENGTH &&
    v.features.every((n) => typeof n === "number" && Number.isFinite(n))
  );
}

/** Parse JSON text into samples. Throws a readable Error if it is not a valid dataset. */
function parseSamples(json: string): Sample[] {
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch {
    throw new Error("File is not valid JSON.");
  }
  if (!Array.isArray(data)) throw new Error("Expected a JSON array of samples.");
  const valid = data.filter(isSample);
  if (valid.length === 0 && data.length > 0) {
    throw new Error(`No valid samples found (each needs a label and ${FEATURE_LENGTH} numbers).`);
  }
  return valid;
}

function countByLabel(samples: Sample[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const s of samples) counts[s.label] = (counts[s.label] ?? 0) + 1;
  return counts;
}

// ---------------------------------------------------------------------------
// The hook
// ---------------------------------------------------------------------------

type ActiveRecording = {
  label: string;
  startedAt: number; // when the capture phase begins (after the get-ready pause)
  lastCaptureAt: number;
  captured: Sample[];
  resolve: (count: number) => void;
};

function savedTranscript(): string {
  try {
    return sessionStorage.getItem(TRANSCRIPT_KEY) ?? "";
  } catch {
    return ""; // storage can be blocked
  }
}

/** `typing`: false while someone teaches signs, so trying a sign out does not write text. */
export function useSignRecognizer({ typing }: { typing: boolean }) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  /** Latest raw landmarks, one array per visible hand. The UI draws skeletons from this without re-rendering. */
  const landmarksRef = useRef<Landmark[][]>([]);

  const [status, setStatus] = useState<RecognizerStatus>("off");
  /** Raised to start, or to try again; 0 is off. */
  const [attempt, setAttempt] = useState(0);
  /** Download of the hand model, 0..1. At 1 it still has to start. */
  const [progress, setProgress] = useState(0);
  /** Pictures captured in the current training recording. */
  const [captured, setCaptured] = useState(0);
  /** How long the current sign has been held, 0..1 of what it takes to type it. Drawn per frame. */
  const holdRef = useRef(0);
  const typingRef = useRef(typing);
  typingRef.current = typing;
  const [error, setError] = useState<string | null>(null);
  const [currentPrediction, setCurrentPrediction] = useState<Prediction | null>(null);
  const [transcript, setTranscript] = useState(savedTranscript);
  /**
   * For every character of the transcript, the letters the camera considered while it was held,
   * best first, or null (spaces, whole words, drawn letters, text from before a reload). Kept in
   * step with the transcript so the spelling fix can offer Gemma the runners-up.
   */
  const guessesRef = useRef<Array<Guess[] | null>>([]);
  if (guessesRef.current.length === 0 && transcript.length > 0) {
    guessesRef.current = Array.from({ length: transcript.length }, () => null);
  }
  useEffect(() => {
    try {
      sessionStorage.setItem(TRANSCRIPT_KEY, transcript);
    } catch {
      /* storage can be blocked; the text is then only kept on this screen */
    }
  }, [transcript]);
  const [samplesPerLabel, setSamplesPerLabel] = useState<Record<string, number>>({});
  const [recordingPhase, setRecordingPhase] = useState<RecordingPhase>("idle");

  // Training data lives in a ref, not state: the detection loop reads it ~30 times a second
  // and must always see the latest value without being re-created on every change.
  const samplesRef = useRef<Sample[]>([]);
  const recordingRef = useRef<ActiveRecording | null>(null);

  // ---- ASL letters, known from the start ----
  const [asl, setAsl] = useState(aslChoice);
  const aslRef = useRef<AslReader | null>(null);
  const running = status === "ready";
  useEffect(() => {
    if (!asl || !running) return;
    let left = false;
    loadAslReader()
      .then((reader) => {
        if (!left) aslRef.current = reader;
      })
      .catch((err) => console.warn("SignBridge: the ASL letters could not be loaded.", err));
    return () => {
      left = true;
      aslRef.current = null;
    };
  }, [asl, running]);
  // ---- Letters flagged as hard: own taught samples come first for them ----
  const [hardLetters, setHardLetters] = useState(readHardLetters);
  const hardRef = useRef(hardLetters);
  hardRef.current = hardLetters;
  useEffect(() => onHardLettersChange(() => setHardLetters(readHardLetters())), []);
  const flagLetter = useCallback((letter: string) => setHardLetters(toggleHardLetter(hardRef.current, letter)), []);

  // ---- Whole signs: every word recorded in the recorder ----
  const [words, setWords] = useState(wordsChoice);
  /** How many recorded words can be read; null while they load. */
  const [knownWords, setKnownWords] = useState<number | null>(null);
  const spotterRef = useRef<SignSpotter | null>(null);
  useEffect(() => {
    if (!words || !running) return;
    let left = false;
    let loadNumber = 0;
    const load = () => {
      const mine = ++loadNumber; // a newer load wins over a slower older one
      loadKnownSigns()
        .then((known) => {
          if (left || mine !== loadNumber) return;
          // Keep the spotter when there is one, so a try under way is not lost.
          if (known.length === 0) spotterRef.current = null;
          else if (spotterRef.current) spotterRef.current.setKnown(known);
          else spotterRef.current = new SignSpotter(known);
          setKnownWords(known.length);
        })
        .catch((err) => console.warn("SignBridge: the recorded words could not be loaded.", err));
    };
    load();
    // A word kept or deleted in the recorder, here or in another tab, counts at once.
    const stop = onSignsChange(load);
    return () => {
      left = true;
      stop();
      spotterRef.current = null;
    };
  }, [words, running]);
  const chooseWords = useCallback((on: boolean) => {
    setWords(on);
    try {
      localStorage.setItem(WORDS_KEY, on ? "on" : "off");
    } catch {
      /* storage can be blocked; the choice then lasts until the page closes */
    }
  }, []);

  const chooseAsl = useCallback((on: boolean) => {
    setAsl(on);
    try {
      localStorage.setItem(ASL_KEY, on ? "on" : "off");
    } catch {
      /* storage can be blocked; the choice then lasts until the page closes */
    }
  }, []);

  /** Replace the dataset, keep derived state + localStorage in sync. */
  const setSamples = useCallback((samples: Sample[]) => {
    samplesRef.current = samples;
    setSamplesPerLabel(countByLabel(samples));
    try {
      localStorage.setItem(SAMPLES_KEY, JSON.stringify(samples));
    } catch (err) {
      // Storage can be full or blocked (private mode). Training still works in memory.
      console.warn("Could not persist samples:", err);
    }
  }, []);

  // ---- Load persisted samples (localStorage first, /samples.json on very first run) ----
  useEffect(() => {
    let cancelled = false;

    const stored = localStorage.getItem(SAMPLES_KEY);
    if (stored !== null) {
      try {
        const samples = parseSamples(stored);
        samplesRef.current = samples;
        setSamplesPerLabel(countByLabel(samples));
      } catch (err) {
        console.warn("Ignoring corrupt saved samples:", err);
      }
      return;
    }

    // First run: try the dataset shipped in /public. A missing file is normal, not an error.
    (async () => {
      try {
        const res = await fetch(`${import.meta.env.BASE_URL}samples.json`);
        if (!res.ok) return;
        // Vite's dev server answers unknown URLs with index.html (HTTP 200!), so we cannot
        // trust res.ok alone - parsing fails for HTML and we simply ignore it.
        const samples = parseSamples(await res.text());
        if (!cancelled && samples.length > 0) setSamples(samples);
      } catch {
        /* no usable samples.json - start empty */
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [setSamples]);

  // ---- Camera + MediaPipe + the requestAnimationFrame detection loop ----
  useEffect(() => {
    setError(null);
    setProgress(0);
    if (attempt === 0) {
      setStatus("off");
      return;
    }
    setStatus("starting");
    const abort = new AbortController();
    let cancelled = false;
    let rafId = 0;
    let stream: MediaStream | null = null;
    let landmarker: Awaited<ReturnType<typeof createHandLandmarker>> | null = null;

    // Per-frame stability state. Plain local variables: they change every frame and
    // the UI never needs to render them.
    let candidate: { label: string; frames: number } | null = null;
    let lastCommitted: string | null = null; // the label we last wrote to the transcript
    let changeCandidate: { label: string; frames: number } | null = null;
    let handMissingFrames = 0;
    let shownPrediction: Prediction | null = null; // what the UI currently displays
    let lastTyped = { label: "", at: 0 };
    /** During a whole-sign try: what was typed meanwhile, so a recognised word can replace it. */
    let tryTyped = { commits: 0, chars: 0 };
    /** While a letter is held: every label considered, summed over the frames, and how many frames. */
    let holdVotes = new Map<string, number>();
    let holdFrames = 0;
    let drawnAt = -Infinity;
    const newFollowers = () => ["J", "Z"].map((letter) => ({ letter, follower: new MoveFollower(letter) }));
    let followers = newFollowers();

    /** Only touch React state when the visible value really changed (avoids 30 renders/s). */
    const showPrediction = (p: Prediction | null) => {
      const same =
        (p === null && shownPrediction === null) ||
        (p !== null &&
          shownPrediction !== null &&
          p.label === shownPrediction.label &&
          Math.round(p.confidence * 100) === Math.round(shownPrediction.confidence * 100));
      if (same) return;
      shownPrediction = p;
      setCurrentPrediction(p);
    };

    const commit = (label: string, guesses: Guess[] | null = null) => {
      // Single characters ("A", "L") are glued together to spell words.
      // Whole-word labels ("HELLO") get a trailing space so words do not run together.
      const text = label.length === 1 ? label : `${label} `;
      const now = performance.now();
      const replace =
        lastTyped.label !== "" &&
        now - lastTyped.at < ON_THE_WAY_MS &&
        (TYPED_ON_THE_WAY[label] ?? "").includes(lastTyped.label);
      const old = lastTyped.label;
      tryTyped = {
        commits: tryTyped.commits + 1,
        chars: tryTyped.chars + text.length - (replace && tryTyped.chars >= old.length ? old.length : 0),
      };
      setTranscript((t) => {
        const cut = replace && t.endsWith(old);
        const kept = guessesRef.current.slice(0, cut ? t.length - old.length : t.length);
        guessesRef.current = [...kept, ...[...text].map((_, i) => (i === 0 && label.length === 1 ? guesses : null))];
        return (cut ? t.slice(0, -old.length) : t) + text;
      });
      lastTyped = { label, at: now };
      // The signer looks at the other person, not at the screen: let them feel it.
      navigator.vibrate?.(30);
    };

    /** A whole sign was read: it takes the place of the letters typed during the try. */
    const typeWord = (word: string, typed: { commits: number; chars: number }) => {
      const text = `${word.toUpperCase()} `;
      setTranscript((t) => {
        const keep = typed.chars <= t.length ? t.length - typed.chars : t.length;
        let base = t.slice(0, keep);
        if (base !== "" && !base.endsWith(" ")) base += " ";
        guessesRef.current = [
          ...guessesRef.current.slice(0, keep),
          ...Array.from({ length: base.length - keep + text.length }, () => null),
        ];
        return base + text;
      });
      lastTyped = { label: "", at: 0 };
      lastCommitted = null;
      navigator.vibrate?.([30, 60, 30]);
    };

    /** Feeds the whole-sign reader. Runs before the letters, so the try starts before they type. */
    const handleWords = (hands: Landmark[][], aspect: number, now: number) => {
      const spotter = spotterRef.current;
      if (!spotter || !typingRef.current) return;
      const before = spotter.isWatching();
      const step = spotter.next(hands, aspect, now / 1000);
      if (!before && spotter.isWatching()) tryTyped = { commits: 0, chars: 0 };
      if (!step.done) return;
      const typed = tryTyped;
      tryTyped = { commits: 0, chars: 0 };
      // Many letters in one try is fingerspelling; leave it to the letters.
      if (step.read && typed.commits <= MOST_LETTERS) typeWord(step.read.word, typed);
    };

    /** Training capture: runs instead of recognition while a recording is active. */
    const handleRecording = (rec: ActiveRecording, features: number[] | null, now: number) => {
      if (now < rec.startedAt) return; // still in the get-ready pause
      setRecordingPhase((p) => (p === "recording" ? p : "recording"));

      if (features && now - rec.lastCaptureAt >= MIN_CAPTURE_GAP_MS) {
        rec.captured.push({ label: rec.label, features });
        rec.lastCaptureAt = now;
        setCaptured(rec.captured.length);
      }

      const done = rec.captured.length >= SAMPLES_PER_RECORDING;
      const timedOut = now - rec.startedAt > RECORDING_TIMEOUT_MS;
      if (done || timedOut) {
        recordingRef.current = null;
        setRecordingPhase("idle");
        if (rec.captured.length > 0) setSamples([...samplesRef.current, ...rec.captured]);
        rec.resolve(rec.captured.length);
      }
    };

    /** A letter just finished in the air, if there is one. */
    const drawnLetter = (hand: Landmark[] | null, aspect: number, now: number): string | null => {
      for (const { letter, follower } of followers) {
        if (follower.next(hand ?? undefined, aspect, now / 1000).ok) {
          followers = newFollowers();
          return letter;
        }
      }
      return null;
    };

    /** Recognition + stability filter. Called once per new video frame. */
    const handleRecognition = (features: number[] | null, hands: Landmark[][], aspect: number, now: number) => {
      // ---- No hand in view ----
      if (!features) {
        candidate = null;
        changeCandidate = null;
        holdRef.current = 0;
        holdVotes = new Map();
        holdFrames = 0;
        handMissingFrames++;
        // Only after several missing frames do we believe the hand really left,
        // which re-arms the last letter so "LL" can be typed.
        if (handMissingFrames >= HAND_GONE_FRAMES) lastCommitted = null;
        showPrediction(null);
        return;
      }
      handMissingFrames = 0;

      const own = predict(samplesRef.current, features);
      const sure = (p: Prediction | null) => p !== null && p.confidence > MIN_CONFIDENCE;
      let prediction = own;
      let needed = MIN_CONFIDENCE;
      const readAsl = aslRef.current;
      // What someone taught comes first; the ASL letters fill in the rest. For a letter flagged as
      // hard, any sure match with their own samples wins: the built-in reader gets it wrong for them.
      const ownFirst = sure(own) && (own!.distance < SURELY_TAUGHT || hardRef.current.has(own!.label));
      if (readAsl && !ownFirst) {
        const hand = spellingHand(hands, aspect);
        const drawn = drawnLetter(hand, aspect, now);
        if (drawn) {
          showPrediction({ label: drawn, confidence: 1, distance: 0 });
          holdRef.current = 1;
          if (typingRef.current) commit(drawn);
          candidate = null;
          lastCommitted = drawn;
          drawnAt = now;
        }
        if (now - drawnAt < AFTER_DRAWING_MS) return;
        const letter = hand && readAsl(hand, aspect);
        if (letter && (letter.confidence > ASL_CONFIDENCE || !own)) {
          prediction = letter;
          needed = ASL_CONFIDENCE;
        }
      }
      showPrediction(prediction);

      // ---- Low confidence or unknown sign: the streak is broken ----
      // We deliberately do NOT clear `lastCommitted` here. The hand is still in view,
      // so a wobble to "unsure" and back to the same sign must not type it twice.
      if (!prediction || prediction.confidence <= needed) {
        candidate = null;
        holdRef.current = 0;
        holdVotes = new Map();
        holdFrames = 0;
        return;
      }

      // ---- Track whether the label genuinely changed away from the committed one ----
      if (lastCommitted !== null && prediction.label !== lastCommitted) {
        changeCandidate =
          changeCandidate?.label === prediction.label
            ? { label: prediction.label, frames: changeCandidate.frames + 1 }
            : { label: prediction.label, frames: 1 };
        if (changeCandidate.frames >= LABEL_CHANGE_FRAMES) {
          lastCommitted = null; // re-armed: the old letter may be typed again later
          changeCandidate = null;
        }
      } else {
        changeCandidate = null;
      }

      // ---- Stability counter: same label, consecutive frames ----
      // A classifier flickers between neighbouring signs for a frame or two. Requiring
      // ~10 identical, confident frames in a row filters that noise out.
      if (candidate?.label !== prediction.label) {
        holdVotes = new Map();
        holdFrames = 0;
      }
      candidate =
        candidate?.label === prediction.label
          ? { label: prediction.label, frames: candidate.frames + 1 }
          : { label: prediction.label, frames: 1 };
      // What else it might have been, over the whole hold, not one picture.
      for (const g of prediction.others ?? []) holdVotes.set(g.label, (holdVotes.get(g.label) ?? 0) + g.confidence);
      holdFrames++;
      holdRef.current =
        candidate.label === lastCommitted ? 1 : Math.min(candidate.frames / STABLE_FRAMES, 1);

      // ---- Commit exactly once per "hold" ----
      // `lastCommitted` makes a held sign type one letter, not one every 10 frames.
      // While teaching nothing is typed, and nothing counts as typed.
      const held = candidate.frames >= STABLE_FRAMES && candidate.label !== lastCommitted;
      if (held && typingRef.current) {
        const guesses =
          holdVotes.size > 1
            ? [...holdVotes]
                .map(([label, sum]) => ({ label, confidence: sum / holdFrames }))
                .sort((a, b) => b.confidence - a.confidence)
                .slice(0, 3)
            : null;
        commit(candidate.label, guesses);
        lastCommitted = candidate.label;
        changeCandidate = null;
      }
    };

    let lastVideoTime = -1;
    const loop = () => {
      rafId = requestAnimationFrame(loop);
      const video = videoRef.current;
      if (!video || !landmarker || video.readyState < 2) return;
      // On a phone the other direction may be on screen. Save the battery until we are back.
      if (video.checkVisibility?.() === false) return;
      if (video.paused) void video.play().catch(() => undefined);

      // rAF can fire faster than the camera delivers frames; skip duplicates.
      if (video.currentTime === lastVideoTime) return;
      lastVideoTime = video.currentTime;

      const now = performance.now();
      let result;
      try {
        result = landmarker.detectForVideo(video, now);
      } catch (err) {
        // Without working graphics every picture fails. Say so instead of waiting forever.
        console.warn("SignBridge: hand tracking stopped.", err);
        cancelAnimationFrame(rafId);
        recordingRef.current?.resolve(0);
        recordingRef.current = null;
        setRecordingPhase("idle");
        setStatus("failed");
        return;
      }
      const hands = result.landmarks.map((landmarks, i) => ({
        landmarks: landmarks as Landmark[],
        // handedness[i][0] is the top guess for hand i. Note MediaPipe assumes a mirrored
        // (selfie) image, so with our unmirrored frames "Left"/"Right" may be swapped. That
        // is harmless: we only need the label to be CONSISTENT between training and use.
        side: result.handedness[i]?.[0]?.categoryName ?? "",
      }));
      landmarksRef.current = hands.map((h) => h.landmarks);
      const features = normalizeHands(hands);

      const rec = recordingRef.current;
      if (rec) {
        // While training, never type into the transcript.
        candidate = null;
        holdRef.current = 0;
        handleRecording(rec, features, now);
      } else {
        const aspect = video.videoWidth / video.videoHeight;
        handleWords(landmarksRef.current, aspect, now);
        handleRecognition(features, landmarksRef.current, aspect, now);
      }
    };

    (async () => {
      // 1. Camera
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: "user" },
          audio: false,
        });
      } catch (err) {
        if (!cancelled) {
          setStatus("no-camera");
          setError(err instanceof Error ? err.message : "Camera unavailable.");
        }
        return;
      }
      if (cancelled) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      const video = videoRef.current;
      if (video) {
        video.srcObject = stream;
        await video.play().catch(() => undefined);
      }

      // 2. Hand model
      setStatus("loading");
      try {
        landmarker = await createHandLandmarker(
          (part) => !cancelled && setProgress(part),
          abort.signal,
        );
      } catch (err) {
        if (!cancelled) {
          console.warn("SignBridge: hand tracking could not start.", err);
          setStatus("failed");
          setError(err instanceof Error ? err.message : String(err));
        }
        return;
      }
      if (cancelled) {
        landmarker.close();
        return;
      }

      setStatus("ready");
      loop();
    })();

    // Cleanup on unmount: stop the loop, release the camera (turns the light off), free wasm memory.
    return () => {
      cancelled = true;
      abort.abort();
      cancelAnimationFrame(rafId);
      landmarksRef.current = [];
      holdRef.current = 0;
      setCurrentPrediction(null);
      stream?.getTracks().forEach((t) => t.stop());
      landmarker?.close();
      const video = videoRef.current;
      if (video) video.srcObject = null;
      // A recording interrupted by unmount would leave its promise hanging.
      recordingRef.current?.resolve(0);
      recordingRef.current = null;
      setRecordingPhase("idle");
    };
  }, [setSamples, attempt]);

  const start = useCallback(() => setAttempt((n) => n + 1), []);
  const stop = useCallback(() => setAttempt(0), []);

  // Someone who allowed the camera before does not want to press the button every time.
  useEffect(() => {
    let left = false;
    navigator.permissions
      ?.query({ name: "camera" as PermissionName })
      .then((p) => !left && p.state === "granted" && setAttempt((n) => n || 1))
      .catch(() => undefined); // some browsers do not know this permission
    return () => {
      left = true;
    };
  }, []);

  // ---- Public actions ----

  /**
   * Capture ~30 frames of the current sign under `label` (over ~1 second, after a short
   * get-ready pause). Resolves with the number of samples actually stored.
   */
  const addSamples = useCallback((label: string): Promise<number> => {
    const clean = label.trim();
    if (!clean || recordingRef.current) return Promise.resolve(0);
    return new Promise((resolve) => {
      const startedAt = performance.now() + GET_READY_MS;
      recordingRef.current = { label: clean, startedAt, lastCaptureAt: 0, captured: [], resolve };
      setCaptured(0);
      setRecordingPhase("get-ready");
    });
  }, []);

  const clearTranscript = useCallback(() => {
    guessesRef.current = [];
    setTranscript("");
  }, []);
  const addSpace = useCallback(
    () =>
      setTranscript((t) => {
        guessesRef.current = [...guessesRef.current.slice(0, t.length), null];
        return t + " ";
      }),
    [],
  );
  const backspace = useCallback(
    () =>
      setTranscript((t) => {
        guessesRef.current = guessesRef.current.slice(0, Math.max(0, t.length - 1));
        return t.slice(0, -1);
      }),
    [],
  );
  /** The guesses for each character of `text`, padded with null where none are known. */
  const guessesFor = useCallback(
    (text: string): Array<Guess[] | null> =>
      Array.from({ length: text.length }, (_, i) => guessesRef.current[i] ?? null),
    [],
  );

  const resetTraining = useCallback(() => setSamples([]), [setSamples]);

  /** The dataset as JSON text, ready to be saved to a file and shared. */
  const exportSamples = useCallback(() => JSON.stringify(samplesRef.current), []);

  /** Merge samples from JSON text into the dataset. Returns how many were added; throws on bad input. */
  const importSamples = useCallback(
    (json: string): number => {
      const incoming = parseSamples(json);
      setSamples([...samplesRef.current, ...incoming]);
      return incoming.length;
    },
    [setSamples],
  );

  return {
    /** The ASL letters are read without being taught. */
    asl,
    chooseAsl,
    /** Recorded words are read as whole signs. */
    words,
    chooseWords,
    knownWords,
    /** Letters flagged as hard, and the way to flag one or take the flag off. */
    hardLetters,
    flagLetter,
    videoRef,
    status,
    progress,
    start,
    stop,
    captured,
    holdRef,
    currentPrediction,
    transcript,
    samplesPerLabel,
    addSamples,
    clearTranscript,
    resetTraining,
    exportSamples,
    importSamples,
    // Extras beyond the agreed list (needed by the UI):
    addSpace,
    backspace,
    guessesFor,
    landmarksRef: landmarksRef as RefObject<Landmark[][]>,
    recordingPhase,
    error,
  };
}
