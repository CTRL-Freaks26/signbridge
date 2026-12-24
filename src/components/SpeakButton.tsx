import { useEffect, useRef, useState } from "react";
import { naturalSpeech } from "../lib/naturalVoice";
import { speechParts } from "../lib/speechParts";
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

type Phase = "idle" | "preparing" | "speaking";

export default function SpeakButton({ text }: { text: string }) {
  /** Preparing: the voice server is making the first part. Speaking: sound is playing. */
  const [phase, setPhase] = useState<Phase>("idle");
  const speaking = phase !== "idle";
  const setSpeaking = (on: boolean) => setPhase(on ? "speaking" : "idle");
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  /** Natural: Kokoro on our own server. Device: the voice this phone or computer has. */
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
    if (kind === "device") {
      setPhase("speaking");
      return speakOnDevice(words);
    }

    // The first part plays as soon as it is ready. While a part plays, the next one is made,
    // so at most two are asked for at once (the most the voice server makes at a time).
    setPhase("preparing");
    const controller = new AbortController();
    loading.current = controller;
    const parts = speechParts(words);
    const jobs: Promise<Awaited<ReturnType<typeof naturalSpeech>>>[] = [];
    const ask = (i: number) => {
      if (i < parts.length && !jobs[i]) jobs[i] = naturalSpeech(parts[i], { rate, signal: controller.signal });
    };
    const player = audio.current ?? (audio.current = new Audio());

    for (let i = 0; i < parts.length; i++) {
      ask(i);
      ask(i + 1);
      const result = await jobs[i];
      if (controller.signal.aborted) return; // Stop was pressed
      if ("failed" in result) {
        setNote("The natural voice could not be reached, so this device's voice is speaking.");
        setPhase("speaking");
        return speakOnDevice(parts.slice(i).join(" "));
      }
      setNote("");
      setPhase("speaking");
      const played = await new Promise<boolean>((resolve) => {
        player.src = result.audio;
        player.onended = () => resolve(true);
        player.onerror = () => resolve(false);
        controller.signal.addEventListener("abort", () => resolve(false), { once: true });
        player.play().catch(() => resolve(false));
      });
      if (controller.signal.aborted) return;
      if (!played) {
        setPhase("speaking");
        return speakOnDevice(parts.slice(i).join(" "));
      }
      // The next part may still be on its way: show that we are waiting, not stuck.
      if (i + 1 < parts.length) setPhase("preparing");
    }
    loading.current = null;
    setPhase("idle");
  };

  // Without the device voice, the natural voice still works.
  if (!synth && typeof Audio === "undefined") return null;

  return (
    <>
      <button
        type="button"
        className={phase === "preparing" ? "btn is-main is-preparing" : "btn is-main"}
        onClick={() => void speak()}
        disabled={!speaking && !text.trim()}
        aria-busy={phase === "preparing"}
        aria-label={phase === "preparing" ? "Preparing voice. Press to stop." : undefined}
      >
        {phase === "preparing" && <span className="spinner" aria-hidden="true" />}
        {phase === "preparing" ? "Preparing voice…" : phase === "speaking" ? "Stop" : "Speak"}
      </button>
      <span className="sr-only" role="status">
        {phase === "preparing" ? "Preparing voice" : ""}
      </span>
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
            ? "A lifelike voice from SignBridge's own server; your words go nowhere else. If it can't be reached, this device's voice speaks instead."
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
