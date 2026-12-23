import { useState } from "react";
import { saveFile } from "../lib/saveFile";
import { resetDemo, whatIsKept, type Kept } from "../lib/resetDemo";
import { Sheet } from "./ui/Sheet";

const some = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** A button that puts the demo back to how a first visitor finds it, after asking. */
export default function ResetDemo({ className }: { className: string }) {
  const [kept, setKept] = useState<Kept | null>(null);
  const [state, setState] = useState<"asking" | "busy" | "failed">("asking");

  const open = async () => {
    setState("asking");
    setKept(await whatIsKept());
  };
  const reset = async () => {
    setState("busy");
    try {
      await resetDemo();
    } catch (err) {
      console.warn("SignBridge: the reset failed.", err);
      setState("failed");
    }
  };

  const list = kept
    ? [
        kept.taught > 0 && `${some(kept.taught, "sign")} you taught it`,
        kept.recorded.length > 0 && `${some(kept.recorded.length, "sign")} you recorded`,
        kept.learned > 0 && `${some(kept.learned, "sign")} marked as learned`,
      ].filter((line) => line !== false)
    : [];

  return (
    <>
      <button type="button" className={className} onClick={open}>Reset</button>
      <Sheet open={kept !== null} onClose={() => setKept(null)} title="Reset the demo?">
        {kept && (
          <>
            {list.length > 0 ? (
              <>
                <p>This deletes from this browser, for good:</p>
                <ul className="reset-list">{list.map((line) => <li key={line}>{line}</li>)}</ul>
              </>
            ) : (
              <p>You have not saved any signs here. This clears the text and your settings.</p>
            )}
            {(kept.taughtFile || kept.recorded.length > 0) && (
              <div className="row is-tight">
                {kept.taughtFile && (
                  <button type="button" className="btn is-quiet" onClick={() => saveFile(kept.taughtFile!, "samples.json")}>
                    Save taught signs first
                  </button>
                )}
                {kept.recorded.length > 0 && (
                  <button
                    type="button"
                    className="btn is-quiet"
                    onClick={() => saveFile(JSON.stringify({ signs: kept.recorded }), "signs.json")}
                  >
                    Save recorded signs first
                  </button>
                )}
              </div>
            )}
            {state === "failed" && (
              <p role="alert">Your recorded signs could not be deleted. Close other SignBridge tabs and try again.</p>
            )}
            <div className="row">
              <button type="button" className="btn is-main" onClick={reset} disabled={state === "busy"}>
                {state === "busy" ? "Resetting…" : "Reset everything"}
              </button>
              <button type="button" className="btn is-outline" onClick={() => setKept(null)}>Keep it</button>
            </div>
          </>
        )}
      </Sheet>
    </>
  );
}
