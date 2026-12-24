/**
 * Letters someone finds hard: the reader gets them wrong for this person, or they are hard to
 * sign. Kept in this browser. Sign to text then trusts that person's own taught samples for these
 * letters before the built-in reader, and Learn can practise just these.
 */
const KEY = "signbridge.hardLetters";

export function readHardLetters(): Set<string> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return new Set(Array.isArray(saved) ? saved.filter((l): l is string => typeof l === "string" && /^[A-Z]$/.test(l)) : []);
  } catch {
    return new Set();
  }
}

export function saveHardLetters(letters: Set<string>): void {
  try {
    localStorage.setItem(KEY, JSON.stringify([...letters].sort()));
  } catch {
    /* storage can be blocked; the flags then last until the page closes */
  }
  // Other screens open at the same time follow at once.
  window.dispatchEvent(new Event("signbridge:hard-letters"));
}

/** Flags a letter, or takes the flag off. Returns the new set. */
export function toggleHardLetter(letters: Set<string>, letter: string): Set<string> {
  const next = new Set(letters);
  if (next.has(letter)) next.delete(letter);
  else next.add(letter);
  saveHardLetters(next);
  return next;
}

/** Subscribes to changes made on another screen. Returns the way to stop. */
export function onHardLettersChange(listener: () => void): () => void {
  const handler = () => listener();
  window.addEventListener("signbridge:hard-letters", handler);
  window.addEventListener("storage", handler);
  return () => {
    window.removeEventListener("signbridge:hard-letters", handler);
    window.removeEventListener("storage", handler);
  };
}
