import { useEffect, useRef, useState } from "react";
import { isResting, naturalSpeech } from "../lib/naturalVoice";
import { Dropdown } from "./ui/Dropdown";
import { Icon } from "./ui/Icon";
import { Sheet } from "./ui/Sheet";

/** Some in-app browsers on phones have no speech at all. */
const synth = typeof window !== "undefined" ? window.speechSynthesis : undefined;
const KIND_KEY = "signbridge.voiceKind";
type VoiceKind = "natural" | "device";

function savedKind(): VoiceKind {
  try {
    return localStorage.getItem(KIND_KEY) === "device" ? "device" : "natural";
  } catch {
    return "natural";
  }
}

export default function SpeakButton({ text }: { text: string }) {
  const [speaking, setSpeaking] = useState(false);
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  /** Natural: Google's HD voice through our server. Device: the voice this phone or computer has. */
  const [kind, setKind] = useState<VoiceKind>(savedKind);
  /** Empty: let the device choose. The first voice in the list can be any language. */
  const [voiceName, setVoiceName] = useState("");
  const [rate, setRate] = useState(1);
  const [settings, setSettings] = useState(false);
  /** Why the device voice spoke instead of the natural one, if it did. */
  const [note, setNote] = useState("");
  const audio = useRef<HTMLAudioElement | null>(null);
  const loading = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!synth) return;
    const load = () => setVoices(synth.getVoices());
    load();
    // Chrome fills the list later.
    synth.addEventListener?.("voiceschanged", load);
    return () => {
      synth.removeEventListener?.("voiceschanged", load);
      synth.cancel();
    };
  }, []);
  useEffect(
    () => () => {
      loading.current?.abort();
      audio.current?.pause();
    },
    [],
  );

  const chooseKind = (next: VoiceKind) => {
    setKind(next);
    setNote("");
    try {
      localStorage.setItem(KIND_KEY, next);
    } catch {
      /* storage can be blocked; the choice then lasts until the page closes */
    }
  };

  const stopAll = () => {
    loading.current?.abort();
    loading.current = null;
    audio.current?.pause();
    synth?.cancel();
    setSpeaking(false);
  };

  const speakOnDevice = (words: string) => {
    if (!synth) return setSpeaking(false);
    const utterance = new SpeechSynthesisUtterance(words);
    const voice = voices.find((v) => v.name === voiceName);
    if (voice) utterance.voice = voice;
    utterance.lang = voice?.lang ?? "en";
    utterance.rate = rate;
    utterance.onend = utterance.onerror = () => setSpeaking(false);
    synth.speak(utterance);
  };

  const speak = async () => {
    if (speaking) return stopAll();
    const words = text.trim();
    if (!words) return;
    setSpeaking(true);
    if (kind === "device") return speakOnDevice(words);

    const controller = new AbortController();
    loading.current = controller;
    const result = await naturalSpeech(words, { rate, signal: controller.signal });
    if (controller.signal.aborted) return; // Stop was pressed while it loaded
    loading.current = null;
    if ("failed" in result) {
      setNote(
        result.failed === "monthly-limit"
          ? "The natural voice is resting until next month, so this device's voice is speaking."
          : "The natural voice could not be reached, so this device's voice is speaking.",
      );
      return speakOnDevice(words);
    }
    setNote("");
    const player = audio.current ?? (audio.current = new Audio());
    player.src = result.audio;
    player.onended = player.onerror = () => setSpeaking(false);
    player.play().catch(() => speakOnDevice(words));
  };

  // Without the device voice, the natural voice still works.
  if (!synth && typeof Audio === "undefined") return null;

  return (
    <>
      <button type="button" className="btn is-main" onClick={() => void speak()} disabled={!speaking && !text.trim()}>
        {speaking ? "Stop" : "Speak"}
      </button>
      <button
        type="button"
        className="btn is-quiet is-icon"
        onClick={() => setSettings(true)}
        aria-label="Voice settings"
      >
        <Icon name="settings" />
      </button>
      <Sheet open={settings} onClose={() => setSettings(false)} title="Voice settings">
        <Dropdown
          label="Voice"
          value={kind}
          onChange={chooseKind}
          options={[
            { value: "natural", label: "Natural (online)" },
            { value: "device", label: "This device's voice" },
          ]}
        />
        <p className="hint">
          {kind === "natural"
            ? isResting()
              ? "The natural voice is resting until next month. Until then this device's voice speaks."
              : "A lifelike voice from Google. Only the words are sent. If it can't be reached, this device's voice speaks instead."
            : "Works offline. How natural it sounds depends on the device."}
        </p>
        {kind === "device" && synth && (
          <Dropdown
            label="Device voice"
            value={voiceName}
            onChange={setVoiceName}
            options={[
              { value: "", label: "Device default" },
              // A device can list the same voice twice; show it once.
              ...voices
                .filter((v, i) => voices.findIndex((w) => w.name === v.name) === i)
                .map((v) => ({ value: v.name, label: `${v.name} (${v.lang})` })),
            ]}
          />
        )}
        <label className="field">
          <span>
            Speed <span className="number">{rate}×</span>
          </span>
          <input
            type="range"
            min="0.5"
            max="2"
            step="0.1"
            value={rate}
            onChange={(e) => setRate(Number(e.target.value))}
          />
        </label>
      </Sheet>
      {note && (
        <p className="hint speak-note" role="status">
          {note}
        </p>
      )}
    </>
  );
}
