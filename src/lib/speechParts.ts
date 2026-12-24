/**
 * Splits text into parts for the natural voice, so the first part can play while the rest are made.
 * The voice server needs a few seconds per sentence, so a short first part means sound sooner.
 * Parts break at the end of a sentence; a very long sentence also breaks at a comma.
 */
const LONG_WORDS = 20;

export function speechParts(text: string): string[] {
  const sentences = text
    .replace(/\s+/g, " ")
    .trim()
    .split(/(?<=[.!?])\s+/)
    .filter(Boolean);
  const parts: string[] = [];
  for (const sentence of sentences) {
    if (sentence.split(" ").length <= LONG_WORDS) {
      parts.push(sentence);
      continue;
    }
    // A long sentence: break after commas, but keep each piece at least a few words long.
    let piece = "";
    for (const chunk of sentence.split(/(?<=,)\s+/)) {
      piece = piece ? `${piece} ${chunk}` : chunk;
      if (piece.split(" ").length >= 6) {
        parts.push(piece);
        piece = "";
      }
    }
    if (piece) {
      if (parts.length > 0 && piece.split(" ").length < 4) parts[parts.length - 1] += ` ${piece}`;
      else parts.push(piece);
    }
  }
  return parts;
}
