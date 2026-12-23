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

const SignAvatar = lazy(() => import("./SignAvatar"));

const COUNTDOWN = 3;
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

function download(clip: SignClip) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(clip)], { type: "application/json" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = signFileName(clip);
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
      const reader = await getFrameReader();
      const motion = new LiveMotion();
      let last = performance.now();
      let shown = "";
      let counted = 0;
      let turn = 0;
      let faceSeen = false;
      let countedFrom = last;
      while (!stopped) {
        const video = videoRef.current;
        // A hidden tab gets no new pictures, and need not use the processor.
        if (!video || video.readyState < 2 || document.hidden) {
          await wait(200);
          continue;
        }
        const now = performance.now();
        // Faces change more slowly than hands, so reading every second one is enough here.
        const withFace = turn++ % 2 === 0;
        const frame = await reader.read(video, (now - last) / 1000, withFace);
        if (withFace) faceSeen = !!frame?.face;
        last = now;
        if (stopped) return;
        livePose.current = motion.next(frame, now / 1000, interlockRef.current);
        const next: Seen = { face: faceSeen, body: !!frame, left: !!frame?.left, right: !!frame?.right };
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
      });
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

  const keep = async (clip: SignClip) => {
    try {
      await saveSign(clip);
      setMessage(`Saved "${clip.word}" in this browser. Download it to share it with the team.`);
      setWord("");
      setPhase({ name: "ready" });
      refresh();
    } catch {
      setMessage("Could not save in this browser. Download the sign instead.");
    }
  };

  const remove = async (clip: SignClip) => {
    if (!window.confirm(`Delete "${clip.word}" from this browser?`)) return;
    await deleteSign(clip.language, clip.word).catch(() => setMessage("Could not delete the sign."));
    refresh();
  };

  const busy = phase.name !== "ready";
  const reviewed = phase.name === "review" ? phase.clip : null;
  const reviewItem = useMemo<SignItem | null>(
    () => reviewed && { kind: "sign", label: reviewed.word, clip: reviewed },
    [reviewed],
  );
  const avatarItem = reviewed ? reviewItem : copying ? liveItem : null;
  const named = signKey(word) !== "";
  const exists = saved.some((c) => c.language === language && signKey(c.word) === signKey(word));

  return (
    <div className="app">
      <header>
        <h1>Record a sign</h1>
        <p className="tagline">
          Perform one sign and the avatar learns it. <a href="#">Back to SignBridge</a>
        </p>
      </header>

      <main className="sign-layout">
        <section className="panel" aria-label="Camera">
          <div className="camera camera-wide">
            <video ref={videoRef} muted playsInline aria-label="Webcam preview">
              <track kind="captions" />
            </video>
            {camera !== "ready" && (
              <div className="camera-overlay" role="status">
                {camera === "starting"
                  ? "Starting the camera..."
                  : "No camera available. Allow camera access and reload, or use a video file."}
              </div>
            )}
            {phase.name === "countdown" && (
              <div className="camera-count" role="status">{phase.left}</div>
            )}
            {phase.name === "starting" && (
              <div className="camera-live" role="status">Wait…</div>
            )}
            {phase.name === "filming" && (
              <div className="camera-live" role="status">● Sign now ({phase.left})</div>
            )}
          </div>

          {copying && (
            <ul className="seen" aria-label="What the camera sees">
              {seen === null ? (
                <li>Starting movement tracking…</li>
              ) : (
                (["face", "body", "left", "right"] as const).map((part) => (
                  <li key={part} className={seen[part] ? "is-seen" : ""}>
                    {seen[part] ? "✓" : "✗"} {{ face: "Face", body: "Shoulders", left: "Left hand", right: "Right hand" }[part]}
                  </li>
                ))
              )}
            </ul>
          )}

          <form onSubmit={record}>
            <div className="row">
              <select
                value={language}
                onChange={(e) => setLanguage(e.target.value as SignLanguage)}
                disabled={busy}
                aria-label="Sign language"
              >
                {Object.entries(LANGUAGE_NAMES).map(([id, name]) => (
                  <option key={id} value={id}>{name}</option>
                ))}
              </select>
              <input
                value={word}
                onChange={(e) => setWord(e.target.value)}
                placeholder="Word or phrase, e.g. thank you"
                aria-label="Word or phrase"
                autoComplete="off"
                disabled={busy}
              />
              <select
                value={seconds}
                onChange={(e) => setSeconds(Number(e.target.value))}
                disabled={busy}
                aria-label="Recording length"
              >
                {LENGTHS.map((n) => (
                  <option key={n} value={n}>{n} seconds</option>
                ))}
              </select>
            </div>
            <div className="row">
              <button type="submit" disabled={busy || !named || camera !== "ready"}>
                Record
              </button>
              <label className={`button${busy || !named ? " is-disabled" : ""}`}>
                Use a video file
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
          </form>
          {exists && phase.name === "ready" && (
            <p className="muted">You already have this sign. Keeping a new one replaces it.</p>
          )}
          <p role="status">{message}</p>
          <ul className="muted tips">
            <li>Show your head, your shoulders and both hands, with light in front of you.</li>
            <li>Start with a neutral face, then use your face as you normally would when signing.</li>
            <li>Start with your hands resting. Waiting before and after the sign is cut off.</li>
            <li>The video stays on this computer and is thrown away. Only movement points are kept.</li>
          </ul>
        </section>

        <section className="panel" aria-labelledby="review-title">
          <h2 id="review-title">
            {phase.name === "review" ? `Check "${phase.clip.word}"` : "Avatar"}
          </h2>
          <Suspense fallback={<div className="avatar muted" role="status">Loading the signer…</div>}>
            <SignAvatar
              item={avatarItem}
              step={replay}
              rate={1}
              paused={phase.name === "tracking"}
              mirror // like the camera preview, live and in review, so sides never swap
            />
          </Suspense>
          {phase.name !== "tracking" && (
            <label className="check">
              <input
                type="checkbox"
                checked={reviewed ? (reviewed.interlock ?? false) : interlock}
                onChange={(e) => {
                  const on = e.target.checked;
                  setInterlock(on);
                  // In review the avatar performs the sign again with the change.
                  if (reviewed) setPhase({ name: "review", clip: { ...reviewed, interlock: on } });
                }}
              />
              Weave my fingers together when my hands meet
            </label>
          )}
          {phase.name === "tracking" && (
            <>
              <p role="status">Reading the movement… This can take up to a minute.</p>
              <div
                className="bar"
                role="progressbar"
                aria-label="Reading the movement"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={phase.percent}
              >
                <div className="bar-fill" style={{ width: `${phase.percent}%` }} />
              </div>
            </>
          )}
          {phase.name === "review" ? (
            <>
              <p>Would a signer understand this?</p>
              <p className="muted">
                Shown like a mirror, so it matches your camera. In SignBridge the avatar faces the
                viewer, as a real signer would.
              </p>
              <div className="row">
                <button type="button" onClick={() => setReplay((n) => n + 1)}>Play again</button>
                <button type="button" onClick={() => keep(phase.clip)}>Keep</button>
                <button type="button" onClick={() => download(phase.clip)}>Download</button>
                <button type="button" className="danger" onClick={() => setPhase({ name: "ready" })}>
                  Redo
                </button>
              </div>
            </>
          ) : (
            phase.name !== "tracking" && (
              <>
                <label className="check">
                  <input type="checkbox" checked={live} onChange={(e) => setLive(e.target.checked)} />
                  Copy me live
                </label>
                <p className="muted">
                  {live
                    ? `Works like a mirror. If an arm drops, the camera has lost that hand.${speed ? ` Reading ${speed} pictures per second.` : ""}`
                    : "After recording, the avatar performs your sign here."}
                </p>
              </>
            )
          )}

          <h3>Saved in this browser</h3>
          {saved.length === 0 ? (
            <p className="muted">No signs yet.</p>
          ) : (
            <ul className="saved-signs">
              {saved.map((c) => (
                <li key={`${c.language}/${signKey(c.word)}`}>
                  <span>
                    <strong>{c.word}</strong> <span className="muted">{c.language.toUpperCase()}</span>
                  </span>
                  <button
                    type="button"
                    disabled={busy && phase.name !== "review"}
                    onClick={() => setPhase({ name: "review", clip: c })}
                  >
                    Play
                  </button>
                  <button type="button" onClick={() => download(c)}>Download</button>
                  <button type="button" className="danger" onClick={() => remove(c)}>Delete</button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </main>
    </div>
  );
}
