import { lazy, Suspense, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { HandLandmarker } from "@mediapipe/tasks-vision";
import { useLiveCopy } from "../hooks/useLiveCopy";
import { SAMPLES_PER_RECORDING, useSignRecognizer } from "../hooks/useSignRecognizer";
import { cleanTranscript } from "../lib/gemma";
import BigText from "./BigText";
import SpeakButton from "./SpeakButton";
import TeachSigns from "./TeachSigns";
import { Bar, Hand, Loader } from "./ui/Hand";
import { Icon } from "./ui/Icon";

const SignAvatar = lazy(() => import("./SignAvatar"));

/** Whether the signer copies you. Until someone chooses: yes, except on phones, where it is a large download. */
const COPY_KEY = "signbridge.copy";
function copyChoice(): boolean {
  try {
    const saved = localStorage.getItem(COPY_KEY);
    if (saved) return saved === "on";
  } catch {
    /* storage can be blocked */
  }
  return largeScreen.matches;
}

/** Where you, the signer and the text stand side by side. The same width as in index.css. */
const largeScreen = window.matchMedia("(min-width: 1000px)");
const useLargeScreen = () =>
  useSyncExternalStore(
    (changed) => {
      largeScreen.addEventListener("change", changed);
      return () => largeScreen.removeEventListener("change", changed);
    },
    () => largeScreen.matches,
  );

/** Hand shapes that are held still, which is what the camera reads best. */
const FIRST_SIGNS = ["A", "B", "C", "L", "Y", "I love you"];

/** `onScreen`: false while the other direction shows. Nothing needs tracking then. */
export default function SignToText({ onScreen }: { onScreen: boolean }) {
  const [teaching, setTeaching] = useState(false);
  /** The name already filled in when teaching opens. */
  const [toTeach, setToTeach] = useState("");
  const teach = (label = "") => {
    setToTeach(label);
    setTeaching(true);
  };
  const recognizer = useSignRecognizer({ typing: !teaching });
  const { videoRef, landmarksRef, holdRef, status, progress, transcript, currentPrediction } = recognizer;
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const ringRef = useRef<HTMLDivElement | null>(null);
  const [large, setLarge] = useState(false);

  // ---- Spelling fixes ----
  const [fixed, setFixed] = useState("");
  const [fixing, setFixing] = useState(false);
  // Drops a reply that belongs to an older text.
  const requestId = useRef(0);
  useEffect(() => {
    requestId.current++;
    setFixing(false);
    setFixed("");
  }, [transcript]);

  const fix = async () => {
    const id = ++requestId.current;
    setFixing(true);
    const next = await cleanTranscript(transcript);
    if (id !== requestId.current) return;
    setFixed(next);
    setFixing(false);
  };

  // ---- Skeleton overlay and hold ring ----
  // The recognizer writes to refs ~30x/s. Drawing from our own animation loop reads them
  // directly, so neither ever causes React re-renders.
  const running = status === "ready";

  // ---- The signer copies you ----
  const [copy, setCopy] = useState(copyChoice);
  const [copyFailed, setCopyFailed] = useState(false);
  const chooseCopy = (on: boolean) => {
    setCopy(on);
    setCopyFailed(false);
    try {
      localStorage.setItem(COPY_KEY, on ? "on" : "off");
    } catch {
      /* storage can be blocked; the choice then lasts until the page closes */
    }
  };
  const copying = copy && running && !copyFailed;
  const mirror = useLiveCopy({
    videoRef,
    active: copying && onScreen,
    onFail: () => setCopyFailed(true),
  });
  // On a large screen she has her own column and waits in it, so nothing jumps when the camera
  // starts. Not before this side is opened: she is a large download.
  const wide = useLargeScreen();
  const [opened, setOpened] = useState(onScreen);
  if (onScreen && !opened) setOpened(true);
  const showSigner = wide ? copy && opened : copying;
  useEffect(() => {
    if (!running) return;
    let rafId = 0;
    const draw = () => {
      rafId = requestAnimationFrame(draw);
      ringRef.current?.style.setProperty("--hold", String(holdRef.current));
      const canvas = canvasRef.current;
      const video = videoRef.current;
      if (!canvas || !video || video.videoWidth === 0) return;

      // Match the canvas bitmap to the video's real pixels so lines line up exactly.
      if (canvas.width !== video.videoWidth) canvas.width = video.videoWidth;
      if (canvas.height !== video.videoHeight) canvas.height = video.videoHeight;

      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.lineCap = "round";

      // One skeleton per visible hand. Landmarks are normalized 0..1, so multiply by the
      // canvas size. No mirroring math here: CSS flips video AND canvas together (see .camera).
      for (const lm of landmarksRef.current) {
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
    };
    draw();
    return () => {
      cancelAnimationFrame(rafId);
      canvasRef.current?.getContext("2d")?.clearRect(0, 0, 1e4, 1e4);
    };
  }, [running, videoRef, landmarksRef, holdRef]);

  const signs = Object.keys(recognizer.samplesPerLabel).sort((a, b) => a.localeCompare(b));
  const taught = signs.length;
  const sentence = fixed || transcript;
  const empty = !sentence.trim();
  const cameraOn = status === "loading" || running;
  const { recordingPhase, captured } = recognizer;

  return (
    <section className={`pane pane-sign${showSigner ? " has-signer" : ""}`} aria-labelledby="sign-title">
      <div className="pane-head">
        <h2 id="sign-title" className="sr-only">Sign to text</h2>
        {(running || wide) && (
          <button type="button" className="btn is-quiet" onClick={() => chooseCopy(!showSigner)}>
            {showSigner ? "Hide signer" : "Show signer copying me"}
          </button>
        )}
        {cameraOn && (
          <button type="button" className="btn is-quiet" onClick={recognizer.stop}>
            Camera off
          </button>
        )}
        {(taught > 0 || teaching) && (
          <button
            type="button"
            className="btn is-quiet"
            disabled={recordingPhase !== "idle"}
            onClick={() => (teaching ? setTeaching(false) : teach())}
          >
            {teaching ? "Done" : "Teach"}
          </button>
        )}
      </div>

      <div className="mirror">
      <div className="stage camera">
        {/* muted + playsInline are required for autoplay on mobile browsers */}
        <video ref={videoRef} muted playsInline aria-label="Your camera">
          {/* The live preview has no audio, so there is nothing to caption. The empty track
              only satisfies accessibility checkers that require one on every <video>. */}
          <track kind="captions" />
        </video>
        <canvas ref={canvasRef} aria-hidden="true" />

        {status === "off" && (
          <div className="stage-message">
            <p className="stage-title">Your camera is off</p>
            <button type="button" className="btn is-main" onClick={recognizer.start}>
              Turn on camera
            </button>
            <p>The video stays on this device.</p>
          </div>
        )}
        {status === "starting" && (
          <div className="stage-message">
            <Loader label="Starting the camera" detail="Allow the camera if your browser asks." />
          </div>
        )}
        {status === "loading" && (
          <div className="stage-message is-over-video">
            {progress < 1 ? (
              <Loader label="Downloading hand tracking" value={progress} />
            ) : (
              <Loader label="Starting hand tracking" />
            )}
          </div>
        )}
        {(status === "no-camera" || status === "failed") && (
          <div className="stage-message" role="alert">
            <p className="stage-title">
              {status === "failed" ? "Hand tracking could not run" : "SignBridge cannot see you"}
            </p>
            <p>
              {status === "failed"
                ? "Check your internet connection and try again. If it keeps failing, use another browser or device."
                : "Allow the camera for this site in your browser settings, then try again."}
            </p>
            <button type="button" className="btn is-main" onClick={recognizer.start}>
              Try again
            </button>
          </div>
        )}

        {running && recordingPhase !== "idle" && (
          <div className="stage-count" role="status">
            {recordingPhase === "get-ready" ? (
              <p>Get your hand ready…</p>
            ) : (
              <>
                <p>
                  Hold it <span className="number">{captured} of {SAMPLES_PER_RECORDING}</span>
                </p>
                <Bar label="Recording" value={captured / SAMPLES_PER_RECORDING} />
              </>
            )}
          </div>
        )}
        {running && recordingPhase === "idle" && taught > 0 && (
          <div className="readout">
            <div className={`readout-ring${currentPrediction ? "" : " is-idle"}`} ref={ringRef}>
              <span>{currentPrediction ? currentPrediction.label : <Hand value={0} size={30} />}</span>
            </div>
            <p>
              {currentPrediction ? (
                <span className="number">{Math.round(currentPrediction.confidence * 100)}% sure</span>
              ) : (
                "Show a sign"
              )}
            </p>
          </div>
        )}
      </div>

      {showSigner && (
        <section className="signer-tile" aria-label={copying ? "The signer, copying you" : "The signer"}>
          <Suspense fallback={<div className="avatar"><Loader label="Downloading the signer" value={0} /></div>}>
            <SignAvatar item={copying && mirror.seen ? mirror.item : null} step={0} rate={1} mirror lively={wide} />
          </Suspense>
          {!copying ? null : !mirror.seen ? (
            <p className="signer-note number" role="status">
              {mirror.progress < 1
                ? `Downloading movement tracking ${Math.round(mirror.progress * 100)}%`
                : "Starting movement tracking…"}
            </p>
          ) : (
            !mirror.seen.body && (
              <p className="signer-note" role="status">Move back until your shoulders show</p>
            )
          )}
        </section>
      )}
      {copyFailed && (
        <p className="signer-note is-top" role="status">
          The signer cannot copy you on this device. Reading signs still works.
        </p>
      )}
      </div>

      {teaching ? (
        <TeachSigns key={toTeach} recognizer={recognizer} firstLabel={toTeach} />
      ) : (
        <div className="controls">
          {taught === 0 && empty ? (
            <div className="prompt">
              <p className="sentence">No signs taught yet</p>
              <p>SignBridge reads only the signs you have shown it. Teaching one takes about 3 seconds.</p>
              <button type="button" className="btn" onClick={() => teach()}>
                Teach a sign
              </button>
              <div className="sign-list">
                <h3>Easy ones to start with</h3>
                <ul className="taught">
                  {FIRST_SIGNS.map((name) => (
                    <li key={name}>
                      <button type="button" onClick={() => teach(name)}>
                        <strong>{name}</strong>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          ) : (
            <>
              <div className="sentence-box" aria-busy={fixing}>
                {fixing && <Bar label="Fixing the spelling" />}
                <p className={`sentence${empty ? " is-empty" : ""}`} aria-live="polite">
                  {empty ? "Hold a sign still and it appears here" : sentence}
                </p>
              </div>
              <div className="row is-tight">
                <button type="button" className="btn is-quiet" onClick={recognizer.addSpace} disabled={empty}>
                  Space
                </button>
                <button
                  type="button"
                  className="btn is-quiet"
                  onClick={recognizer.backspace}
                  disabled={!transcript}
                >
                  Delete
                </button>
                <button
                  type="button"
                  className="btn is-quiet"
                  onClick={recognizer.clearTranscript}
                  disabled={!transcript}
                >
                  Clear
                </button>
                <button
                  type="button"
                  className="btn is-quiet is-icon push"
                  onClick={() => setLarge(true)}
                  disabled={empty}
                  aria-label="Show the text full screen"
                >
                  <Icon name="expand" />
                </button>
              </div>
              <div className="row is-actions">
                <SpeakButton text={sentence} />
                <button
                  type="button"
                  className="btn is-outline"
                  onClick={fixed ? () => setFixed("") : fix}
                  disabled={empty || fixing}
                >
                  {fixing ? "Fixing…" : fixed ? "Show original" : "Fix spelling"}
                </button>
              </div>
              {taught > 0 && (
                <div className="sign-list">
                  <h3>Signs it knows</h3>
                  <ul className="taught">
                    {signs.map((name) => (
                      <li key={name}>
                        {/* Lights up while the camera sees it. Pressing it teaches it again. */}
                        <button
                          type="button"
                          className={currentPrediction?.label === name ? "is-seen" : undefined}
                          aria-label={`Teach ${name} again`}
                          onClick={() => teach(name)}
                        >
                          <strong>{name}</strong>
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          )}
        </div>
      )}
      {large && <BigText text={sentence.trim()} onClose={() => setLarge(false)} />}
    </section>
  );
}
