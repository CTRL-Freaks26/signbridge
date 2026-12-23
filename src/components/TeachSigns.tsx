import { useRef, useState } from "react";
import type { ChangeEvent, FormEvent } from "react";
import type { useSignRecognizer } from "../hooks/useSignRecognizer";
import { saveFile } from "../lib/saveFile";
import ResetDemo from "./ResetDemo";

type Notice = { text: string; undo?: () => void };

type TeachSignsProps = {
  recognizer: ReturnType<typeof useSignRecognizer>;
  /** The name to start with. */
  firstLabel?: string;
};

/** Takes the place of the text while you teach, so the camera stays in view. */
export default function TeachSigns({ recognizer, firstLabel = "" }: TeachSignsProps) {
  const { status, samplesPerLabel, recordingPhase, addSamples, exportSamples, importSamples } = recognizer;
  const [label, setLabel] = useState(firstLabel);
  const [notice, setNotice] = useState<Notice | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const recording = recordingPhase !== "idle";
  const labels = Object.entries(samplesPerLabel).sort(([a], [b]) => a.localeCompare(b));

  const record = async (e: FormEvent) => {
    e.preventDefault();
    const name = label.trim();
    if (!name || recording || status !== "ready") return;
    // On a phone the keyboard would cover the hand.
    (document.activeElement as HTMLElement | null)?.blur();
    setNotice(null);
    const count = await addSamples(name);
    setNotice({
      text:
        count > 0
          ? `Learned “${name}”. Record it again from a slightly different angle to make it surer.`
          : "Your hand was not in view. Keep it in the picture and record again.",
    });
  };

  const exportAll = () => saveFile(exportSamples(), "samples.json");

  const importFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = ""; // allow re-importing the same file later
    if (!file) return;
    try {
      importSamples(await file.text());
      setNotice({ text: `Added the signs from ${file.name}.` });
    } catch (err) {
      setNotice({ text: err instanceof Error ? err.message : "This file could not be read." });
    }
  };

  const forgetAll = () => {
    const backup = exportSamples();
    recognizer.resetTraining();
    setNotice({
      text: "Forgot all signs.",
      undo: () => {
        importSamples(backup);
        setNotice(null);
      },
    });
  };

  return (
    <div className="controls">
      <form className="composer" onSubmit={record}>
        <label className="field">
          What sign is this?
          <input
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder="A letter or a word, e.g. hello…"
            autoComplete="off"
            enterKeyHint="done"
            name="sign-label"
          />
        </label>
        {status === "ready" ? (
          <button type="submit" className="btn is-main" disabled={!label.trim() || recording}>
            {recording ? "Recording…" : "Record"}
          </button>
        ) : (
          <button
            type="button"
            className="btn is-main"
            onClick={recognizer.start}
            disabled={status === "starting" || status === "loading"}
          >
            Turn on camera
          </button>
        )}
      </form>
      <p className="notice" role="status">
        {notice?.text ?? "Type its name, press Record, then hold the sign still for a second."}
        {notice?.undo && (
          <button type="button" className="btn is-link" onClick={notice.undo}>
            Undo
          </button>
        )}
      </p>

      {labels.length > 0 && (
        <ul className="taught" aria-label="Signs it knows">
          {labels.map(([name, count]) => (
            <li key={name}>
              {/* Filling in the name again is how you strengthen a sign. */}
              <button type="button" onClick={() => setLabel(name)} disabled={recording}>
                <strong>{name}</strong>
                <span className="number">{count} pictures</span>
              </button>
            </li>
          ))}
        </ul>
      )}

      <div className="row is-tight">
        <button type="button" className="btn is-quiet" onClick={() => fileInputRef.current?.click()}>
          Import
        </button>
        <button type="button" className="btn is-quiet" onClick={exportAll} disabled={labels.length === 0}>
          Export
        </button>
        <button
          type="button"
          className="btn is-quiet push"
          onClick={forgetAll}
          disabled={labels.length === 0 || recording}
        >
          Forget all
        </button>
        {/* On a large screen this is next to the letters. */}
        <button type="button" className="btn is-quiet only-phone" onClick={() => recognizer.chooseAsl(!recognizer.asl)}>
          {recognizer.asl ? "Turn off ASL letters" : "Turn on ASL letters"}
        </button>
        <ResetDemo className="btn is-quiet only-phone" />
        <input ref={fileInputRef} type="file" accept="application/json,.json" onChange={importFile} hidden />
      </div>
    </div>
  );
}
