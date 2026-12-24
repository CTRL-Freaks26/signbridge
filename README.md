# SignBridge

Open-source, in-browser bridge between sign language and text/speech. Hand tracking runs
locally with MediaPipe; recognition is a tiny KNN classifier you train yourself. Gemma
can turn the recognised letters into a sentence you can read.

![SignBridge demo](docs/demo.gif)

The image above is a placeholder. Record a short GIF of both directions and save it as
`docs/demo.gif` before a public demo.

License: MIT.

## Features

- **Sign → Text/Speech.** The camera recognises signs you have trained. **Fix spelling** asks Gemma to fix spacing and spelling. **Speak** reads the sentence aloud with the browser's text-to-speech, and the full-screen button shows it large, also turned around for someone sitting opposite.
- **ASL letters from the start.** Sign to text reads A to Z without teaching (`src/lib/aslReader.ts`, which names the data it learned from). On photos from sources it had never seen, about 9 of 10 letters it typed were right; when unsure it waits. Signs you teach come first, and the letters can be turned off.
- **The signer copies you.** While you sign or teach, the avatar repeats your movement like a mirror, so you see what the camera sees. On large screens you, the signer and the text stand side by side, and she waits there until the camera is on; on phones press **Show signer copying me** (a large first download).
- **Speech → Sign.** Type text or dictate it; a 3D avatar performs recorded ASL or USL signs, and fingerspells every other word (see below).
- **Learn.** The signer shows a sign, you copy it, and the camera says which finger to change until you have it. **Test me** asks the same signs from memory. It teaches every recorded USL or ASL word, and the ASL letters. For J and Z it follows the fingertip that draws them (`src/lib/moveCheck.ts`). Words cannot be checked yet: you compare for yourself.
- **Reset.** Puts the demo back to a first visit: deletes everything saved in this browser, after asking and offering a copy.
- **Fails open.** If the server has no API key, the route is not running, the model errors, or the call takes longer than 10 seconds, a local spacing and sentence-case formatter is used instead, so the app never blocks.

## Tech stack

- React, TypeScript, and Vite
- MediaPipe hand landmarks and a small in-browser KNN classifier
- Google Generative Language API (`generateContent`) for Gemma
- Vercel for static hosting of the Vite build, plus one serverless function (`api/gemma.ts`) that holds the Gemma key

## Design

- One colour per screen, from the Deaf flag: yellow to sign, turquoise for the signer, navy for the
  recorder. A screen sets `--field` and `--ink` in `src/index.css`; buttons and bars follow.
- `src/components/ui/Hand.tsx` is the logo and every loader: it counts progress on its fingers, with
  the ASL shapes for 1 to 5. Give it a `value` when the progress is known.
- Text is set in Atkinson Hyperlegible Next, served with the app.
- A switch chooses the direction (`#sign`, `#speech`); the recorder is `#record`. The menu is at the
  bottom on phones and at the top from 1000 px.

## Setup

Requires Node 20+ and [pnpm](https://pnpm.io).

```bash
pnpm install
pnpm dev        # http://localhost:5173 (camera needs localhost or https)
pnpm build      # type-check + production build
```

`pnpm dev` runs without Gemma: **Fix spelling** uses the local formatter. To try Gemma locally,
run the app with the server route through the Vercel CLI:

```bash
cp .env.example .env   # then put a key in .env; never commit that file
vercel dev
```

```bash
GEMMA_API_KEY=your-key
GEMMA_MODEL=gemma-4-26b-a4b-it
```

The key is read only by the serverless function in `api/gemma.ts`, never by the browser. Do not
give it a `VITE_` prefix: Vite puts every `VITE_` value into the public JavaScript.

The browser calls `POST /api/gemma` with `{ "task": "clean" | "simplify", "text": "..." }`. The
route checks the input (JSON only, text up to 2,000 characters, body up to 8 KB), adds the prompt on
the server, and calls
`https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent`.

The default model id is `gemma-4-26b-a4b-it` (`gemma-4-31b-it` is also available). If Google
responds that the model is retired, set `GEMMA_MODEL` to a current Gemma id on the same API.

`simplifyForSign()` in `src/lib/gemma.ts` rewrites a transcript into short sentences.
The speech-to-sign panel can call it when that work lands.

Offline use: `public/hand_landmarker.task` is committed to the repo, so the model loads from
your own server. The MediaPipe **wasm** runtime still comes from the jsdelivr CDN on first load
(the browser then caches it). If the model file is ever missing, download it with:

```bash
curl -L -o public/hand_landmarker.task \
  https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task
```

## How to train signs

1. Start the app and press **Turn on camera**.
2. Press **Teach a sign** (later: **Teach**), type a label (e.g. `A`) and press **Record**.
3. After a 1.5 s "get ready" pause, hold the sign steady in view. About 30 frames are captured
   over roughly one second.
4. Repeat 2-3 times per sign, moving your hand slightly (closer, further, small tilts) for a
   sturdier model. Samples add up under the same label.
5. Press **Done** and sign normally. The ring around the letter fills while you hold a sign: when a sign is held for ~10 frames with >60% confidence, its label is added
   to the transcript. To type a double letter ("LL"), take your hand out of view or show a
   different sign in between.
6. Press **Fix spelling** to turn the transcript into a sentence.

Up to **two hands** are tracked. Train a sign with the same hands in view that you will use when
signing: a one-handed sign is recorded with one hand visible, a two-handed sign with both (their
relative position is part of the sign). The camera preview is mirrored for comfort, but features
are computed on the unmirrored image.

## Speech to sign

Type a sentence and press **Sign it**, or press the microphone and speak. A 3D avatar signs it, and
the word and letter being signed are highlighted in the sentence below; press a word to play from
there. This does not infer meaning, fix recognition mistakes, or translate English grammar into ASL
grammar.

### The signing avatar

- `src/lib/avatar/aslPoses.ts`: hand shapes for A-Z and 0-9 as joint angles. J and Z also have a movement.
  **A fluent signer still needs to review these.** Fix a letter by editing its numbers.
- `src/lib/avatar/signer.ts`: moves the arm and hand between shapes. It knows no language, so another
  one (such as Ugandan Sign Language) is a new pose file.
- `public/avatar/signer.vrm`: the character, with its own licence (see `public/avatar/README.md`).
- `src/lib/avatar/company.ts`: what the signer does while waiting: looking around, waving, listening, and
  reacting to touches. New gestures must not look like signs.
- The 3D code and the 11 MB character load when **Speech to sign** is first opened. The
  picture is only made less sharp when that really makes it smoother; without WebGL the highlighted letters still work.

### Learning

- `src/lib/handCheck.ts`: compares a hand with how each letter looks to the camera and picks one thing to change.
  `src/lib/handReadings.ts` holds those readings, worked out from about 1,900 real hands
  ([asl-now](https://huggingface.co/datasets/sid220/asl-now-fingerspelling), MIT). On hands kept apart for testing, a right
  letter passed in about 9 of 10 single pictures and a wrong one in about 1 of 60. M, N, S, T and A look alike to a camera.
- `src/lib/lessons.ts`: the lessons and the sentence that explains each letter. **A fluent signer still needs to review them.**

### Recording real signs

Open **Record a sign** (`#record`), choose ASL or USL, type the word and perform it, or pick a video
file. The avatar plays it back so you can keep or redo it. Kept signs work at once in that browser;
to ship one with the app, download it and run `pnpm add-signs <file>` (see `src/signs/README.md`).

While you practise, the avatar copies you live like a mirror, and badges show whether the camera
sees your shoulders and each hand. The recording itself is read more carefully:
tracking runs after filming, frame by frame, so a slow laptop gives the same quality and only takes
longer. The video never leaves the browser and is not saved. Word order stays English.

Facial expression and head movement are recorded too, because they are grammar in sign languages:
eyebrows, eyelids, mouth, and turning, nodding or tilting the head, all measured from the signer's
own neutral face. Parts covered by a hand are ignored. Signs recorded before this still work, with
a calm face. Not captured: gaze, tongue, cheeks and shoulder movement.

In a sentence, recorded signs flow into each other: the raising and lowering of the hands between
two signs is left out, and the avatar carries its speed from one sign into the next
(`src/lib/avatar/sentence.ts`).

### Sharing a dataset

- **Export** downloads `samples.json`; **Import** merges a file into your data.
- To ship a dataset with the app, put the file at `public/samples.json`. It is loaded on first run
  only (when localStorage has no saved samples). Samples are otherwise persisted in localStorage.

### Tuning

Constants live at the top of `src/hooks/useSignRecognizer.ts` (stability frames, confidence) and
`src/lib/knn.ts` (`K`, `UNKNOWN_DISTANCE`: raise it if known signs show as "—").

## Folder ownership

To avoid merge conflicts, only edit files you own. Change `src/types.ts` by team agreement.
`src/index.css` and `src/main.tsx` are shared; shell-only styles go in `src/App.css`.

| Path                                 | Owner        | Notes                                      |
| ------------------------------------ | ------------ | ------------------------------------------ |
| `src/types.ts`                       | Sign engine  | Shared contracts                           |
| `src/lib/normalize.ts`               | Sign engine  | Landmark normalization                     |
| `src/lib/knn.ts`                     | Sign engine  | KNN classifier                             |
| `src/lib/handLandmarker.ts`          | Sign engine  | MediaPipe setup                            |
| `src/hooks/useSignRecognizer.ts`     | Sign engine  | Main hook                                  |
| `src/components/SignToText.tsx`      | Sign engine  | Camera + training UI                       |
| `src/components/SpeechToSign.tsx`    | Teammate B   | Speech recognition and ASL letter cards    |
| `src/components/SignAvatar.tsx`, `src/components/SignRecorder.tsx`, `src/lib/avatar/`, `src/signs/` | Sign engine | 3D avatar and recorded signs |
| `src/components/SpeakButton.tsx`     | Teammate B   | Text-to-speech button                      |
| `src/lib/gemma.ts`, `api/gemma.ts`   | Teammate C   | `cleanTranscript` (Gemma + local fallback) and `simplifyForSign`; server route that holds the key |
| `src/App.tsx`, `src/App.css`         | Teammate C   | Header, tabs, cleanup panel, speak         |
| `README.md`, `CONTRIBUTING.md`, `.env.example`, `vercel.json` | Teammate C | Docs and deploy config          |
| `src/index.css`, `src/main.tsx`      | Shared       | Coordinate before editing                  |

## Contracts

```ts
type Landmark = { x: number; y: number; z: number };
type Sample = { label: string; features: number[] }; // 129 numbers: left 63 + right 63 + wrist offset 3
type Prediction = { label: string; confidence: number };
// <SignToText onText={(text: string) => void} />
// cleanTranscript(raw: string): Promise<string>
// simplifyForSign(text: string): Promise<string>
// <SpeechToSign /> (default export, no props)
```

## Roadmap

- More signs, including everyday phrases rather than only the alphabet.
- Sentence-level recognition, so a whole sign sentence is read instead of one letter at a time.
- Sign languages used locally, with the cleanup prompts translated to match.

## Deploy on Vercel

`vercel.json` builds with `pnpm build`, publishes `dist`, and rewrites unknown paths (except
`/api/`) to `index.html` so a refresh still loads the app.

1. Push this repository to GitHub.
2. Sign in at [vercel.com](https://vercel.com) and choose **Add New → Project**.
3. Import the repository. Vercel should detect pnpm from `pnpm-lock.yaml`.
4. Framework preset: **Vite**. Build command: `pnpm build`. Output directory: `dist`.
5. Add environment variables before the first deploy (no `VITE_` prefix, so they stay on the server):
   - `GEMMA_API_KEY` — the Gemma key. Only `api/gemma.ts` reads it.
   - `GEMMA_MODEL` — optional. Defaults to `gemma-4-26b-a4b-it` if unset.
6. Click **Deploy**. Open the production URL, train or type a short transcript, and press **Fix spelling**.
7. If an older deploy had `VITE_GEMMA_API_KEY`, delete that variable and rotate the key: it was public.

Command-line deploy:

```bash
npm install -g vercel
vercel login
vercel env add GEMMA_API_KEY
vercel env add GEMMA_MODEL
vercel
vercel --prod
```

`vercel` publishes a preview URL. `vercel --prod` updates production.
