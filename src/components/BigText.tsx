import { useEffect, useRef, useState } from "react";
import { Icon } from "./ui/Icon";

/** The sentence as large as the screen allows, to show it to someone across a table. */
export default function BigText({ text, onClose }: { text: string; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement | null>(null);
  const [turned, setTurned] = useState(false);
  useEffect(() => ref.current?.showModal(), []);
  // Letters shrink with the square root of the length, so the text always fills the screen.
  const longest = Math.max(...text.split(/\s+/).map((w) => w.length), 1);
  const size = Math.min(40, 105 / Math.sqrt(text.length), 150 / longest);
  return (
    <dialog ref={ref} className="big-text" aria-label="Large text" onClose={onClose}>
      <p className={turned ? "is-turned" : ""} style={{ fontSize: `max(1.75rem, ${size}vmin)` }}>
        {text}
      </p>
      <div className="row">
        <button type="button" className="btn is-quiet" aria-pressed={turned} onClick={() => setTurned(!turned)}>
          <Icon name="rotate" />
          Turn around
        </button>
        <button type="button" className="btn is-main" onClick={() => ref.current?.close()}>
          <Icon name="close" />
          Close
        </button>
      </div>
    </dialog>
  );
}
