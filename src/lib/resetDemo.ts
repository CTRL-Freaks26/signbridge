/** Everything SignBridge keeps in this browser, and how to remove it all. */
import { SAMPLES_KEY } from "../hooks/useSignRecognizer";
import { clearSigns, countSigns, listSavedSigns } from "./avatar/signLibrary";
import type { SignClip } from "./avatar/signClip";
import { readLearned } from "./lessons";

export type Kept = {
  /** The taught signs as a file that Import reads, or null when there are none. */
  taughtFile: string | null;
  taught: number;
  recorded: SignClip[];
  learned: number;
};

export async function whatIsKept(): Promise<Kept> {
  let taughtFile: string | null = null;
  let taught = 0;
  try {
    const stored = localStorage.getItem(SAMPLES_KEY);
    const samples: unknown = JSON.parse(stored ?? "[]");
    if (Array.isArray(samples)) taught = new Set(samples.map((s) => s?.label)).size;
    if (taught > 0) taughtFile = stored;
  } catch {
    /* blocked or unreadable: nothing worth saving */
  }
  return { taughtFile, taught, recorded: await listSavedSigns().catch(() => []), learned: readLearned().size };
}

/** Back to a first visit. Fails if the recorded signs could not be deleted, with nothing else touched. */
export async function resetDemo(): Promise<void> {
  // A browser that blocks storage has nothing to delete.
  if ((await countSigns().catch(() => 0)) > 0) await clearSigns();
  for (const name of ["localStorage", "sessionStorage"] as const) {
    try {
      const storage = window[name];
      for (const key of Object.keys(storage)) if (key.startsWith("signbridge.")) storage.removeItem(key);
    } catch {
      /* storage can be blocked */
    }
  }
  // Loading the page again also clears what the open screens still remember.
  window.history.replaceState(null, "", "#sign");
  window.location.reload();
}
