import React, { lazy, Suspense, useState, useEffect, useMemo, useRef } from 'react';
import { isSignable } from '../lib/aslAlphabet';
import { formatLocally, toSignOrder } from '../lib/gemma';
import type { SignClip } from '../lib/avatar/signClip';
import { spanOf, spanSeconds, type Span } from '../lib/avatar/sentence';
import {
  findSigns,
  LANGUAGE_NAMES,
  signKey,
  splitIntoSigns,
  type SignLanguage,
} from '../lib/avatar/signLibrary';
import type { SignItem } from './SignAvatar';
import { Bar, Hand, Loader } from './ui/Hand';
import { Icon } from './ui/Icon';
import { Sheet } from './ui/Sheet';

// Loaded only when there is something to sign: the 3D library and avatar are large, and
// people who only use sign-to-text should not download them.
const SignAvatar = lazy(() => import('./SignAvatar'));

/** J and Z are drawn in the air, so they need longer; the gap between words needs less. */
const letterDuration = (char: string, base: number, raising: boolean): number => {
  if (raising) return letterDuration(char, base, false) + 400; // time to raise the arm
  if (char === 'J' || char === 'Z') return base * 1.8;
  if (!isSignable(char)) return base * 0.6;
  return base;
};

/** Milliseconds per letter at which recorded signs play at their natural speed. */
const NORMAL_SPEED = 700;
const SPEEDS = [0.5, 0.75, 1, 1.5, 2];
/** Gemma's sign order replaces the sentence at once only if the signer is still this early in it. */
const SWAP_BEFORE_STEP = 2;

/** Things people say first, and a way to see the signer without typing. */
const PHRASES = ['Hello', 'Thank you', 'What is your name?', 'I need help'];

/** A word of the sentence: signed if a recording exists, spelled if not. */
type Word = { text: string; clip: SignClip | null };
type Step = { kind: 'letter'; char: string } | { kind: 'sign'; label: string; clip: SignClip; span: Span };

interface SpeechRecognitionAlternative {
  transcript: string;
}

interface SpeechRecognitionResult {
  readonly isFinal: boolean;
  readonly 0: SpeechRecognitionAlternative;
}

interface SpeechRecognitionEvent extends Event {
  readonly resultIndex: number;
  readonly results: ArrayLike<SpeechRecognitionResult>;
}

interface SpeechRecognitionErrorEvent extends Event {
  readonly error: string;
}

interface SpeechRecognitionInstance {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: SpeechRecognitionEvent) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEvent) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
}

interface SpeechRecognitionConstructor {
  new (): SpeechRecognitionInstance;
}

declare global {
  interface Window {
    SpeechRecognition?: SpeechRecognitionConstructor;
    webkitSpeechRecognition?: SpeechRecognitionConstructor;
  }
}

/** `onScreen`: false while the other direction shows. */
const SpeechToSign: React.FC<{ onScreen: boolean }> = ({ onScreen }) => {
  const recognitionRef = useRef<SpeechRecognitionInstance | null>(null);
  const transcriptRef = useRef('');
  const processedTextRef = useRef('');
  const shouldProcessSpeechRef = useRef(false);
  const [isSupported, setIsSupported] = useState(false);

  const [isListening, setIsListening] = useState(false);
  const [transcript, setTranscript] = useState('');
  const [speechStatus, setSpeechStatus] = useState('');
  const [processedText, setProcessedText] = useState('');
  /** What was typed or said, and Gemma's version of it in sign order once it arrives. */
  const [original, setOriginal] = useState('');
  const [ordered, setOrdered] = useState('');
  const orderRequest = useRef(0);
  /** A version that arrived too late to swap in at once; it goes in when playback ends. */
  const pendingOrder = useRef('');
  /** The next change of sentence should not start playing by itself. */
  const quiet = useRef(false);
  const [language, setLanguage] = useState('en-US');
  const [manualInput, setManualInput] = useState('');
  
  // Playback state
  const [playbackIndex, setPlaybackIndex] = useState(-1);
  const [isPlaying, setIsPlaying] = useState(false);
  const [signRate, setSignRate] = useState(1);
  const playbackSpeed = NORMAL_SPEED / signRate;
  const [signLanguage, setSignLanguage] = useState<SignLanguage>('asl');
  const [words, setWords] = useState<Word[]>([]);

  // The signer is a large download, so it starts when someone first opens this side.
  const [wanted, setWanted] = useState(onScreen);
  useEffect(() => {
    if (onScreen) setWanted(true);
  }, [onScreen]);
  const [settings, setSettings] = useState(false);
  // Playback waits for the avatar, or the first letters would pass while it downloads.
  const [avatarSettled, setAvatarSettled] = useState(false);

  // Look up which words have a recorded sign in the chosen language.
  useEffect(() => {
    let stale = false;
    const prepare = async () => {
      const signs = await findSigns(signLanguage);
      const next = await Promise.all(
        splitIntoSigns(processedText, (key) => signs.has(key)).map(async (text): Promise<Word> => {
          const load = signs.get(signKey(text));
          // A sign that fails to load is spelled instead; the sentence must not get stuck.
          const clip = load ? await load().catch(() => null) : null;
          return { text: text.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ''), clip };
        }),
      );
      if (stale) return;
      setWords(next);
      setPlaybackIndex(-1);
      setIsPlaying(next.length > 0 && !quiet.current);
      quiet.current = false;
    };
    void prepare();
    return () => { stale = true; };
  }, [processedText, signLanguage]);

  // The sentence as a flat list to play. `start` is each word's position in that list.
  const { steps, spelled } = useMemo(() => {
    const steps: Step[] = [];
    const spelled: { word: Word; letters: string[]; start: number }[] = [];
    const shown = words
      .map((word) => ({
        word,
        letters: word.clip ? [] : [...word.text.toUpperCase()].filter(isSignable),
      }))
      .filter(({ word, letters }) => word.clip || letters.length > 0);
    const neighbour = (i: number) => (shown[i] ? shown[i].word.clip ?? 'letter' : null);
    for (const [i, { word, letters }] of shown.entries()) {
      // The hand relaxes between two spelled words. Recorded signs flow into what follows.
      if (steps.length > 0 && steps[steps.length - 1].kind === 'letter' && !word.clip) {
        steps.push({ kind: 'letter', char: ' ' });
      }
      spelled.push({ word, letters, start: steps.length });
      if (word.clip) {
        const span = spanOf(neighbour(i - 1), word.clip, neighbour(i + 1));
        steps.push({ kind: 'sign', label: word.text, clip: word.clip, span });
      }
      else steps.push(...letters.map((char): Step => ({ kind: 'letter', char })));
    }
    return { steps, spelled };
  }, [words]);

  const current = playbackIndex >= 0 ? steps[playbackIndex] : undefined;
  const following = steps.slice(playbackIndex + 1).find((s) => s.kind === 'sign');
  const stepMs = !current
    ? 0
    : current.kind === 'sign'
      ? spanSeconds(current.span, signRate) * 1000
      : letterDuration(current.char, playbackSpeed, steps[playbackIndex - 1]?.kind !== 'letter');
  const item: SignItem | null = !current
    ? null
    : current.kind === 'sign'
      ? current
      : { kind: 'letter', char: current.char, seconds: stepMs / 1000 };

  // Typed and spoken text is already spelled and spaced, so it is formatted locally and signed at
  // once: waiting for Gemma (up to 10 s) would leave the signer standing still. Gemma's version in
  // sign order follows, and takes over if the signer has barely started.
  const showSentence = (text: string) => {
    setProcessedText(text);
    setPlaybackIndex(-1);
    // The same text again changes nothing above, so start it from here.
    setIsPlaying(text.trim() !== '' && text === processedTextRef.current);
    processedTextRef.current = text;
  };
  const showResult = (text: string) => {
    setOriginal(text);
    setOrdered('');
    pendingOrder.current = '';
    showSentence(text);
    void askSignOrder(text, signLanguage);
  };

  const playbackRef = useRef(-1);
  playbackRef.current = playbackIndex;
  const askSignOrder = async (text: string, lang: SignLanguage) => {
    const id = ++orderRequest.current;
    if (!text.trim()) return;
    const signs = await findSigns(lang).catch(() => new Map<string, unknown>());
    const rewritten = (await toSignOrder(text, [...signs.keys()])).trim();
    // A newer sentence, or nothing new to show.
    if (id !== orderRequest.current || !rewritten) return;
    const plain = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, '').replace(/\s+/g, ' ').trim();
    if (plain(rewritten) === plain(text)) return;
    setOrdered(rewritten);
    if (playbackRef.current < SWAP_BEFORE_STEP) {
      showSentence(rewritten);
    } else {
      pendingOrder.current = rewritten;
    }
  };

  // A late version waits for the end of the sentence, then replaces it without playing again.
  useEffect(() => {
    if (isPlaying || !pendingOrder.current) return;
    const next = pendingOrder.current;
    pendingOrder.current = '';
    quiet.current = true;
    setProcessedText(next);
    processedTextRef.current = next;
  }, [isPlaying]);

  // Another sign language knows other signs, so ask again.
  const askedFor = useRef(signLanguage);
  useEffect(() => {
    if (askedFor.current === signLanguage) return;
    askedFor.current = signLanguage;
    if (original) void askSignOrder(original, signLanguage);
  }, [signLanguage]);

  useEffect(() => {
    const SpeechRecognitionAPI = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognitionAPI) return;

    const recognition = new SpeechRecognitionAPI();
    recognitionRef.current = recognition;
    setIsSupported(true);

    recognition.continuous = true;
    recognition.interimResults = true;

    recognition.onresult = (event) => {
      let fullTranscript = '';
      for (let i = 0; i < event.results.length; ++i) {
        const result = event.results[i];
        fullTranscript += `${result[0].transcript} `;
      }
      const currentTranscript = fullTranscript.trim();
      transcriptRef.current = currentTranscript;
      setTranscript(currentTranscript);
    };

    recognition.onerror = (event) => {
      shouldProcessSpeechRef.current = false;
      setSpeechStatus(
        event.error === 'network'
          ? 'Listening needs an internet connection. Type your sentence instead.'
          : event.error === 'not-allowed'
            ? 'The microphone is blocked. Allow it in your browser settings, or type instead.'
            : event.error === 'no-speech'
              ? 'No speech was heard. Press the microphone and try again.'
              : 'Listening stopped unexpectedly. Try again, or type instead.',
      );
      setIsListening(false);
    };

    recognition.onend = () => {
      setIsListening(false);
      if (!shouldProcessSpeechRef.current) return;
      shouldProcessSpeechRef.current = false;
      showResult(formatLocally(transcriptRef.current));
    };

    return () => {
      shouldProcessSpeechRef.current = false;
      recognition.onend = recognition.onerror = recognition.onresult = null;
      recognition.stop();
      recognitionRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (recognitionRef.current) recognitionRef.current.lang = language;
  }, [language]);

  const toggleListening = async () => {
    const recognition = recognitionRef.current;
    if (isListening) {
      recognition?.stop();
      setIsListening(false);
    } else {
      if (!recognition) return;
      setTranscript('');
      transcriptRef.current = '';
      setProcessedText('');
      processedTextRef.current = '';
      setOriginal('');
      setOrdered('');
      pendingOrder.current = '';
      orderRequest.current++;
      setPlaybackIndex(-1);
      setIsPlaying(false);
      setSpeechStatus('');
      // Phones stop listening by themselves after a pause. Sign what was said then too.
      shouldProcessSpeechRef.current = true;
      try {
        recognition.start();
        setIsListening(true);
      } catch {
        shouldProcessSpeechRef.current = false;
        setSpeechStatus('The microphone could not start. Try again, or type instead.');
      }
    }
  };

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    // On a phone the keyboard would cover the signer.
    (document.activeElement as HTMLElement | null)?.blur();
    say(manualInput);
  };

  // 2. Playback Logic: show one step, wait for its duration, move to the next.
  useEffect(() => {
    if (!isPlaying || !avatarSettled) return;
    const timer = setTimeout(() => {
      if (playbackIndex >= steps.length - 1) {
        setIsPlaying(false);
        setPlaybackIndex(-1);
      } else {
        setPlaybackIndex(playbackIndex + 1);
      }
    }, stepMs);
    return () => clearTimeout(timer);
  }, [isPlaying, avatarSettled, playbackIndex, stepMs, steps.length]);

  const playFrom = (start: number) => {
    setPlaybackIndex(start);
    setIsPlaying(true);
  };

  const say = (text: string) => {
    setSpeechStatus('');
    showResult(formatLocally(text));
  };

  const done = playbackIndex < 0 ? 0 : (playbackIndex + 1) / Math.max(steps.length, 1);

  return (
    <section className="pane pane-speech" aria-labelledby="speech-title">
      <div className="pane-head">
        <h2 id="speech-title" className="sr-only">Speech to sign</h2>
        <button type="button" className="btn is-quiet" onClick={() => setSettings(true)}>
          <Icon name="settings" />
          {signLanguage.toUpperCase()}
          <span className="sr-only"> language settings</span>
        </button>
      </div>

      <div className="stage signer-stage">
        {/* Stays mounted once loaded, so the next sentence starts immediately. */}
        {wanted && (
          <Suspense fallback={<div className="avatar"><Loader label="Downloading the signer" value={0} /></div>}>
            <SignAvatar
              item={item}
              step={playbackIndex}
              rate={signRate}
              upcoming={following?.clip}
              onSettled={() => setAvatarSettled(true)}
              lively
              listening={isListening}
            />
          </Suspense>
        )}
      </div>

      <div className="controls">
        {isListening ? (
          <p className={`sentence${transcript ? '' : ' is-empty'}`} aria-live="polite">
            {transcript || 'Listening…'}
          </p>
        ) : processedText ? (
          <>
            <Bar label="Signed so far" value={done} />
            <div className="caption" role="group" aria-label={processedText}>
              {spelled.map(({ word, letters, start }) => {
                const last = start + Math.max(letters.length, 1) - 1;
                const active = playbackIndex >= start && playbackIndex <= last;
                return (
                  <button
                    key={start}
                    type="button"
                    className={`caption-word${active ? ' is-active' : ''}${word.clip ? ' is-sign' : ''}`}
                    onClick={() => playFrom(start)}
                    aria-label={`Sign from “${word.text}”`}
                  >
                    {word.clip
                      ? word.text
                      : letters.map((char, i) => (
                          <span key={i} className={playbackIndex === start + i ? 'is-now' : undefined}>
                            {char}
                          </span>
                        ))}
                  </button>
                );
              })}
            </div>
            <div className="row is-tight">
              <button type="button" className="btn is-quiet" onClick={() => setIsPlaying(!isPlaying)}>
                {isPlaying ? 'Pause' : 'Play'}
              </button>
              <button type="button" className="btn is-quiet" onClick={() => playFrom(-1)}>
                Replay
              </button>
              {ordered && (
                <button
                  type="button"
                  className="btn is-quiet"
                  aria-pressed={processedText === ordered}
                  onClick={() => {
                    pendingOrder.current = '';
                    showSentence(processedText === ordered ? original : ordered);
                  }}
                >
                  {processedText === ordered ? 'Use my words' : 'Use sign order'}
                </button>
              )}
              <label className="speed push">
                <span>Speed</span>
                <select
                  value={signRate}
                  onChange={(e) => setSignRate(Number(e.target.value))}
                >
                  {SPEEDS.map((n) => (
                    <option key={n} value={n}>{n}×</option>
                  ))}
                </select>
              </label>
            </div>
          </>
        ) : (
          <div className="phrases">
            <span>Try</span>
            {PHRASES.map((phrase) => (
              <button key={phrase} type="button" className="btn is-quiet" onClick={() => say(phrase)}>
                {phrase}
              </button>
            ))}
          </div>
        )}

        {speechStatus && <p className="notice" role="alert">{speechStatus}</p>}

        {isListening ? (
          <button type="button" className="btn is-main is-listening" onClick={toggleListening}>
            <Hand size={28} />
            Stop and sign it
          </button>
        ) : (
          <form onSubmit={handleManualSubmit} className="composer">
            <label className="field">
              <span className="sr-only">Sentence to sign</span>
              <input
                type="text"
                value={manualInput}
                onChange={(e) => setManualInput(e.target.value)}
                onFocus={() => setSpeechStatus('')}
                placeholder="Type a sentence…"
                autoComplete="off"
                enterKeyHint="go"
                name="sentence"
              />
            </label>
            {(manualInput.trim() || !isSupported) && (
              <button type="submit" className="btn is-main" disabled={!manualInput.trim()}>
                Sign it
              </button>
            )}
            {isSupported && (
              <button type="button" className="btn is-main is-mic" onClick={toggleListening} aria-label="Speak a sentence">
                <Icon name="mic" />
              </button>
            )}
          </form>
        )}
        {!isSupported && (
          <p className="hint">This browser cannot listen. To speak instead of typing, open SignBridge in Chrome.</p>
        )}
      </div>

      <Sheet open={settings} onClose={() => setSettings(false)} title="Languages">
        <label className="field">
          The signer uses
          <select value={signLanguage} onChange={(e) => setSignLanguage(e.target.value as SignLanguage)}>
            {Object.entries(LANGUAGE_NAMES).map(([id, name]) => (
              <option key={id} value={id}>{name}</option>
            ))}
          </select>
        </label>
        <p className="hint">
          Words without a recorded sign are spelled letter by letter
          {signLanguage === 'usl' ? ', with ASL letters for now' : ''}.{' '}
          <a href="#record">Record a sign</a>
        </p>
        <label className="field">
          You speak
          <select value={language} onChange={(e) => setLanguage(e.target.value)}>
            <option value="en-US">English (US)</option>
            <option value="en-GB">English (UK)</option>
            <option value="sw">Swahili</option>
          </select>
        </label>
      </Sheet>
    </section>
  );
};

export default SpeechToSign;
