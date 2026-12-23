import React, { lazy, Suspense, useState, useEffect, useMemo, useRef } from 'react';
import { aslAlphabet, isSignable } from '../lib/aslAlphabet';
import { formatLocally } from '../lib/gemma';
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

/** Slider value at which recorded signs play at their natural speed. */
const NORMAL_SPEED = 700;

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

const SpeechToSign: React.FC = () => {
  const recognitionRef = useRef<SpeechRecognitionInstance | null>(null);
  const transcriptRef = useRef('');
  const processedTextRef = useRef('');
  const shouldProcessSpeechRef = useRef(false);
  const [isSupported, setIsSupported] = useState(false);

  const [isListening, setIsListening] = useState(false);
  const [transcript, setTranscript] = useState('');
  const [speechStatus, setSpeechStatus] = useState('Click the mic to speak.');
  const [processedText, setProcessedText] = useState('');
  const [language, setLanguage] = useState('en-US');
  const [manualInput, setManualInput] = useState('');
  
  // Playback state
  const [playbackIndex, setPlaybackIndex] = useState(-1);
  const [isPlaying, setIsPlaying] = useState(false);
  const [playbackSpeed, setPlaybackSpeed] = useState(NORMAL_SPEED);
  const [signLanguage, setSignLanguage] = useState<SignLanguage>('asl');
  const [words, setWords] = useState<Word[]>([]);

  // Letters whose illustration is missing; their tile shows the letter instead.
  const [missingImages, setMissingImages] = useState<ReadonlySet<string>>(new Set());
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
      setIsPlaying(next.length > 0);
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
  const signRate = NORMAL_SPEED / playbackSpeed;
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

  // Typed and spoken text is already spelled and spaced, so it is formatted locally: waiting
  // for Gemma (up to 10 s) would leave the signer standing still.
  const showResult = (text: string) => {
    setProcessedText(text);
    setPlaybackIndex(-1);
    // The same text again changes nothing above, so start it from here.
    setIsPlaying(text.trim() !== '' && text === processedTextRef.current);
    processedTextRef.current = text;
  };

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
          ? 'Speech recognition needs a network connection. You can type text below instead.'
          : `Speech recognition error: ${event.error}. You can type text below instead.`,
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
      shouldProcessSpeechRef.current = true;
      recognition?.stop();
      setIsListening(false);
    } else {
      if (!recognition) return;
      setTranscript('');
      transcriptRef.current = '';
      setProcessedText('');
      processedTextRef.current = '';
      setPlaybackIndex(-1);
      setIsPlaying(false);
      setSpeechStatus('Listening...');
      shouldProcessSpeechRef.current = false;
      try {
        recognition.start();
        setIsListening(true);
      } catch (error) {
        setSpeechStatus(
          error instanceof Error ? error.message : 'Could not start speech recognition.',
        );
      }
    }
  };

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    showResult(formatLocally(manualInput));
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

  // 3. Rendering Helper
  const renderCards = () =>
    spelled.map(({ word, letters, start }) => (
      <div key={start} className="speech-word">
        {word.clip && (
          <div className={`speech-card is-sign${playbackIndex === start ? ' is-highlighted' : ''}`}>
            {word.text}
          </div>
        )}
        {letters.map((char, i) => (
          <div
            key={i}
            className={`speech-card${playbackIndex === start + i ? ' is-highlighted' : ''}${missingImages.has(char) ? ' is-placeholder' : ''}`}
          >
            <img
              src={aslAlphabet[char]}
              alt={`ASL sign for ${char}`}
              className="speech-card-image"
              onError={() => setMissingImages((prev) => new Set(prev).add(char))}
            />
            <span className="speech-card-placeholder" aria-hidden="true">{char}</span>
          </div>
        ))}
      </div>
    ));

  return (
    <section className="panel speech-panel" aria-labelledby="speech-title">
      {!isSupported && (
        <div className="speech-alert" role="alert">
          Your browser does not support Speech Recognition. Please use Chrome or Edge, or use the manual input below.
        </div>
      )}

      <div className="speech-controls">
        <div className="speech-control-group">
          <h2 id="speech-title">Speech to Sign</h2>
          <div className="speech-control-row">
            <select 
              value={language} 
              onChange={(e) => setLanguage(e.target.value)}
              aria-label="Spoken language"
            >
              <option value="en-US">English (US)</option>
              <option value="en-GB">English (UK)</option>
              <option value="sw">Swahili</option>
            </select>
            <button 
              onClick={toggleListening}
              type="button"
              aria-label={isListening ? "Stop listening" : "Start listening"}
              className={isListening ? 'danger' : ''}
            >
              {isListening ? '🛑 Stop Listening' : '🎤 Start Listening'}
            </button>
          </div>
          <div className="speech-control-row">
            <select
              value={signLanguage}
              onChange={(e) => setSignLanguage(e.target.value as SignLanguage)}
              aria-label="Sign language"
            >
              {Object.entries(LANGUAGE_NAMES).map(([id, name]) => (
                <option key={id} value={id}>{name}</option>
              ))}
            </select>
            <a href="#record">Record a sign</a>
          </div>
          {signLanguage === 'usl' && (
            <p className="muted">Words without a recorded USL sign are spelled with ASL letters for now.</p>
          )}
          <p className="muted speech-status" role="status">
            {isListening && transcript ? `${speechStatus} ${transcript}` : speechStatus}
          </p>
        </div>

        <div className="speech-control-group">
          <h3>Manual Input</h3>
          <form onSubmit={handleManualSubmit} className="speech-control-row">
            <input 
              type="text" 
              value={manualInput}
              onChange={(e) => setManualInput(e.target.value)}
              placeholder="Type text here..."
              aria-label="Manual text input"
            />
            <button type="submit">
              Convert
            </button>
          </form>
        </div>
      </div>

      {/* Stays mounted once loaded, so the next sentence starts immediately. */}
      {(processedText || avatarSettled) && (
        <Suspense fallback={<div className="avatar muted" role="status">Loading the signer…</div>}>
          <SignAvatar
            item={item}
            step={playbackIndex}
            rate={signRate}
            upcoming={following?.clip}
            onSettled={() => setAvatarSettled(true)}
          />
        </Suspense>
      )}

      {/* Playback Controls */}
      {processedText && (
        <>
          <div className="speech-playback">
            <button 
              onClick={() => { setPlaybackIndex(-1); setIsPlaying(true); }}
              aria-label="Replay"
            >
              🔄 Replay
            </button>
            <button 
              onClick={() => setIsPlaying(!isPlaying)}
              aria-label={isPlaying ? "Pause playback" : "Play playback"}
            >
              {isPlaying ? '⏸ Pause' : '▶ Play'}
            </button>
          </div>
          
          <div className="speech-speed">
            <label htmlFor="playback-speed">Playback speed</label>
            <input 
              id="playback-speed"
              type="range" min="300" max="1500" step="100" 
              value={playbackSpeed} 
              onChange={(e) => setPlaybackSpeed(Number(e.target.value))}
              aria-label="Adjust playback speed"
            />
            <span className="muted">{playbackSpeed} ms per letter</span>
          </div>

          <div className="speech-output">
            <h3>Readable text</h3>
            <p className="speech-readable-text">{processedText}</p>
            <h3>Signs and letters</h3>
            <div className="speech-cards" aria-label="Signs and fingerspelled letters">
              {renderCards()}
            </div>
          </div>
        </>
      )}
    </section>
  );
};

export default SpeechToSign;
