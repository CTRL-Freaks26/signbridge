import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent } from "react";
import type { SignClip, SignLanguage } from "../lib/avatar/signClip";
import type { LivePose } from "../lib/avatar/signMotion";
import type { SignItem } from "./SignAvatar";
import {
  deleteSign,
  LANGUAGE_NAMES,
  listSavedSigns,
  saveSign,
  signFileName,
  signKey,
} from "../lib/avatar/signLibrary";

import { nextWord, WORD_LIST } from "../lib/avatar/wordList";
import { Bar, Hand, Loader } from "./ui/Hand";
import { Icon } from "./ui/Icon";

const SignAvatar = lazy(() => import("./SignAvatar"));

/** Long enough to sit back after pressing the button. */
const COUNTDOWN = 5;
const LENGTHS = [3, 5, 8, 12];

type Phase =
  | { name: "ready" }
  | { name: "countdown"; left: number }
  | { name: "starting" } // the camera recording has been asked for but has not begun
  | { name: "filming"; left: number }
  | { name: "tracking"; percent: number }
  | { name: "review"; clip: SignClip };

type Seen = { face: boolean; body: boolean; left: boolean; right: boolean };

const REST: LivePose = { left: null, right: null, together: null, face: null };

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** What was understood, so a problem is visible before the sign is kept. */
function summary(clip: SignClip, filmed: number): string {
  const kept = clip.frames[clip.frames.length - 1].t;
  const seen = (side: "left" | "right" | "face") =>
    Math.round((clip.frames.filter((f) => f[side]).length / clip.frames.length) * 100);
  return `Kept ${kept.toFixed(1)} of ${filmed.toFixed(1)} seconds. Left hand seen ${seen("left")}% of the time, right hand ${seen("right")}%, face ${seen("face")}%.`;
}

function download(content: unknown, fileName: string) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(content)], { type: "application/json" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  a.click();
  URL.revokeObjectURL(url);
}

/**
 * Record a real sign and see the avatar perform it. Opened with #record.
 * It replaces the main screen, so the live hand tracking is off and the camera is free.
 */
export default function SignRecorder() {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const mounted = useRef(true);
  const [camera, setCamera] = useState<"starting" | "ready" | "none">("starting");
  const [language, setLanguage] = useState<SignLanguage>("usl");
  const [word, setWord] = useState("");
  const [seconds, setSeconds] = useState(5);
  const [phase, setPhase] = useState<Phase>({ name: "ready" });
  const [message, setMessage] = useState("");
  /** The sign just deleted, until the next message, so a slip can be undone. */
  const [deleted, setDeleted] = useState<SignClip | null>(null);
  useEffect(() => setDeleted(null), [phase, word]);
  /** Download of the trackers, 0..1. */
  const [trackers, setTrackers] = useState(0);
  const [saved, setSaved] = useState<SignClip[]>([]);
  // Raising this number makes the avatar perform the sign again.
  const [replay, setReplay] = useState(0);

  // ---- Live copy: the avatar mirrors the signer, so mistakes show before recording ----
  const [live, setLive] = useState(true);
  const [seen, setSeen] = useState<Seen | null>(null); // null while the trackers load
  const [speed, setSpeed] = useState(0); // camera pictures read per second
  // The camera cannot see how fingers weave together, so the signer says it.
  const [interlock, setInterlock] = useState(false);
  const interlockRef = useRef(interlock);
  interlockRef.current = interlock;
  const filmingRef = useRef(false);
  const livePose = useRef<LivePose>(REST);
  const [liveItem] = useState<SignItem>(() => ({ kind: "live", read: () => livePose.current }));
  // Reading a recording needs the trackers, and in review the avatar shows the recording.
  const copying =
    live && camera === "ready" && phase.name !== "tracking" && phase.name !== "review";
  useEffect(() => {
    if (!copying) return;
    let stopped = false;
    const run = async () => {
      const [{ getFrameReader }, { LiveMotion }] = await Promise.all([
        import("../lib/avatar/frameReader"),
        import("../lib/avatar/signMotion"),
      ]);
      const reader = await getFrameReader((part) => !stopped && setTrackers(Math.round(part * 100) / 100));
      const motion = new LiveMotion();
      let last = performance.now();
      let shown = "";
      let counted = 0;
      let countedFrom = last;
      while (!stopped) {
        const video = videoRef.current;
        // A hidden tab gets no new pictures, and need not use the processor.
        if (!video || video.readyState < 2 || document.hidden) {
          await wait(200);
          continue;
        }
        const now = performance.now();
        const frame = await reader.read(video, (now - last) / 1000);
        last = now;
        if (stopped) return;
        livePose.current = motion.next(frame, now / 1000, interlockRef.current);
        const next: Seen = { face: !!frame?.face, body: !!frame, left: !!frame?.left, right: !!frame?.right };
        // Re-render only when something changed, not for every camera picture.
        if (JSON.stringify(next) !== shown) {
          shown = JSON.stringify(next);
          setSeen(next);
        }
        counted++;
        if (now - countedFrom > 2000) {
          setSpeed(Math.round((counted * 1000) / (now - countedFrom)));
          counted = 0;
          countedFrom = now;
        }
        // Never faster than the camera. While filming, rest as long as each reading took: the
        // recording needs the processor more than the live copy does.
        const took = performance.now() - now;
        await wait(Math.max(filmingRef.current ? took : 0, 33 - took));
      }
    };
    run().catch((err) => {
      console.warn("SignBridge: live copying stopped.", err);
      if (stopped) return;
      setLive(false);
      setMessage("The avatar cannot copy you live on this device. Recording still works.");
    });
    return () => {
      stopped = true;
      livePose.current = REST;
    };
  }, [copying]);

  const refresh = useCallback(() => {
    listSavedSigns()
      .then(setSaved)
      .catch(() => setMessage("This browser blocks storage, so signs can only be downloaded."));
  }, []);

  useEffect(() => {
    mounted.current = true;
    refresh();
    let cancelled = false;
    navigator.mediaDevices
      ?.getUserMedia({
        // Sharper than live tracking uses: fingers need the detail, and speed does not matter.
        video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: "user" },
        audio: false,
      })
      .then((stream) => {
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          void videoRef.current.play().catch(() => {});
        }
        setCamera("ready");
      })
      .catch(() => !cancelled && setCamera("none"));
    if (!navigator.mediaDevices) setCamera("none");
    return () => {
      cancelled = true;
      mounted.current = false;
      streamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, [refresh]);

  const track = async (video: Blob) => {
    setPhase({ name: "tracking", percent: 0 });
    try {
      // Loaded on demand: the tracking models are large.
      const { trackVideo } = await import("../lib/avatar/trackVideo");
      const { clip, filmed } = await trackVideo(video, word.trim(), language, (done) => {
        if (mounted.current) setPhase({ name: "tracking", percent: Math.round(done * 100) });
      }, (part) => mounted.current && setTrackers(Math.round(part * 100) / 100));
      if (!mounted.current) return;
      setMessage(summary(clip, filmed));
      setPhase({ name: "review", clip: interlockRef.current ? { ...clip, interlock: true } : clip });
    } catch (err) {
      if (!mounted.current) return;
      setMessage(err instanceof Error ? err.message : "The sign could not be read. Try again.");
      setPhase({ name: "ready" });
    }
  };

  const record = async (e: FormEvent) => {
    e.preventDefault();
    const stream = streamRef.current;
    if (!stream || !signKey(word) || phase.name !== "ready") return;
    setMessage("");
    for (let left = COUNTDOWN; left > 0; left--) {
      setPhase({ name: "countdown", left });
      await wait(1000);
      if (!mounted.current) return;
    }
    try {
      const recorder = new MediaRecorder(stream, { videoBitsPerSecond: 6_000_000 });
      const parts: Blob[] = [];
      recorder.ondataavailable = (ev) => parts.push(ev.data);
      const stopped = new Promise((r) => (recorder.onstop = r));
      // On a busy computer the recording begins seconds after start(). Counting from start()
      // then cuts the sign short, so wait until it has really begun.
      const begun = new Promise((r) => (recorder.onstart = r));
      filmingRef.current = true;
      setPhase({ name: "starting" });
      recorder.start();
      await Promise.race([begun, stopped]);
      const from = performance.now();
      for (let left = seconds; left > 0 && recorder.state !== "inactive"; ) {
        if (!mounted.current) return;
        setPhase({ name: "filming", left });
        // Aim at the clock, so late timers do not add up.
        await wait(Math.max(0, from + (seconds - left + 1) * 1000 - performance.now()));
        left--;
      }
      filmingRef.current = false;
      if (recorder.state !== "inactive") recorder.stop();
      await stopped;
      if (mounted.current) await track(new Blob(parts, { type: recorder.mimeType }));
    } catch {
      filmingRef.current = false;
      if (!mounted.current) return;
      setMessage("This browser could not record from the camera. Try Chrome or Edge.");
      setPhase({ name: "ready" });
    }
  };

  // ---- Word list: record a whole vocabulary, one word after the other ----
  const [listing, setListing] = useState(false);
  const ofLanguage = saved.filter((c) => c.language === language);
  const recorded = new Set(ofLanguage.map((c) => signKey(c.word)));
  const listDone = WORD_LIST.filter((w) => recorded.has(signKey(w))).length;
  const recordButton = useRef<HTMLButtonElement | null>(null);
  // After Keep the next word is ready, so Enter or Space should record it.
  useEffect(() => {
    if (listing && phase.name === "ready") recordButton.current?.focus();
  }, [listing, phase.name]); // not `word`: that would pull the cursor out of the text box

  const keep = async (clip: SignClip) => {
    try {
      await saveSign(clip);
      setMessage(`Kept “${clip.word}” in this browser.`);
      const next = listing ? nextWord(clip.word, new Set([...recorded, signKey(clip.word)])) : null;
      setWord(next ?? "");
      if (listing && !next) {
        setListing(false);
        setMessage("The word list is finished. Press Download all to put the signs in the app.");
      }
      setPhase({ name: "ready" });
      refresh();
    } catch {
      setMessage("Could not save in this browser. Download the sign instead.");
    }
  };

  const remove = async (clip: SignClip) => {
    try {
      await deleteSign(clip.language, clip.word);
      setMessage(`Deleted “${clip.word}”.`);
      setDeleted(clip);
    } catch {
      setMessage("The sign could not be deleted. Reload the page and try again.");
    }
    refresh();
  };

  const undoDelete = async () => {
    if (!deleted) return;
    try {
      await saveSign(deleted);
      setMessage(`“${deleted.word}” is back.`);
      setDeleted(null);
    } catch {
      setMessage("The sign could not be restored.");
    }
    refresh();
  };

  const busy = phase.name !== "ready";
  // On a phone the button may be scrolled below the picture that matters now.
  useEffect(() => {
    if (busy) window.scrollTo({ top: 0, behavior: "smooth" });
  }, [busy, phase.name === "review"]);
  const reviewed = phase.name === "review" ? phase.clip : null;
  const reviewItem = useMemo<SignItem | null>(
    () => reviewed && { kind: "sign", label: reviewed.word, clip: reviewed },
    [reviewed],
  );
  const avatarItem = reviewed ? reviewItem : copying ? liveItem : null;
  const named = signKey(word) !== "";
  const exists = recorded.has(signKey(word));

  const loadingTrackers = copying && seen === null;

  return (
    <main className="recorder" data-phase={phase.name}>
      <div className="studio" data-main={reviewed ? "avatar" : "camera"}>
        <section className="tile tile-camera camera" aria-label="Camera">
          <video ref={videoRef} muted playsInline aria-label="Your camera">
            <track kind="captions" />
          </video>
          {camera === "starting" && (
            <div className="stage-message">
              <Loader label="Starting the camera" detail="Allow the camera if your browser asks." />
            </div>
          )}
          {camera === "none" && (
            <div className="stage-message" role="alert">
              <p className="stage-title">SignBridge cannot see you</p>
              <p>Allow the camera for this site and reload, or use a video file.</p>
            </div>
          )}
          {phase.name === "countdown" && (
            <div className="stage-message is-over-video" role="status" aria-label={`${phase.left}`}>
              <Hand value={phase.left / COUNTDOWN} size="clamp(130px, 34vmin, 260px)" />
              <p className="stage-title">Get ready</p>
            </div>
          )}
          {phase.name === "starting" && (
            <div className="stage-message is-over-video">
              <Loader label="Starting to film" />
            </div>
          )}
          {phase.name === "filming" && (
            <div className="filming" role="status">
              <p>
                Sign now <span className="number">{phase.left}</span>
              </p>
              <div className="filming-time" style={{ animationDuration: `${seconds}s` }} />
            </div>
          )}
          {phase.name === "tracking" && (
            <div className="stage-message is-over-video">
              {trackers > 0 && trackers < 1 ? (
                <Loader label="Downloading movement tracking" value={trackers} />
              ) : (
                <Loader
                  label="Reading your movement"
                  detail="This can take up to a minute."
                  value={phase.percent / 100}
                  size={120}
                />
              )}
            </div>
          )}
          {copying && phase.name === "ready" && (
            <div className="seen-box">
              {loadingTrackers ? (
                <div className="seen-loading">
                  <Hand value={trackers < 1 ? trackers : undefined} size={26} />
                  <span>
                    {trackers < 1 ? (
                      <>Downloading movement tracking <span className="number">{Math.round(trackers * 100)}%</span></>
                    ) : (
                      "Starting movement tracking…"
                    )}
                  </span>
                </div>
              ) : (
                <ul className="seen" aria-label="What the camera sees">
                  {(["face", "body", "left", "right"] as const).map((part) => (
                    <li key={part} className={seen?.[part] ? "is-seen" : ""}>
                      <Icon name={seen?.[part] ? "check" : "close"} />
                      {{ face: "Face", body: "Shoulders", left: "Left hand", right: "Right hand" }[part]}
                      <span className="sr-only">{seen?.[part] ? " visible" : " not visible"}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </section>

        <section className="tile tile-avatar" aria-label="Avatar">
          <Suspense fallback={<div className="avatar"><Loader label="Downloading the signer" value={0} /></div>}>
            <SignAvatar
              item={avatarItem}
              step={replay}
              rate={1}
              paused={phase.name === "tracking"}
              mirror // like the camera preview, live and in review, so sides never swap
            />
          </Suspense>
        </section>
      </div>

      <div className="desk">
        {reviewed ? (
          <section className="review" aria-labelledby="review-title">
            <h1 id="review-title">{reviewed.word}</h1>
            <p>Would a signer understand this? It is shown like a mirror, to match your camera.</p>
            <div className="row is-actions">
              <button type="button" className="btn is-main" onClick={() => keep(reviewed)}>
                <Icon name="check" />
                Keep
              </button>
              <button type="button" className="btn is-outline" onClick={() => setPhase({ name: "ready" })}>
                Redo
              </button>
            </div>
            <div className="row is-tight">
              <button type="button" className="btn is-quiet" onClick={() => setReplay((n) => n + 1)}>
                <Icon name="replay" />
                Play again
              </button>
              <button
                type="button"
                className="btn is-quiet"
                onClick={() => download(reviewed, signFileName(reviewed))}
              >
                Download
              </button>
            </div>
          </section>
        ) : (
          <form className="record-form" onSubmit={record}>
            <h1 className="sr-only">Record a sign</h1>
            <label className="field is-big">
              {listing ? "Now sign" : "What will you sign?"}
              <input
                value={word}
                onChange={(e) => setWord(e.target.value)}
                placeholder="thank you…"
                autoComplete="off"
                enterKeyHint="done"
                name="word"
                disabled={busy}
              />
            </label>
            <div className="field-pair">
              <label className="field">
                Sign language
                <select
                  value={language}
                  onChange={(e) => {
                    setLanguage(e.target.value as SignLanguage);
                    setListing(false); // each language has its own progress
                  }}
                  disabled={busy}
                >
                  {Object.entries(LANGUAGE_NAMES).map(([id, name]) => (
                    <option key={id} value={id}>{name}</option>
                  ))}
                </select>
              </label>
              <label className="field">
                Film for
                <select value={seconds} onChange={(e) => setSeconds(Number(e.target.value))} disabled={busy}>
                  {LENGTHS.map((n) => (
                    <option key={n} value={n}>{n} seconds</option>
                  ))}
                </select>
              </label>
            </div>
            <div className="row is-actions record-bar">
              <button
                ref={recordButton}
                type="submit"
                className="btn is-main is-record"
                disabled={busy || !named || camera !== "ready"}
              >
                {phase.name === "ready" ? (exists ? "Record again" : "Record") : phase.name === "tracking" ? "Reading…" : "Filming…"}
              </button>
              <label className={`btn is-outline${busy || !named ? " is-disabled" : ""}`}>
                Use a video
                <input
                  type="file"
                  accept="video/*"
                  className="sr-only"
                  disabled={busy || !named}
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = "";
                    setMessage("");
                    if (file) void track(file);
                  }}
                />
              </label>
            </div>
            {exists && phase.name === "ready" && (
              <p className="hint">You already have this sign. Keeping a new one replaces it.</p>
            )}
          </form>
        )}

        <p className="notice" role="status">
          {message}
          {deleted && (
            <button type="button" className="btn is-link" onClick={undoDelete}>
              Undo
            </button>
          )}
        </p>

        {!reviewed && (
          <section className="word-list" aria-labelledby="list-title">
            <div className="word-list-head">
              <h2 id="list-title">Word list</h2>
              <p className="number">
                {listDone} of {WORD_LIST.length} in {language.toUpperCase()}
              </p>
            </div>
            <Bar label="Words recorded" value={listDone / WORD_LIST.length} />
            <div className="row is-tight">
              {listing ? (
                <>
                  <button
                    type="button"
                    className="btn is-outline"
                    disabled={busy}
                    onClick={() => setWord(nextWord(word, recorded) ?? word)}
                  >
                    Skip this word
                  </button>
                  <button
                    type="button"
                    className="btn is-quiet"
                    disabled={busy}
                    onClick={() => {
                      setListing(false);
                      setWord("");
                    }}
                  >
                    Stop the list
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="btn is-outline"
                  disabled={busy || listDone === WORD_LIST.length}
                  onClick={() => {
                    setListing(true);
                    setMessage("");
                    setWord(nextWord("", recorded) ?? "");
                  }}
                >
                  {listDone > 0 ? "Continue the list" : "Record the list"}
                </button>
              )}
            </div>
            <details>
              <summary>All words</summary>
              <ul className="words">
                {WORD_LIST.map((w) => {
                  const done = recorded.has(signKey(w));
                  return (
                    <li key={w}>
                      <button
                        type="button"
                        className={done ? "is-done" : ""}
                        aria-pressed={signKey(w) === signKey(word)}
                        disabled={busy}
                        onClick={() => setWord(w)}
                      >
                        {done && <Icon name="check" />}
                        {w}
                        {done && <span className="sr-only"> (recorded)</span>}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </details>
          </section>
        )}

        <details>
          <summary>How to film a clear sign</summary>
          <ul className="tips">
            <li>Show your head, your shoulders and both hands, with light in front of you.</li>
            <li>Start with a neutral face, then use your face as you normally would when signing.</li>
            <li>Start with your hands resting. Waiting before and after the sign is cut off.</li>
            <li>The video stays on this device and is thrown away. Only movement points are kept.</li>
          </ul>
        </details>

        <details open={reviewed ? true : undefined}>
          <summary>Avatar options</summary>
          <label className="check">
            <input
              type="checkbox"
              checked={reviewed ? (reviewed.interlock ?? false) : interlock}
              disabled={phase.name === "tracking"}
              onChange={(e) => {
                const on = e.target.checked;
                setInterlock(on);
                // In review the avatar performs the sign again with the change.
                if (reviewed) setPhase({ name: "review", clip: { ...reviewed, interlock: on } });
              }}
            />
            Weave my fingers together when my hands meet
          </label>
          {!reviewed && (
            <>
              <label className="check">
                <input type="checkbox" checked={live} onChange={(e) => setLive(e.target.checked)} />
                Copy me live
              </label>
              <p className="hint">
                {live
                  ? `Works like a mirror. If an arm drops, the camera has lost that hand.${speed ? ` Reading ${speed} pictures per second.` : ""}`
                  : "After recording, the avatar performs your sign."}
              </p>
            </>
          )}
        </details>

        <section className="saved" aria-labelledby="saved-title">
          <div className="word-list-head">
            <h2 id="saved-title">Your signs</h2>
            {saved.length > 0 && (
              <button
                type="button"
                className="btn is-quiet"
                disabled={ofLanguage.length === 0}
                onClick={() => download({ signs: ofLanguage }, `signbridge-${language}.json`)}
              >
                {`Download all ${language.toUpperCase()} (${ofLanguage.length})`}
              </button>
            )}
          </div>
          {saved.length === 0 ? (
            <p className="hint">Signs you keep are saved in this browser and listed here.</p>
          ) : (
            <ul className="saved-signs">
              {saved.map((c) => (
                <li key={`${c.language}/${signKey(c.word)}`}>
                  <button
                    type="button"
                    className="btn is-quiet saved-play"
                    disabled={busy && phase.name !== "review"}
                    onClick={() => setPhase({ name: "review", clip: c })}
                    aria-label={`Play ${c.word}, ${c.language.toUpperCase()}`}
                  >
                    <Icon name="play" />
                    <strong>{c.word}</strong>
                    <span>{c.language.toUpperCase()}</span>
                  </button>
                  <button
                    type="button"
                    className="btn is-quiet"
                    onClick={() => download(c, signFileName(c))}
                    aria-label={`Download ${c.word}`}
                  >
                    Download
                  </button>
                  <button
                    type="button"
                    className="btn is-quiet"
                    onClick={() => remove(c)}
                    aria-label={`Delete ${c.word}`}
                  >
                    Delete
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </main>
  );
}
