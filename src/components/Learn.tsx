import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useHandCamera } from "../hooks/useHandCamera";
import type { SignClip } from "../lib/avatar/signClip";
import { drawHands, drawTrail } from "../lib/drawHands";
import { checkHand, readShape } from "../lib/handCheck";
import { ASL_READINGS } from "../lib/handReadings";
import {
  lessonKey,
  loadCourses,
  readLearned,
  saveLearned,
  shuffled,
  type Course,
  type CourseId,
  type Lesson,
} from "../lib/lessons";
import { isDrawn, MoveFollower } from "../lib/moveCheck";
import { spanOf } from "../lib/avatar/sentence";
import { compareSteps, stepsFromCamera, stepsFromClip, WordRecorder, type WordResult } from "../lib/wordCheck";
import { ShoulderReader, type Shoulders } from "../lib/shoulderReader";
import { coachNote, hush, praise, primeSpeech, saveTutorOn, say, tutorOn, wordFeedback } from "../lib/tutor";
import { coachLine } from "../lib/gemma";
import { onHardLettersChange, readHardLetters, toggleHardLetter } from "../lib/hardLetters";
import { onSignsChange } from "../lib/avatar/signLibrary";
import type { Landmark } from "../types";
import ResetDemo from "./ResetDemo";
import { Icon } from "./ui/Icon";
import SignAvatar, { type SignItem } from "./SignAvatar";
import { CameraMessage } from "./ui/CameraMessage";
import { Bar, Loader } from "./ui/Hand";

/** Seconds a sign must be held right before it counts. Long enough that passing through is not. */
const HOLD_S = 0.8;
/** A hint stays at least this long, or it flickers with every picture. */
const HINT_MS = 700;
/** Time to enjoy it before the next sign comes. */
const NEXT_MS = 1800;
const TEST_LENGTH = 10;
/** After a word is scored, the result stays this long before the camera watches for the next try. */
const WORD_PAUSE_S = 2.5;
/** How often the shoulders are looked for while a word is checked, in milliseconds. */
const SHOULDERS_EVERY_MS = 200;
/** The tutor says a new letter tip at most this often, in milliseconds, so it does not chatter. */
const LETTER_TIP_EVERY_MS = 4000;

const COURSE_KEY = "signbridge.course";
function savedCourse(): string | null {
  try {
    return localStorage.getItem(COURSE_KEY);
  } catch {
    return null; // storage can be blocked
  }
}

/** A test: signs asked one by one, without showing them first. */
type Test = { questions: Lesson[]; at: number; /** Signed without help. */ right: string[] };

export default function Learn() {
  const [courses, setCourses] = useState<Course[] | null>(null);
  const [courseId, setCourseId] = useState<CourseId>("asl-letters");
  const [name, setName] = useState("");
  const [learned, setLearned] = useState(readLearned);
  /** ASL letters flagged as hard, shared with Sign to text. */
  const [hard, setHard] = useState(readHardLetters);
  useEffect(() => onHardLettersChange(() => setHard(readHardLetters())), []);
  const [test, setTest] = useState<Test | null>(null);
  /** In a test: the answer was asked for. */
  const [revealed, setRevealed] = useState(false);
  /** The camera saw the sign being held right. */
  const [passed, setPassed] = useState(false);
  const [hint, setHint] = useState("");
  // ---- The tutor says the tip out loud ----
  const [tutor, setTutor] = useState(tutorOn);
  /** The tutor's last tip, shown in its box whether or not it is spoken. */
  const [tutorSaid, setTutorSaid] = useState("");
  const spoken = useRef({ text: "", at: 0 });
  const speakTip = (text: string) => {
    setTutorSaid(text);
    if (tutor) say(text);
  };
  /** Tries at the current sign, for the AI tutor. */
  const tries = useRef(0);
  /** Only the newest AI line counts; an older one that comes late is dropped. */
  const coachTurn = useRef(0);
  /**
   * After a try: the AI tutor (Gemma) says it in fresh words. Its own line shows at once, and is
   * spoken if the AI line does not come in time.
   */
  const coach = (own: string, note: string) => {
    const turn = ++coachTurn.current;
    setTutorSaid(own);
    if (import.meta.env.MODE === "test") return;
    void coachLine(note).then((line) => {
      if (turn !== coachTurn.current) return;
      const said = line ?? own;
      setTutorSaid(said);
      if (tutor) say(said);
    });
  };
  /** Letters: say a tip once it has stayed a moment, and not more often than every few seconds. */
  const sayLetterTip = (text: string) => {
    if (!text || text === spoken.current.text) return;
    const now = performance.now();
    if (now - spoken.current.at < LETTER_TIP_EVERY_MS) return;
    spoken.current = { text, at: now };
    speakTip(text);
  };
  /** The last score for a whole word. */
  const [wordScore, setWordScore] = useState<WordResult | null>(null);
  const [slow, setSlow] = useState(false);

  useEffect(() => {
    let left = false;
    let first = true;
    let loadNumber = 0;
    const load = () => {
      const mine = ++loadNumber;
      void loadCourses().then((all) => {
        if (left || mine !== loadNumber) return;
        setCourses(all);
        if (!first) return; // a word recorded later joins its list; the chosen course stays
        first = false;
        const has = (id: string | null) => all.find((c) => c.id === id && c.lessons.length > 0);
        // USL first, as soon as there is something in it.
        setCourseId((has(savedCourse()) ?? has("usl") ?? all.find((c) => c.id === "asl-letters")!).id);
      });
    };
    load();
    const stop = onSignsChange(load);
    return () => {
      left = true;
      stop();
    };
  }, []);

  const course = courses?.find((c) => c.id === courseId) ?? null;
  const lessons = useMemo(() => course?.lessons ?? [], [course]);
  const isLearned = (lesson: Lesson) => learned.has(lessonKey(courseId, lesson));
  const finished = test !== null && test.at >= test.questions.length;
  const lesson: Lesson | null = test
    ? (test.questions[test.at] ?? null)
    : (lessons.find((l) => l.name === name) ?? lessons.find((l) => !isLearned(l)) ?? lessons[0] ?? null);
  /** A hand shape that stays still, or a letter drawn in the air. */
  const still = lesson?.kind === "letter" && lesson.checked;
  const drawn = lesson?.kind === "letter" && isDrawn(lesson.name);
  const showing = lesson !== null && (!test || revealed);

  /** Everything that belongs to one sign starts again with the next. */
  const reset = () => {
    setPassed(false);
    setRevealed(false);
    setHint("");
    // A tip about the last sign means nothing for the next one.
    hush();
    coachTurn.current++;
    tries.current = 0;
    setTutorSaid("");
    spoken.current = { text: "", at: 0 };
    setWordScore(null);
    held.current = 0;
    follower.current = null;
    recorder.current = null;
    pauseUntil.current = 0;
  };
  const go = (to: Lesson) => {
    setTest(null);
    setName(to.name);
    reset();
  };
  const chooseCourse = (id: CourseId) => {
    setCourseId(id);
    setTest(null);
    setName("");
    reset();
    try {
      localStorage.setItem(COURSE_KEY, id);
    } catch {
      /* storage can be blocked; the choice then lasts until the page closes */
    }
  };
  const markLearned = (which: Lesson) => {
    const next = new Set(learned).add(lessonKey(courseId, which));
    setLearned(next);
    saveLearned(next);
    // Stay on this sign: without a chosen one, the screen shows the first that is not learned.
    if (!test) setName(which.name);
  };

  const at = lesson ? lessons.findIndex((l) => l.name === lesson.name) : -1;
  const following = lessons.length > 1 ? lessons[(at + 1) % lessons.length] : null;
  const before = lessons.length > 1 ? lessons[(at - 1 + lessons.length) % lessons.length] : null;

  const startTest = () => {
    setTest({ questions: shuffled(lessons).slice(0, TEST_LENGTH), at: 0, right: [] });
    reset();
  };
  const hardLessons = courseId === "asl-letters" ? lessons.filter((l) => hard.has(l.name)) : [];
  /** Practise only the letters flagged as hard, from memory. */
  const startHardTest = () => {
    setTest({ questions: shuffled(hardLessons), at: 0, right: [] });
    reset();
  };
  const answer = (right: boolean) => {
    if (!test || !lesson) return;
    setTest({ ...test, at: test.at + 1, right: right ? [...test.right, lesson.name] : test.right });
    reset();
  };

  // ---- The signer shows it ----
  const [clip, setClip] = useState<{ name: string; clip: SignClip | null } | null>(null);
  const load = lesson?.kind === "word" ? lesson.load : null;
  const lessonName = lesson?.name ?? "";
  useEffect(() => {
    if (!load) return;
    let left = false;
    load()
      .then((loaded) => !left && setClip({ name: lessonName, clip: loaded }))
      .catch(() => !left && setClip({ name: lessonName, clip: null }));
    return () => {
      left = true;
    };
  }, [load, lessonName]);
  const rate = slow ? 0.5 : 1;
  const wordClip = clip?.name === lessonName ? clip.clip : null;
  /** The recording as steps to compare with, and how long a try may take. */
  const reference = useMemo(() => {
    if (!wordClip) return null;
    const steps = stepsFromClip(wordClip);
    if (steps.length < 2) return null;
    const { from, to } = spanOf("letter", wordClip, "letter");
    return { steps, longest: Math.min(Math.max(4, (to - from) * 2.5 + 1.5), 10), seconds: to - from };
  }, [wordClip]);
  /** Whole words are checked too, once their recording has loaded. */
  const wordChecked = lesson?.kind === "word" && reference !== null;
  const checked = still || drawn || wordChecked;
  const item = useMemo((): SignItem | null => {
    if (!showing || !lesson) return null;
    if (lesson.kind === "letter") {
      return { kind: "letter", char: lesson.name, seconds: (lesson.checked ? 1.2 : 2) / rate };
    }
    return wordClip && { kind: "sign", label: lesson.name, clip: wordClip };
  }, [showing, lesson, wordClip, rate]);

  // Movements are shown again and again; a still hand shape simply stays.
  const [step, setStep] = useState(0);
  const nextShow = useRef<ReturnType<typeof setTimeout>>(undefined);
  const showAgain = () => {
    if (still) return;
    // Only once she has finished: a slow device would cut the end of the movement off.
    clearTimeout(nextShow.current);
    nextShow.current = setTimeout(() => setStep((n) => n + 1), 1500);
  };
  useEffect(() => () => clearTimeout(nextShow.current), [item]);

  // ---- The camera checks it ----
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const ringRef = useRef<HTMLDivElement | null>(null);
  const held = useRef(0);
  const hintAt = useRef(0);
  const follower = useRef<MoveFollower | null>(null);
  const recorder = useRef<WordRecorder | null>(null);
  const pauseUntil = useRef(0);

  // ---- Where on the body: the shoulders ----
  // Only for words, and only every few pictures: shoulders hardly move, and phones are busy enough.
  const shoulderReader = useRef<ShoulderReader | null>(null);
  const shouldersReady = useRef(false);
  const shoulders = useRef<{ at: number; seen: Shoulders | null }>({ at: -Infinity, seen: null });
  const readShoulders = (video: HTMLVideoElement, aspect: number): Shoulders | null => {
    const reader = shoulderReader.current;
    if (!reader) return null;
    const now = performance.now();
    if (now - shoulders.current.at >= SHOULDERS_EVERY_MS) {
      try {
        shoulders.current = { at: now, seen: reader.read(video, now, aspect) };
      } catch (err) {
        console.warn("SignBridge: shoulder tracking stopped.", err);
        shoulderReader.current = null;
        return null;
      }
    }
    // A reading that is too old no longer says where the learner is.
    return now - shoulders.current.at < SHOULDERS_EVERY_MS * 3 ? shoulders.current.seen : null;
  };

  const onHands = (hands: Landmark[][], video: HTMLVideoElement, seconds: number) => {
    if (canvasRef.current) drawHands(canvasRef.current, video, hands);
    if (!checked || passed || !lesson || finished) return;
    // The raised hand signs; the other one may be resting in the picture.
    const hand = [...hands].sort((a, b) => a[0].y - b[0].y)[0];
    const aspect = video.videoWidth / video.videoHeight;
    const pass = () => {
      ringRef.current?.style.setProperty("--hold", "1");
      // Words say their own praise with the score; letters and drawn letters say it here.
      if (!wordChecked) coach(praise(), coachNote({ sign: lesson.name, kind: "letter", tries: tries.current + 1, inTest: !!test && !revealed }));
      setPassed(true);
      navigator.vibrate?.(40);
      if (!test || !revealed) markLearned(lesson);
    };
    if (wordChecked && reference) {
      const now = performance.now() / 1000;
      if (now < pauseUntil.current) return;
      recorder.current ??= new WordRecorder(reference.longest);
      const done = recorder.current.next(hands, aspect, now, readShoulders(video, aspect));
      const elapsed = recorder.current.elapsed(now);
      if (!done) {
        // The ring fills while you sign, about as long as the signer takes.
        if (elapsed >= 0) {
          ringRef.current?.style.setProperty("--hold", String(Math.min(elapsed / (reference.seconds + 0.5), 1)));
        } else if (!wordScore && now * 1000 - hintAt.current > HINT_MS) {
          hintAt.current = now * 1000;
          setHint("Sign it when you’re ready, then lower your hands.");
        }
        return;
      }
      recorder.current = null;
      pauseUntil.current = now + WORD_PAUSE_S;
      const result = compareSteps(reference.steps, stepsFromCamera(done));
      if (!result) {
        ringRef.current?.style.setProperty("--hold", "0");
        setHint("That was too short to check. Sign the whole word, then lower your hands.");
        return;
      }
      setWordScore(result);
      ringRef.current?.style.setProperty("--hold", String(result.score / 100));
      const inTest = !!test && !revealed;
      const feedback = wordFeedback(result, inTest);
      tries.current++;
      coach(feedback.spoken, coachNote({ sign: lesson.name, kind: "word", tries: tries.current, result, inTest }));
      if (result.ok) return pass();
      // Without the shoulders in view, where on the body is not checked: say how to fix that.
      const tip = result.placeChecked || !shouldersReady.current ? "" : " Step back so your shoulders show, and it checks where you sign too.";
      setHint(`${feedback.shown}${tip}`);
      return;
    }
    if (drawn) {
      follower.current ??= new MoveFollower(lesson.name);
      const now = performance.now();
      const move = follower.current.next(hand, aspect, now / 1000);
      if (canvasRef.current) drawTrail(canvasRef.current, follower.current.trail(aspect));
      if (move.ok) return pass();
      if (now - hintAt.current < HINT_MS) return;
      hintAt.current = now;
      // In a test, the hint would give the answer away.
      setHint(test && !revealed && hand ? "Draw it in the air." : `${move.hint}.`);
      return;
    }
    const check = hand && checkHand(readShape(hand, aspect), lesson.name, ASL_READINGS);
    // One misread picture costs a little, not everything.
    held.current = Math.max(0, held.current + (check?.ok ? seconds : -seconds * 1.5));
    ringRef.current?.style.setProperty("--hold", String(Math.min(held.current / HOLD_S, 1)));
    if (held.current >= HOLD_S) return pass();
    const now = performance.now();
    if (now - hintAt.current < HINT_MS) return;
    hintAt.current = now;
    const like = check?.looksLike ? `That looks like ${check.looksLike}. ` : "";
    // Only real tips are said, and none in a test, where they would give the answer away.
    if (check && !check.ok && check.hint && !(test && !revealed)) sayLetterTip(`${check.hint}.`);
    setHint(
      !check
        ? "Hold your hand up where the camera sees it."
        : check.ok
          ? "Hold it…"
          : // In a test, saying which finger is wrong would give the answer away.
            test && !revealed
            ? like || "Not it yet."
            : `${like}${check.hint ? `${check.hint}.` : "Nearly. Match her hand a little closer."}`,
    );
  };
  const { videoRef, status, progress, start, stop } = useHandCamera(onHands);
  const running = status === "ready";

  // The body model loads in the background once a word can be checked. If it fails, words are
  // still checked by shape and movement, as before.
  useEffect(() => {
    if (!running || !wordChecked || shoulderReader.current) return;
    const abort = new AbortController();
    ShoulderReader.create(abort.signal)
      .then((reader) => {
        if (abort.signal.aborted) return reader.close();
        shoulderReader.current = reader;
        shouldersReady.current = true;
      })
      .catch((err) => {
        if (!abort.signal.aborted) console.warn("SignBridge: shoulder tracking could not start.", err);
      });
    return () => abort.abort();
  }, [running, wordChecked]);
  // Let the body model go with the camera.
  useEffect(() => {
    if (running) return;
    shoulderReader.current?.close();
    shoulderReader.current = null;
    shouldersReady.current = false;
    shoulders.current = { at: -Infinity, seen: null };
  }, [running]);
  useEffect(
    () => () => {
      shoulderReader.current?.close();
      hush();
    },
    [],
  );
  useEffect(() => {
    if (running) return;
    canvasRef.current?.getContext("2d")?.clearRect(0, 0, 1e4, 1e4);
    setHint("");
  }, [running]);

  // With both hands busy, nobody can press a button, so it goes on by itself.
  const goOn = useRef(() => {});
  goOn.current = () => {
    if (test) answer(!revealed);
    else {
      const open = [...lessons.slice(at + 1), ...lessons.slice(0, at)].find((l) => !isLearned(l));
      if (open) go(open);
    }
  };
  useEffect(() => {
    if (!passed) return;
    const timer = setTimeout(() => goOn.current(), NEXT_MS);
    return () => clearTimeout(timer);
  }, [passed]);

  const startOver = useCallback(() => {
    setTest(null);
    reset();
  }, []);

  if (!courses || !course) {
    return (
      <main className="learn-loading">
        <Loader label="Opening the lessons" />
      </main>
    );
  }

  const count = lessons.filter(isLearned).length;
  const unit = course.id === "asl-letters" ? "letters" : "words";
  const missed = finished ? test.questions.filter((q) => !test.right.includes(q.name)) : [];

  return (
    // The first tap anywhere here lets the phone speak the tutor's tips later.
    <main className="pane pane-learn pane-tall has-signer" onPointerDown={primeSpeech}>
      <h1 className="sr-only">Learn to sign</h1>
      <div className="mirror">
        <div className="stage camera">
          {/* muted + playsInline are required for autoplay on mobile browsers */}
          <video ref={videoRef} muted playsInline aria-label="Your camera">
            <track kind="captions" />
          </video>
          <canvas ref={canvasRef} aria-hidden="true" />
          <CameraMessage status={status} progress={progress} onStart={start} />
          {running && checked && !finished && (
            <div className="readout">
              <div className="readout-ring" ref={ringRef}>
                <span>{passed ? "✓" : lesson.kind === "word" ? (wordScore ? `${wordScore.score}%` : "") : lesson.name}</span>
              </div>
            </div>
          )}
        </div>
        {/* Shown as a mirror, like the camera beside it, so both pictures can match. */}
        <section className="signer-tile" aria-label="The signer">
          <SignAvatar item={item} step={step} rate={rate} mirror lively near touchable onDone={showAgain} />
        </section>
      </div>

      <div className="pane-head">
        <div className="courses" role="group" aria-label="What to learn">
          {courses.map((c) => (
            <button key={c.id} type="button" aria-pressed={c.id === courseId} onClick={() => chooseCourse(c.id)}>
              {c.title}
            </button>
          ))}
        </div>
        {status !== "off" && (
          <button type="button" className="btn is-quiet push" onClick={stop}>
            Camera off
          </button>
        )}
      </div>

      <div className="controls">
        {!lesson && !finished ? (
          <div className="prompt">
            <p className="sentence">No {course.title} yet</p>
            <p>Every sign you record becomes a lesson here at once.</p>
            <a className="btn" href="#record">Record a sign</a>
            <button type="button" className="btn is-quiet" onClick={() => chooseCourse("asl-letters")}>
              Practise ASL letters
            </button>
          </div>
        ) : finished ? (
          <div className="prompt" role="status">
            <p className="sentence">
              {test.right.length} of {test.questions.length} from memory
            </p>
            {missed.length > 0 ? (
              <>
                <p>Practise these again:</p>
                <ul className="taught">
                  {missed.map((l) => (
                    <li key={l.name}>
                      <button type="button" onClick={() => go(l)}><strong>{l.name}</strong></button>
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <p>You knew every one.</p>
            )}
            <div className="row">
              <button type="button" className="btn is-main" onClick={startTest}>Test me again</button>
              <button type="button" className="btn is-outline" onClick={startOver}>Back to practice</button>
            </div>
          </div>
        ) : lesson && (
          <>
            {test && (
              <>
                <p className="number">Sign {test.at + 1} of {test.questions.length}, from memory</p>
                <Bar label="Test" value={test.at / test.questions.length} />
              </>
            )}
            <div className="lesson">
              <p className={`lesson-name${lesson.kind === "word" ? " is-word" : ""}`}>{lesson.name}</p>
              <p className="lesson-tip">
                {!showing
                  ? "Sign it without looking."
                  : lesson.kind === "letter"
                    ? lesson.tip
                    : wordChecked
                      ? "Watch her, then sign it. Lower your hands when you finish, and the camera scores it."
                      : "Watch her, then sign along until your pictures match."}
              </p>
            </div>
            <p className={`lesson-status${passed ? " is-right" : ""}`} role="status">
              {passed
                ? wordScore
                  ? `That’s it! ${wordScore.score}% match.`
                  : "That’s it!"
                : !checked
                  ? test && !revealed
                    ? "Then press Show me and compare."
                    : "The camera cannot check this word, so compare for yourself."
                  : running
                    ? hint
                    : status === "starting" || status === "loading"
                      ? "Watch her while your camera gets ready."
                      : "Turn on your camera and it tells you when you have it."}
            </p>

            {checked && (
              <section className="tutor" aria-label="Tutor">
                <div className="tutor-head">
                  <Icon name="speaker" />
                  <h2>Tutor</h2>
                  <button
                    type="button"
                    className="btn is-quiet"
                    aria-pressed={tutor}
                    onClick={() => {
                      const on = !tutor;
                      setTutor(on);
                      saveTutorOn(on);
                      if (on) say("Spoken tips are on.");
                      else hush();
                    }}
                  >
                    {tutor ? "Voice on" : "Voice off"}
                  </button>
                </div>
                <p>
                  {tutorSaid ||
                    (running
                      ? "Sign it, and I’ll tell you one thing to fix after each try."
                      : "Turn on your camera, and I’ll tell you one thing to fix after each try.")}
                </p>
              </section>
            )}

            {test ? (
              <div className="row is-actions">
                {revealed && !checked ? (
                  <>
                    <button type="button" className="btn is-main" onClick={() => answer(true)}>I had it right</button>
                    <button type="button" className="btn is-outline" onClick={() => answer(false)}>Not yet</button>
                  </>
                ) : (
                  <>
                    {!revealed && (
                      <button type="button" className="btn is-main" onClick={() => setRevealed(true)} disabled={passed}>
                        Show me
                      </button>
                    )}
                    <button type="button" className="btn is-outline" onClick={() => answer(false)} disabled={passed}>
                      {revealed ? "Next" : "Skip"}
                    </button>
                  </>
                )}
              </div>
            ) : (
              <div className="row is-actions">
                {(!checked || (wordChecked && !running)) && !isLearned(lesson) && (
                  <button
                    type="button"
                    className="btn is-main"
                    onClick={() => {
                      markLearned(lesson);
                      if (following) go(following);
                    }}
                  >
                    I can sign this
                  </button>
                )}
                {before && (
                  <button type="button" className="btn is-outline" onClick={() => go(before)}>Back</button>
                )}
                {following && (
                  <button type="button" className="btn is-outline" onClick={() => go(following)}>Next</button>
                )}
              </div>
            )}
            <div className="row is-tight">
              {test ? (
                <button type="button" className="btn is-quiet" onClick={startOver}>Stop the test</button>
              ) : (
                lessons.length > 1 && (
                  <button type="button" className="btn is-quiet" onClick={startTest}>Test me</button>
                )
              )}
              {!test && lesson.kind === "letter" && (
                <button
                  type="button"
                  className="btn is-quiet"
                  aria-pressed={hard.has(lesson.name)}
                  onClick={() => setHard(toggleHardLetter(hard, lesson.name))}
                >
                  {hard.has(lesson.name) ? "Unflag this letter" : "Flag as hard"}
                </button>
              )}
              {!test && hardLessons.length > 0 && (
                <button type="button" className="btn is-quiet" onClick={startHardTest}>
                  Practise hard letters ({hardLessons.length})
                </button>
              )}
              {!still && showing && (
                <button type="button" className="btn is-quiet" aria-pressed={slow} onClick={() => setSlow(!slow)}>
                  {slow ? "Normal speed" : "Slower"}
                </button>
              )}
            </div>

            {!test && (
              <div className="lesson-list">
                <p className="number">{count} of {lessons.length} {unit} learned</p>
                <Bar label="Learned" value={count / lessons.length} />
                <ul className="taught">
                  {lessons.map((l) => (
                    <li key={l.name}>
                      <button
                        type="button"
                        className={
                          [isLearned(l) ? "is-learned" : "", l.kind === "letter" && hard.has(l.name) ? "is-flagged" : ""]
                            .join(" ")
                            .trim() || undefined
                        }
                        aria-current={l.name === lesson.name ? "true" : undefined}
                        aria-label={`${l.name}${isLearned(l) ? ", learned" : ""}${l.kind === "letter" && hard.has(l.name) ? ", flagged as hard" : ""}`}
                        onClick={() => go(l)}
                      >
                        <strong>{l.name}</strong>
                        {l.kind === "letter" && hard.has(l.name) && <span aria-hidden="true">⚑</span>}
                      </button>
                    </li>
                  ))}
                </ul>
                <ResetDemo className="btn is-quiet only-phone" />
              </div>
            )}
          </>
        )}
      </div>
    </main>
  );
}
