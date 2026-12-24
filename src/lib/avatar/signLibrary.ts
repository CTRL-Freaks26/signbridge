/**
 * Where recorded signs live, and how a sentence becomes a list of things to sign.
 *
 * Signs come from two places:
 *  - src/signs/<language>/*.json: shipped with the app. Adding one is just adding the file.
 *  - this browser (IndexedDB): signs kept in the recorder, usable at once and only here.
 */
import { isSignClip, type SignClip, type SignLanguage } from "./signClip";

export type { SignLanguage } from "./signClip";

export const LANGUAGE_NAMES: Record<SignLanguage, string> = {
  asl: "ASL (American)",
  usl: "USL (Ugandan)",
};

/** "Thank you!" and "thank  you" are the same sign. */
export const signKey = (word: string): string =>
  word
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, "")
    .replace(/\s+/g, " ")
    .trim();

// Vite turns this into one lazy loader per file, so signs download only when used.
const shipped = import.meta.glob<{ default: unknown }>("../../signs/*/*.json");

const STORE = "signs";
function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("signbridge-signs", 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function run<T>(
  mode: IDBTransactionMode,
  action: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const request = action(tx.objectStore(STORE));
      // Wait for the whole transaction: a full disk fails here, after the request succeeded.
      tx.oncomplete = () => resolve(request.result);
      tx.onerror = tx.onabort = () => reject(tx.error ?? request.error);
    });
  } finally {
    db.close();
  }
}

const dbKey = (language: SignLanguage, word: string) => `${language}/${signKey(word)}`;

/**
 * Tells every screen, in this tab and in other tabs of this browser, that the saved signs changed,
 * so a word kept in the recorder can be read in Sign to text without restarting the camera.
 */
const CHANGED = "signbridge:signs-changed";
let channel: BroadcastChannel | null | undefined;
const signsChannel = () =>
  channel === undefined ? (channel = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel(CHANGED)) : channel;

async function andTell<T>(change: Promise<T>): Promise<T> {
  const result = await change;
  window.dispatchEvent(new Event(CHANGED));
  signsChannel()?.postMessage("changed");
  return result;
}

/** Calls `handler` whenever saved signs change, here or in another tab. Returns a stop function. */
export function onSignsChange(handler: () => void): () => void {
  window.addEventListener(CHANGED, handler);
  const listen = signsChannel();
  listen?.addEventListener("message", handler);
  return () => {
    window.removeEventListener(CHANGED, handler);
    listen?.removeEventListener("message", handler);
  };
}

export const saveSign = (clip: SignClip) =>
  andTell(run("readwrite", (s) => s.put(clip, dbKey(clip.language, clip.word))));
export const deleteSign = (language: SignLanguage, word: string) =>
  andTell(run("readwrite", (s) => s.delete(dbKey(language, word))));
/** Also counts and clears records that this version cannot read. */
export const countSigns = () => run("readonly", (s) => s.count());
export const clearSigns = () => andTell(run("readwrite", (s) => s.clear()));
export const listSavedSigns = async (): Promise<SignClip[]> =>
  (await run<unknown[]>("readonly", (s) => s.getAll())).filter(isSignClip);

/** File name to use under src/signs/<language>/. */
export const signFileName = (clip: SignClip) => `${signKey(clip.word).replace(/ /g, "-")}.json`;

/** All signs of a language, by key. Signs saved in this browser win over shipped ones. */
export async function findSigns(language: SignLanguage): Promise<Map<string, () => Promise<SignClip>>> {
  const signs = new Map<string, () => Promise<SignClip>>();
  for (const [path, load] of Object.entries(shipped)) {
    const [folder, file] = path.split("/").slice(-2);
    if (folder !== language) continue;
    signs.set(file.replace(/\.json$/, "").replace(/-/g, " "), async () => {
      const clip = (await load()).default;
      if (!isSignClip(clip)) throw new Error(`${path} is not a recorded sign.`);
      return clip;
    });
  }
  try {
    for (const clip of await listSavedSigns()) {
      if (clip.language === language) signs.set(signKey(clip.word), async () => clip);
    }
  } catch (err) {
    // Private windows can block storage. Shipped signs still work.
    console.warn("SignBridge: saved signs are not available.", err);
  }
  return signs;
}

/** Longest phrase looked up as one sign ("how are you"). */
const MAX_PHRASE = 4;

/** Split text into words, joining neighbours that have one sign together ("thank you"). */
export function splitIntoSigns(text: string, has: (key: string) => boolean): string[] {
  const words = text.split(/\s+/).filter((w) => signKey(w));
  const out: string[] = [];
  for (let i = 0; i < words.length; ) {
    let size = Math.min(MAX_PHRASE, words.length - i);
    while (size > 1 && !has(signKey(words.slice(i, i + size).join(" ")))) size--;
    out.push(words.slice(i, i + size).join(" "));
    i += size;
  }
  return out;
}
