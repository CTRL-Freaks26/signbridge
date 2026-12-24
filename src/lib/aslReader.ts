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
 *
 * Some letters differ only in where the thumb sits or which way the hand points: N, M, S, T, A and
 * E, and G, H, P and Q. When the best guess is one of these, src/data/asl-lookalikes.json breaks
 * the tie: for each letter, the usual shape and how its numbers vary together (a Gaussian per
 * letter, worked out from the same hands). On hands it was not trained on, this raised T from 68%
 * to 86% typed right, N from 79% to 83% and Q from 83% to 85%, with about as few wrong letters.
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
type Usual = { mean: number[]; inverse: number[][]; logDet: number };
/** `blend` is how much the tie-breaker counts against the main reading. */
export type Lookalikes = { blend: number; groups: Record<string, Usual>[] };
export type AslReader = (hand: Landmark[], aspect: number) => Prediction | null;
export type ShapeReader = (shape: number[]) => Prediction | null;

function distance(a: number[], b: number[]): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += (a[i] - b[i]) ** 2;
  return Math.sqrt(sum);
}

/** How likely each letter of a look-alike group is for this shape, adding up to 1. */
function lookalikeOdds(group: Record<string, Usual>, shape: number[]): Map<string, number> {
  const scores = Object.entries(group).map(([label, { mean, inverse, logDet }]) => {
    const d = shape.map((n, i) => n - mean[i]);
    let far = 0;
    for (let i = 0; i < d.length; i++) {
      let row = 0;
      for (let j = 0; j < d.length; j++) row += inverse[i][j] * d[j];
      far += d[i] * row;
    }
    return { label, score: -0.5 * far - 0.5 * logDet };
  });
  const top = Math.max(...scores.map((s) => s.score));
  const all = scores.reduce((sum, s) => sum + Math.exp(s.score - top), 0);
  return new Map(scores.map((s) => [s.label, Math.exp(s.score - top) / all]));
}

/** Reads a shape from `readShape`. Exported for the tests. */
export function makeShapeReader({ hands, weights }: Data, lookalikes?: Lookalikes): ShapeReader {
  const known = Object.entries(hands).flatMap(([label, list]) =>
    list.map((shape) => ({ label, shape: shape.map((n) => n / SCALE) })),
  );
  return (shape) => {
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

    let ranked = scores
      .map(({ label, score }) => {
        const voted = near.reduce((sum, n, i) => sum + (n.label === label ? votes[i] : 0), 0) / allVotes;
        return { label, confidence: (voted + Math.exp(score - top) / allScores) / 2 };
      })
      .sort((a, b) => b.confidence - a.confidence);
    const group = lookalikes?.groups.find((g) => ranked[0].label in g);
    if (lookalikes && group) {
      // Share out the group's confidence again, partly by the tie-breaker. Other letters keep theirs.
      const odds = lookalikeOdds(group, shape);
      const inGroup = ranked.filter((r) => odds.has(r.label));
      const total = inGroup.reduce((sum, r) => sum + r.confidence, 0);
      const { blend } = lookalikes;
      ranked = ranked
        .map(({ label, confidence }) => ({
          label,
          confidence: odds.has(label) ? (1 - blend) * confidence + blend * total * odds.get(label)! : confidence,
        }))
        .sort((a, b) => b.confidence - a.confidence);
    }
    const [best] = ranked;
    // The runners-up help Gemma when letters look alike (M, N, S, T and A).
    return { label: best.label, confidence: best.confidence, distance: near[0].distance, others: ranked.slice(0, 3) };
  };
}

function makeReader(data: Data, lookalikes: Lookalikes): AslReader {
  const read = makeShapeReader(data, lookalikes);
  return (hand, aspect) => read(readShape(hand, aspect));
}

let loading: Promise<AslReader> | null = null;
export function loadAslReader(): Promise<AslReader> {
  loading ??= Promise.all([import("../data/asl-hands.json"), import("../data/asl-lookalikes.json")]).then(
    ([hands, lookalikes]) => makeReader(hands.default as Data, lookalikes.default as unknown as Lookalikes),
  );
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
