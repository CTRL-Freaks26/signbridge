/** What the Learn screen teaches: ASL letters, and every recorded word of a language. */
import { ASL_READINGS } from "./handReadings";
import { findSigns, type SignLanguage } from "./avatar/signLibrary";
import type { SignClip } from "./avatar/signClip";

export type Lesson = { name: string } & (
  | { kind: "letter"; tip: string; /** The camera can tell if it is right. */ checked: boolean }
  | { kind: "word"; load: () => Promise<SignClip> }
);

export type CourseId = "usl" | "asl-letters" | "asl";
export type Course = { id: CourseId; title: string; lessons: Lesson[] };

/** How to make each letter, in one sentence. A fluent signer still needs to review these. */
const LETTERS: Record<string, string> = {
  A: "Make a fist with your thumb straight up along its side.",
  B: "Hold four fingers up, straight and together, with your thumb across your palm.",
  C: "Curve your hand as if it holds a cup.",
  D: "Point your index finger up and touch your thumb with the other fingertips.",
  E: "Fold your fingertips down onto your thumb.",
  F: "Touch your thumb with your index finger and hold the other three up.",
  G: "Point your index finger to the side, with your thumb next to it.",
  H: "Point your index and middle fingers to the side, together.",
  I: "Make a fist and hold up your little finger.",
  J: "Hold up your little finger, then draw a J with it: down, then curve inwards and up.",
  K: "Hold up your index finger, middle finger forward, with your thumb between them.",
  L: "Point your index finger up and your thumb out.",
  M: "Fold three fingers over your thumb.",
  N: "Fold two fingers over your thumb.",
  O: "Bring all your fingertips to your thumb to make a round O.",
  P: "Make a K, then tip your hand down.",
  Q: "Make a G, then point it down.",
  R: "Hold up your index and middle fingers, crossed.",
  S: "Make a fist with your thumb across the front.",
  T: "Make a fist with your thumb between your index and middle fingers.",
  U: "Hold up your index and middle fingers, together.",
  V: "Hold up your index and middle fingers, apart.",
  W: "Hold up three fingers, apart.",
  X: "Make a fist and bend your index finger into a hook.",
  Y: "Hold out your thumb and little finger.",
  Z: "Hold up your index finger, then draw a Z in the air.",
};

const words = async (language: SignLanguage): Promise<Lesson[]> =>
  [...(await findSigns(language))]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, load]) => ({ kind: "word", name, load }));

export async function loadCourses(): Promise<Course[]> {
  const [usl, asl] = await Promise.all([words("usl"), words("asl")]);
  const letters = Object.entries(LETTERS).map(
    ([name, tip]): Lesson => ({ kind: "letter", name, tip, checked: name in ASL_READINGS }),
  );
  const courses: Course[] = [
    { id: "usl", title: "USL words", lessons: usl },
    { id: "asl-letters", title: "ASL letters", lessons: letters },
  ];
  if (asl.length > 0) courses.push({ id: "asl", title: "ASL words", lessons: asl });
  return courses;
}

// ---- What this person has learned, kept in this browser ----

const LEARNED_KEY = "signbridge.learned";
export const lessonKey = (course: CourseId, lesson: Lesson) => `${course}:${lesson.name}`;

export function readLearned(): Set<string> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(LEARNED_KEY) ?? "[]");
    return new Set(Array.isArray(saved) ? saved.filter((k) => typeof k === "string") : []);
  } catch {
    return new Set();
  }
}
export function saveLearned(learned: Set<string>): void {
  try {
    localStorage.setItem(LEARNED_KEY, JSON.stringify([...learned]));
  } catch {
    /* storage can be blocked; progress then lasts until the page closes */
  }
}

export function shuffled<T>(list: T[]): T[] {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}
