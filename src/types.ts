/** Shapes shared by the camera, the classifier and the screens. */

/** One MediaPipe hand landmark. x/y are normalized to the image (0..1); z is relative depth. */
export type Landmark = { x: number; y: number; z: number };

/** One labelled training example: the label plus its normalized feature vector (129 numbers: two hands + their offset). */
export type Sample = { label: string; features: number[] };

/** A classifier result. `confidence` is in 0..1. */
export type Prediction = {
  label: string;
  confidence: number;
  /** How far the most similar example is. */
  distance: number;
  /** The best few labels with their confidence, best first (the label itself included), when known. */
  others?: Guess[];
};

/** One label the classifier considered, with how sure it was (0..1). */
export type Guess = { label: string; confidence: number };

