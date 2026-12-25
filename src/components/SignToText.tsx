import { lazy, Suspense, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useLiveCopy } from "../hooks/useLiveCopy";
import { SAMPLES_PER_RECORDING, useSignRecognizer } from "../hooks/useSignRecognizer";
import { drawHands } from "../lib/drawHands";
import { fixSpelling, type GemmaFailure } from "../lib/gemma";
import BigText from "./BigText";
import SpeakButton from "./SpeakButton";
import TeachSigns from "./TeachSigns";
import { CameraMessage } from "./ui/CameraMessage";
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

const LETTERS = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"];

/** `onScreen`: false while the other direction shows. Nothing needs tracking then. */
/** What to say when spelling help gives no answer. The text is never changed then. */
const FIX_FAILED: Record<GemmaFailure, string> = {
  busy: "Spelling help is busy right now, so your text was not changed. Try again in a minute.",
  unavailable: "Spelling help could not be reached, so your text was not changed. Try again later.",
  "too-long": "This text is too long for spelling help. Clear some of it and try again.",
};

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
  const [fixFailed, setFixFailed] = useState<GemmaFailure | null>(null);
  // Drops a reply that belongs to an older text.
  const requestId = useRef(0);
  useEffect(() => {
    requestId.current++;
    setFixing(false);
    setFixed("");
    setFixFailed(null);
  }, [transcript]);

  const fix = async () => {
    const id = ++requestId.current;
    setFixing(true);
    setFixFailed(null);
    const result = await fixSpelling(transcript, recognizer.guessesFor(transcript));
    if (id !== requestId.current) return;
    // On failure the text stays exactly as typed, and a message says why.
    if ("failed" in result) setFixFailed(result.failed);
    else setFixed(result.text);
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
      if (canvasRef.current && videoRef.current) {
        drawHands(canvasRef.current, videoRef.current, landmarksRef.current);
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
  const { asl } = recognizer;
  const knows = taught > 0 || asl;
  const { hardLetters, flagLetter } = recognizer;
  /** While on, pressing a letter flags it as hard instead of teaching it. */
  const [flagging, setFlagging] = useState(false);
  const isLetter = (name: string) => /^[A-Z]$/.test(name);
  const sign = (name: string, own: boolean) => {
    const flagged = hardLetters.has(name);
    const canFlag = flagging && isLetter(name);
    return (
      <li key={name}>
        {/* Lights up while the camera sees it. Pressing it teaches it (again), or flags it. */}
        <button
          type="button"
          className={[currentPrediction?.label === name ? "is-seen" : "", flagged ? "is-flagged" : ""].join(" ").trim() || undefined}
          aria-pressed={canFlag ? flagged : undefined}
          aria-label={
            canFlag
              ? `${name}, ${flagged ? "flagged as hard" : "not flagged"}`
              : own
                ? `Teach ${name} again${flagged ? " (flagged as hard)" : ""}`
                : `Teach your own ${name}${flagged ? " (flagged as hard)" : ""}`
          }
          onClick={() => (canFlag ? flagLetter(name) : teach(name))}
        >
          <strong>{name}</strong>
          {flagged && <span aria-hidden="true">⚑</span>}
        </button>
      </li>
    );
  };
  const flaggedLetters = [...hardLetters].sort();
  const sentence = fixed || transcript;
  const empty = !sentence.trim();
  const cameraOn = status === "loading" || running;
  const { recordingPhase, captured } = recognizer;

  return (
    <section className={`pane pane-sign pane-tall${showSigner ? " has-signer" : ""}`} aria-labelledby="sign-title">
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
        {(knows || teaching) && (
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

        <CameraMessage status={status} progress={progress} onStart={recognizer.start} />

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
        {running && recordingPhase === "idle" && knows && (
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
            <SignAvatar item={copying && mirror.seen ? mirror.item : null} step={0} rate={1} mirror lively touchable />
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
          {!knows && empty ? (
            <div className="prompt">
              <p className="sentence">No signs taught yet</p>
              <p>SignBridge reads only the signs you have shown it. Teaching one takes about 3 seconds.</p>
              <button type="button" className="btn" onClick={() => teach()}>
                Teach a sign
              </button>
              <button type="button" className="btn is-quiet" onClick={() => recognizer.chooseAsl(true)}>
                Read ASL letters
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
                  {empty ? (asl ? "Sign an ASL letter and it appears here" : "Hold a sign still and it appears here") : sentence}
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
                  {fixing ? "Fixing…" : fixed ? "Show original" : fixFailed ? "Try again" : "Fix spelling"}
                </button>
              </div>
              {fixFailed && (
                <p className="hint fix-note" role="alert">
                  {FIX_FAILED[fixFailed]}
                </p>
              )}
              {taught > 0 && (
                <div className="sign-list">
                  <h3>Signs you taught</h3>
                  <ul className="taught">{signs.map((name) => sign(name, true))}</ul>
                </div>
              )}
              <div className="sign-list">
                <div className="sign-list-head">
                  <h3>Hard letters</h3>
                  <button type="button" className="btn is-quiet" aria-pressed={flagging} onClick={() => setFlagging(!flagging)}>
                    {flagging ? "Done flagging" : "Flag letters"}
                  </button>
                </div>
                {flagging ? (
                  <p className="number">Press the letters below that the camera gets wrong for you.</p>
                ) : flaggedLetters.length === 0 ? (
                  <p className="number">
                    Flag the letters the camera gets wrong for you. Your own samples are then used first for them.
                  </p>
                ) : (
                  <>
                    <p className="number">
                      Teach each one two or three times with your own hand. For these letters your samples come
                      before the built-in reader. Learn can practise just these.
                    </p>
                    <ul className="taught">
                      {flaggedLetters.map((letter) => {
                        const mine = recognizer.samplesPerLabel[letter] ?? 0;
                        return (
                          <li key={letter}>
                            <button
                              type="button"
                              className={mine > 0 ? "is-learned" : undefined}
                              aria-label={`Teach your own ${letter}, ${mine > 0 ? "taught" : "not taught yet"}`}
                              onClick={() => teach(letter)}
                            >
                              <strong>{letter}</strong>
                              <span>{mine > 0 ? "taught" : "teach"}</span>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  </>
                )}
              </div>
              <div className="sign-list">
                <div className="sign-list-head">
                  <h3>Recorded words</h3>
                  <button type="button" className="btn is-quiet" onClick={() => recognizer.chooseWords(!recognizer.words)}>
                    {recognizer.words ? "Turn off" : "Turn on"}
                  </button>
                </div>
                {recognizer.words && (
                  <p className="number">
                    {recognizer.knownWords === null
                      ? "Turn on the camera to read the words recorded in this browser."
                      : recognizer.knownWords === 0
                        ? "No words recorded yet. Every word you record is read here as a whole sign."
                        : `${recognizer.knownWords} recorded ${recognizer.knownWords === 1 ? "word is" : "words are"} read as whole signs. Sign one, then lower your hands.`}
                  </p>
                )}
              </div>
              <div className="sign-list">
                <div className="sign-list-head">
                  <h3>ASL letters</h3>
                  <button type="button" className="btn is-quiet" onClick={() => recognizer.chooseAsl(!asl)}>
                    {asl ? "Turn off" : "Turn on"}
                  </button>
                </div>
                {asl && (
                  <ul className="taught">{LETTERS.filter((l) => !signs.includes(l)).map((l) => sign(l, false))}</ul>
                )}
              </div>
            </>
          )}
        </div>
      )}
      {large && <BigText text={sentence.trim()} onClose={() => setLarge(false)} />}
    </section>
  );
}
