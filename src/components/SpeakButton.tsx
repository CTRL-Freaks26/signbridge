import { useEffect, useState } from "react";
import { Icon } from "./ui/Icon";
import { Dropdown } from "./ui/Dropdown";
import { Sheet } from "./ui/Sheet";

/** Some in-app browsers on phones have no speech at all. */
const synth = typeof window !== "undefined" ? window.speechSynthesis : undefined;

export default function SpeakButton({ text }: { text: string }) {
  const [speaking, setSpeaking] = useState(false);
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  /** Empty: let the device choose. The first voice in the list can be any language. */
  const [voiceName, setVoiceName] = useState("");
  const [rate, setRate] = useState(1);
  const [settings, setSettings] = useState(false);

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

  if (!synth) return null;

  const speak = () => {
    if (speaking) {
      synth.cancel();
      setSpeaking(false);
      return;
    }
    const utterance = new SpeechSynthesisUtterance(text);
    const voice = voices.find((v) => v.name === voiceName);
    if (voice) utterance.voice = voice;
    utterance.lang = voice?.lang ?? "en";
    utterance.rate = rate;
    utterance.onend = utterance.onerror = () => setSpeaking(false);
    setSpeaking(true);
    synth.speak(utterance);
  };

  return (
    <>
      <button type="button" className="btn is-main" onClick={speak} disabled={!speaking && !text.trim()}>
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
    </>
  );
}
