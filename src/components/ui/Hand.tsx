import type { CSSProperties } from "react";

/** Which fingers are up for 0-5, as ASL counts: thumb, index, middle, ring, little. */
const COUNTS = [
  [0, 0, 0, 0, 0],
  [0, 1, 0, 0, 0],
  [0, 1, 1, 0, 0],
  [1, 1, 1, 0, 0], // three uses the thumb
  [0, 1, 1, 1, 1],
  [1, 1, 1, 1, 1],
];

/** Each finger from knuckle to tip. Down, it slides into the palm. */
const FINGERS = [
  { x1: 36, y1: 84, x2: 12, y2: 60 },
  { x1: 36, y1: 60, x2: 33, y2: 22 },
  { x1: 51, y1: 58, x2: 51, y2: 12 },
  { x1: 66, y1: 60, x2: 68, y2: 19 },
  { x1: 80, y1: 66, x2: 86, y2: 36 },
];

type HandProps = {
  /** 0..1 raises the fingers one by one. Leave out when nobody knows how long it takes. */
  value?: number;
  size?: number | string;
};

/** The hand of SignBridge. It counts progress on its fingers. */
export function Hand({ value, size = 96 }: HandProps) {
  const at = Math.min(Math.max(value ?? 1, 0), 1) * 5;
  const from = COUNTS[Math.floor(at)];
  const to = COUNTS[Math.ceil(at)];
  return (
    <svg
      className={`hand${value === undefined ? " is-waiting" : ""}`}
      viewBox="0 0 100 116"
      style={{ width: size }}
      aria-hidden="true"
    >
      <g stroke="currentColor" strokeWidth="12.5" strokeLinecap="round">
        {FINGERS.map((f, i) => {
          const down = 1 - (from[i] + (to[i] - from[i]) * (at % 1));
          const dx = (f.x1 - f.x2) * 0.92;
          const dy = (f.y1 - f.y2) * 0.92;
          return (
            <line
              key={i}
              {...f}
              style={
                {
                  "--dx": `${dx}px`,
                  "--dy": `${dy}px`,
                  "--i": i,
                  transform: `translate(${dx * down}px, ${dy * down}px)`,
                } as CSSProperties
              }
            />
          );
        })}
      </g>
      <path
        fill="currentColor"
        d="M30 62q0-6 6-6h44q7 0 7 7v24q0 25-27 25-15 0-22-11L29 86z"
      />
    </svg>
  );
}

type LoaderProps = {
  /** What is happening, e.g. "Downloading the signer". */
  label: string;
  detail?: string;
  value?: number;
  size?: number;
};

export function Loader({ label, detail, value, size = 88 }: LoaderProps) {
  const percent = value === undefined ? undefined : Math.round(value * 100);
  return (
    <div className="loader">
      <Hand value={value} size={size} />
      <p
        className="loader-label"
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
      >
        {label}
        {percent === undefined ? "…" : <span className="number"> {percent}%</span>}
      </p>
      {detail && <p className="loader-detail">{detail}</p>}
    </div>
  );
}

/** A thin bar for work that happens beside something the user is reading. */
export function Bar({ label, value }: { label: string; value?: number }) {
  return (
    <div
      className={`bar${value === undefined ? " is-waiting" : ""}`}
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={value === undefined ? undefined : Math.round(value * 100)}
    >
      <div style={value === undefined ? undefined : { transform: `scaleX(${value})` }} />
    </div>
  );
}
