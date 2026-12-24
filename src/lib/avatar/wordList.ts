import { signKey } from "./signLibrary";

/**
 * The words to record, in the order the recorder offers them. Everyday words first, so the
 * signer can make sentences early ("I want water", "you need doctor?"), then by subject.
 * These are English names for signs; the signs themselves differ per language.
 */
export const WORD_GROUPS: Array<{ name: string; words: string[] }> = [
  {
    name: "First words",
    words: [
      "I", "you", "want", "need", "have", "eat", "drink", "water", "food", "home",
      "go", "come", "help", "please", "thank you", "sorry", "yes", "no", "hello", "goodbye",
      "what", "where", "who", "name", "good", "bad", "sick", "doctor", "school", "friend",
    ],
  },
  {
    name: "Questions",
    words: ["when", "why", "how", "which", "how much", "how many", "how are you", "can", "understand", "know"],
  },
  {
    name: "People and family",
    words: [
      "me", "he", "she", "we", "they", "my", "your", "family", "mother", "father",
      "sister", "brother", "baby", "child", "son", "daughter", "grandmother", "grandfather", "aunt", "uncle",
      "cousin", "husband", "wife", "boy", "girl", "man", "woman", "people", "teacher", "student",
      "neighbour", "deaf", "hearing", "interpreter",
    ],
  },
  {
    name: "Feelings",
    words: [
      "love", "like", "happy", "sad", "angry", "afraid", "tired", "hungry", "thirsty", "bored",
      "excited", "worried", "surprised", "proud", "calm", "lonely", "fine", "okay", "feel", "hurt",
    ],
  },
  {
    name: "Actions",
    words: [
      "do", "make", "give", "take", "get", "bring", "buy", "sell", "pay", "work",
      "play", "learn", "teach", "read", "write", "sign", "see", "look", "watch", "listen",
      "talk", "say", "tell", "ask", "answer", "think", "remember", "forget", "wait", "stop",
      "start", "finish", "open", "close", "sit", "stand", "walk", "run", "sleep", "wake up",
      "wash", "cook", "clean", "call", "meet", "visit", "live", "die", "try", "use",
      "find", "lose", "carry", "drive", "travel", "change",
    ],
  },
  {
    name: "Time",
    words: [
      "now", "today", "tomorrow", "yesterday", "morning", "afternoon", "evening", "night", "day", "week",
      "month", "year", "time", "hour", "minute", "later", "before", "after", "always", "never",
      "sometimes", "again", "early", "late", "soon", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday",
      "Saturday", "Sunday", "birthday", "holiday", "Christmas",
    ],
  },
  {
    name: "Food and drink",
    words: [
      "breakfast", "lunch", "dinner", "bread", "rice", "meat", "chicken", "fish", "egg", "milk",
      "tea", "coffee", "juice", "fruit", "banana", "orange", "mango", "apple", "vegetables", "beans",
      "potato", "matooke", "posho", "sugar", "salt", "soup", "cake", "sweet",
    ],
  },
  {
    name: "Places",
    words: [
      "house", "room", "kitchen", "toilet", "bathroom", "church", "mosque", "hospital", "clinic", "market",
      "shop", "bank", "office", "town", "city", "village", "country", "road", "street", "bus",
      "taxi", "car", "boda boda", "Uganda", "Kampala", "here", "there", "near", "far", "inside",
      "outside",
    ],
  },
  {
    name: "Health",
    words: [
      "pain", "headache", "fever", "cough", "medicine", "nurse", "emergency", "blood", "head", "stomach",
      "tooth", "eye", "ear", "hand", "arm", "leg", "back", "better", "worse", "healthy",
      "pregnant", "injection", "test", "allergy", "danger",
    ],
  },
  {
    name: "School",
    words: [
      "class", "lesson", "book", "pen", "paper", "homework", "exam", "question", "word", "letter",
      "number", "alphabet", "language", "English", "Luganda", "computer", "phone", "university", "study", "practice",
    ],
  },
  {
    name: "Money and work",
    words: [
      "money", "shilling", "price", "cheap", "expensive", "free", "job", "boss", "business", "salary",
      "rent", "save", "borrow", "lend", "owe", "receipt", "mobile money",
    ],
  },
  {
    name: "Describing",
    words: [
      "big", "small", "long", "short", "hot", "cold", "new", "old", "young", "fast",
      "slow", "easy", "hard", "beautiful", "quiet", "dirty", "full", "empty", "right", "wrong",
      "same", "different", "important", "more", "less", "many", "few", "all", "some", "very",
    ],
  },
  {
    name: "Colours and numbers",
    words: [
      "colour", "red", "blue", "green", "yellow", "black", "white", "brown", "one", "two",
      "three", "four", "five", "six", "seven", "eight", "nine", "ten", "hundred", "thousand",
    ],
  },
  {
    name: "Around us",
    words: [
      "weather", "rain", "sun", "wind", "cloud", "tree", "animal", "dog", "cat", "cow",
      "goat", "bird", "light", "fire", "music", "game", "football", "television", "news", "picture",
    ],
  },
  {
    name: "Everyday phrases",
    words: [
      "excuse me", "welcome", "good morning", "good night", "nice to meet you", "see you later",
      "I love you", "no problem", "congratulations", "well done", "be careful", "slow down",
      "I don't understand", "again please", "what is your name", "where is the toilet",
    ],
  },
];

/** Every word once, in order. */
export const WORD_LIST: string[] = (() => {
  const seen = new Set<string>();
  return WORD_GROUPS.flatMap((g) => g.words).filter((w) => {
    const key = signKey(w);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
})();

/** The first word after `current` that has no sign yet, starting over at the end; null when done. */
export function nextWord(current: string, recorded: ReadonlySet<string>): string | null {
  const from = WORD_LIST.findIndex((w) => signKey(w) === signKey(current)) + 1;
  const inOrder = [...WORD_LIST.slice(from), ...WORD_LIST.slice(0, from)];
  return inOrder.find((w) => !recorded.has(signKey(w))) ?? null;
}
