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
- **Hard letters.** Flag the letters the camera gets wrong for you: in Sign to text under Hard letters (press **Flag letters**, then the letters), or with **Flag as hard** in Learn. Flags stay in this browser (`src/lib/hardLetters.ts`). For a flagged letter, a sure match with your own taught samples always comes before the built-in reader, so teaching it two or three times fixes it for your hand. Learn's **Practise hard letters** tests just those.
- **Whole signs.** Every word recorded in the recorder (ASL or USL) is read in Sign to text as a whole sign: sign it, lower your hands, and the closest recording wins if it scores 80 or more and clearly beats the next word (`src/lib/signSpotter.ts`, built on the Learn word check). It replaces the stray letters typed meanwhile; a try that typed more than two letters is left to the letters. Nothing is trained, so a word is known as soon as it is recorded; turn the camera off and on to pick up new recordings. It can be turned off under Recorded words.
- **ASL letters from the start.** Sign to text reads A to Z without teaching (`src/lib/aslReader.ts`, which names the data it learned from). On photos from sources it had never seen, about 9 of 10 letters it typed were right; when unsure it waits. Signs you teach come first, and the letters can be turned off.
- **The signer copies you.** While you sign or teach, the avatar repeats your movement like a mirror, so you see what the camera sees. On large screens you, the signer and the text stand side by side, and she waits there until the camera is on; on phones press **Show signer copying me** (a large first download).
- **Speech → Sign.** Type text or dictate it; a 3D avatar performs recorded ASL or USL signs, and fingerspells every other word (see below).
- **Learn.** The signer shows a sign, you copy it, and the camera says which finger to change until you have it. **Test me** asks the same signs from memory. It teaches every recorded USL or ASL word, and the ASL letters. For J and Z it follows the fingertip that draws them (`src/lib/moveCheck.ts`). Recorded words are checked too: sign the word, lower your hands, and the camera gives a score out of 100 (`src/lib/wordCheck.ts`). With your shoulders in view it also checks where on your body you sign, and says to sign higher or lower (`src/lib/shoulderReader.ts`, the recorder's body model, read a few times a second). A tutor talks to you after each try (`src/lib/tutor.ts`). The phone works out the one change that matters most (which finger to bend or open, a bigger or smaller movement, or higher or lower), and Gemma puts it in fresh, encouraging words each time, knowing how many tries you have had (the server's `coach` job). If Gemma has not answered within 9 seconds, the tutor says its own line instead. The line also shows in the Tutor box under the score, whose **Voice on** button turns the speaking off. It keeps to one voice: with the natural voice chosen and working, it waits for it, however long a new phrase takes, and a tip that comes meanwhile waits its turn (only the newest). If the natural voice can't be reached, this device's voice speaks for a minute before the natural voice is tried again. The first tap on the Learn screen lets phones (iPhones especially) speak later tips.
- **Reset.** Puts the demo back to a first visit: deletes everything saved in this browser, after asking and offering a copy.
- **Fails open.** If the server has no API key, is not running, the model errors, or the call takes longer than 10 seconds, a local spacing and sentence-case formatter is used instead, so the app never blocks.

## Tech stack

- React, TypeScript, and Vite
- MediaPipe hand landmarks and a small in-browser KNN classifier
- Google Generative Language API (`generateContent`) for Gemma
- A small NestJS server (`server/`) that holds the Gemma key; the site itself is static files
- Dokploy hosting for both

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
pnpm test       # tests in test/ (the ASL reader on look-alike letters)
```

`pnpm dev` runs without Gemma: **Fix spelling** uses the local formatter.

### The Gemma server

The Gemma key lives only in `server/`, a small NestJS app. The browser never sees it.

```bash
cd server
pnpm install
cp .env.example .env   # put the key in .env; never commit that file
pnpm build && GEMMA_API_KEY=your-key pnpm start   # http://localhost:3000
pnpm test
```

- `POST /api/gemma` with `{ "task": "clean" | "simplify" | "sign", "text": "...", "signs": [...] }` answers
  `{ "text": "..." }`. `signs` (only for `sign`) lists the signs the avatar knows: at most 500 words or short
  phrases of up to 40 characters. `unsure` (only for `clean`) lists letters the camera was unsure about: at
  most 100 entries of `{ "at": position from 1, "options": [{ "letter": "N", "score": 0.52 }, ...] }` with up
  to 3 options each.
  It accepts JSON only, text up to 2,000 characters and bodies up to 16 KB, keeps the prompts on the
  server, and gives up on Gemma after 9 s. Only the site's own addresses may call it from a browser
  (`ALLOWED_ORIGINS`).
- `POST /api/tts` with `{ "text": "...", "language": "en-US" | "en-GB" | "sw", "rate": 0.5 to 2 }` answers MP3
  audio from Kokoro, an open-source voice on our own Dokploy server (`KOKORO_URL`, Kokoro-FastAPI's
  `/v1/audio/speech`). Kokoro is reached only on Dokploy's internal network and needs no public domain.
  Text already spoken is served from memory. At most two voices are made at once and each address may ask
  20 times a minute; text up to 500 characters. Swahili has no Kokoro voice yet, so it answers 503. The
  Speak button falls back to the device's own voice on any failure. `GET /api/tts` answers
  `{ "available": true }` unless `KOKORO_URL` is `off`.
- `GET /health` answers `{ "status": "ok" }`.
- Settings: `GEMMA_API_KEY` (required, server only, never with a `VITE_` prefix), `GEMMA_MODEL`
  (optional, default `gemma-4-26b-a4b-it`; `gemma-4-31b-it` is also available), `GEMMA_FALLBACK_MODEL`
  (optional, comma-separated backups tried in order when the main model is overloaded or slow; default
  `gemini-flash-lite-latest,gemini-2.5-flash-lite`; the main model gets 5 seconds first, `GEMMA_FIRST_TIMEOUT_MS`; `off` turns them off; the server logs the Gemma and
  Flash-Lite models the key can use when it starts and skips names the key does not have), `ALLOWED_ORIGINS`
  and `PORT` (optional). For the natural voice: `KOKORO_URL` (Kokoro's internal address; default
  `http://signbridge-kokorotts-28ovc1-kokoro-tts-1:8880`, the Kokoro app in our Dokploy project; `off` turns it off), and optional `KOKORO_VOICE` (default `af_heart`) and
  `KOKORO_VOICE_GB` (default `bf_emma`).
- The site calls `VITE_GEMMA_API_URL` if it was set when the site was built, otherwise `/api/gemma`
  on its own address. To try both locally, run the server and start the site with
  `VITE_GEMMA_API_URL=http://localhost:3000/api/gemma pnpm dev`.

### Deploy on Dokploy

The site is a static Railpack build of the repository root. The server is a second app:

1. In the SignBridge project, add an **Application** from this repository, branch `main`.
2. Build type **Dockerfile**, build path `server`, Dockerfile `Dockerfile`.
3. Environment: `GEMMA_API_KEY=<your key>`. Deploy.
4. Domain: the site's own host (for example `signteest.bricedev.online`) with path `/api`,
   container port `3000`. The site then reaches the server at `/api/gemma` with no other change.
   Or give the server its own host and set `VITE_GEMMA_API_URL` on the site app, then redeploy it.

`simplifyForSign()` in `src/lib/gemma.ts` rewrites a transcript into short sentences.
`toSignOrder()` rewrites a sentence into sign order, preferring the signs the avatar knows (see **Speech to sign**).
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
6. Press **Fix spelling** to turn the transcript into a sentence. For every letter it typed, the camera keeps
   its top three guesses over the whole hold. Letters it was unsure about, or where a look-alike came close
   (M, N, S, T and A), go to Gemma with those guesses, so it can pick the real word. If Gemma is not
   reachable, the local formatter is used as before.

Up to **two hands** are tracked. Train a sign with the same hands in view that you will use when
signing: a one-handed sign is recorded with one hand visible, a two-handed sign with both (their
relative position is part of the sign). The camera preview is mirrored for comfort, but features
are computed on the unmirrored image.

## Speech to sign

Type a sentence and press **Sign it**, or press the microphone and speak. A 3D avatar signs it, and
the word and letter being signed are highlighted in the sentence below; press a word to play from
there.

The avatar starts at once with your words as typed. Meanwhile Gemma rewrites the sentence into the word
order of a sign language (time first, no "the" or "is", question words last), preferring the signs the
avatar knows in the chosen language, so less is fingerspelled. If that version arrives before the
avatar is past the first sign, it takes over; otherwise it replaces the sentence when playback ends.
**Use my words** and **Use sign order** switch between the two. Without the Gemma server, your words are
signed as typed. A fluent signer still needs to judge the word order Gemma picks.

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
- `src/lib/wordCheck.ts`: checks a whole word. It compares your hand shape and the path and direction of your hands with
  the signer's recording, lined up with dynamic time warping so speed does not matter, and accepts the word made with
  either hand leading. 70 or more counts. Both shape and movement must match. The limits are estimates: tune
  `PASS_SCORE` and the `*_APART` constants on real signers.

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
| `src/lib/gemma.ts`, `server/`        | Teammate C   | `cleanTranscript` (Gemma + local fallback) and `simplifyForSign`; the NestJS server that holds the key |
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

- A trained model for whole signs. Today's reader compares with recordings, which needs no data but only knows recorded words. A small sequence model over MediaPipe points, trained on a large public set such as Google's isolated-sign dataset on Kaggle (about 54 GB, needs a Kaggle account and agreeing to its rules) on a machine with a GPU, could read many more signs, run in the browser with TensorFlow.js or ONNX Runtime Web.

- More signs, including everyday phrases rather than only the alphabet.
- Sentence-level recognition, so a whole sign sentence is read instead of one letter at a time.
- Sign languages used locally, with the cleanup prompts translated to match.

## Deploy on Vercel

`vercel.json` builds with `pnpm build`, publishes `dist`, and rewrites unknown paths to
`index.html` so a refresh still loads the app.

1. Push this repository to GitHub.
2. Sign in at [vercel.com](https://vercel.com) and choose **Add New → Project**.
3. Import the repository. Vercel should detect pnpm from `pnpm-lock.yaml`.
4. Framework preset: **Vite**. Build command: `pnpm build`. Output directory: `dist`.
5. Optional: set `VITE_GEMMA_API_URL` to the Gemma server's address (see **The Gemma server**).
   The Gemma key never goes on Vercel.
6. Click **Deploy**. Open the production URL, train or type a short transcript, and press **Fix spelling**.
7. If an older deploy had `VITE_GEMMA_API_KEY`, delete that variable and rotate the key: it was public.

The live site runs on Dokploy (see above); these Vercel steps are kept for forks.

Command-line deploy:

```bash
npm install -g vercel
vercel login
vercel env add VITE_GEMMA_API_URL
vercel
vercel --prod
```

`vercel` publishes a preview URL. `vercel --prod` updates production.
