/**
 * Reads the ASL letters without being taught. Two methods vote: the most similar of about 2,600
 * real hands, and a weighted sum per letter (linear discriminant analysis). Together they are
 * right more often on people they have never seen than either alone.
 *
 * src/data/asl-hands.json holds, for every letter but J and Z, `hands`: the numbers of `readShape`
 * in handCheck.ts times 50; and `weights`: one per number, then a constant. Worked out from
 *  - asl-now by sid220, MIT: https://huggingface.co/datasets/sid220/asl-now-fingerspelling
 *  - AmericanSignLanguage by ronibandini, MIT: https://huggingface.co/datasets/ronibandini/AmericanSignLanguage
 *  - asl_letters by EitanG98, Unlicense: https://huggingface.co/datasets/EitanG98/asl_letters
 * J and Z are drawn in the air, so moveCheck.ts reads them.
 */
import type { Landmark, Prediction } from "../types";
import { readShape } from "./handCheck";
import { K } from "./knn";

const SCALE = 50;
/** Further than this from every known hand is no letter. Lower misses letters of new people. */
const UNKNOWN = 2.2;
/** Below this it is wrong too often to type. */
export const ASL_CONFIDENCE = 0.7;

type Data = { hands: Record<string, number[][]>; weights: Record<string, number[]> };
export type AslReader = (hand: Landmark[], aspect: number) => Prediction | null;

function distance(a: number[], b: number[]): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += (a[i] - b[i]) ** 2;
  return Math.sqrt(sum);
}

function makeReader({ hands, weights }: Data): AslReader {
  const known = Object.entries(hands).flatMap(([label, list]) =>
    list.map((shape) => ({ label, shape: shape.map((n) => n / SCALE) })),
  );
  return (hand, aspect) => {
    const shape = readShape(hand, aspect);
    const near = known
      .map((k) => ({ label: k.label, distance: distance(k.shape, shape) }))
      .sort((a, b) => a.distance - b.distance)
      .slice(0, K);
    if (!(near[0].distance <= UNKNOWN)) return null;

    const votes = near.map((n) => 1 / (n.distance + 1e-6));
    const allVotes = votes.reduce((a, b) => a + b, 0);
    const scores = Object.entries(weights).map(([label, w]) => ({
      label,
      score: shape.reduce((sum, n, i) => sum + n * w[i], w[shape.length]),
    }));
    const top = Math.max(...scores.map((s) => s.score));
    const allScores = scores.reduce((sum, s) => sum + Math.exp(s.score - top), 0);

    const ranked = scores
      .map(({ label, score }) => {
        const voted = near.reduce((sum, n, i) => sum + (n.label === label ? votes[i] : 0), 0) / allVotes;
        return { label, confidence: (voted + Math.exp(score - top) / allScores) / 2 };
      })
      .sort((a, b) => b.confidence - a.confidence);
    const [best] = ranked;
    // The runners-up help Gemma when letters look alike (M, N, S, T and A).
    return { label: best.label, confidence: best.confidence, distance: near[0].distance, others: ranked.slice(0, 3) };
  };
}

let loading: Promise<AslReader> | null = null;
export function loadAslReader(): Promise<AslReader> {
  loading ??= import("../data/asl-hands.json").then((file) => makeReader(file.default as Data));
  loading.catch(() => (loading = null)); // so the next visit can try again
  return loading;
}

const palm = (h: Landmark[], aspect: number) => Math.hypot((h[9].x - h[0].x) * aspect, h[9].y - h[0].y);

/** The one hand that spells. With two raised hands it is a sign, not a letter. */
export function spellingHand(hands: Landmark[][], aspect: number): Landmark[] | null {
  const [upper, lower] = [...hands].sort((a, b) => a[0].y - b[0].y);
  if (!lower) return upper ?? null;
  return lower[0].y - upper[0].y > 1.5 * palm(upper, aspect) ? upper : null;
}
