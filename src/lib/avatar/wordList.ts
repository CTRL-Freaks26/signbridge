import { signKey } from "./signLibrary";

/**
 * A first vocabulary: everyday words that combine into sentences ("I want water", "you need
 * doctor?"). These are English names for signs; the signs themselves differ per language.
 */
export const WORD_LIST = [
  "I", "you", "want", "need", "have", "eat", "drink", "water", "food", "home",
  "go", "come", "help", "please", "thank you", "sorry", "yes", "no", "hello", "goodbye",
  "what", "where", "who", "name", "good", "bad", "sick", "doctor", "school", "friend",
];

/** The first word after `current` that has no sign yet, starting over at the end; null when done. */
export function nextWord(current: string, recorded: ReadonlySet<string>): string | null {
  const from = WORD_LIST.findIndex((w) => signKey(w) === signKey(current)) + 1;
  const inOrder = [...WORD_LIST.slice(from), ...WORD_LIST.slice(0, from)];
  return inOrder.find((w) => !recorded.has(signKey(w))) ?? null;
}
