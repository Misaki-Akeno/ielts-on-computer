<div align="center">

# IELTS on Computer — Practice

**Local practice for IELTS Listening and Academic Reading on computer.**

Bring your own question papers as JSON. Sit them under exam conditions. Review your answers and estimated band.

[Getting started](#getting-started) · [File format](docs/FORMAT.md) · [Local agent (MCP)](docs/MCP.md) · [What it reproduces](#what-it-reproduces) · [Architecture](#architecture)

![Next.js](https://img.shields.io/badge/Next.js-16-000?logo=nextdotjs&logoColor=white)
![React](https://img.shields.io/badge/React-19-087ea4?logo=react&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-5-3178c6?logo=typescript&logoColor=white)
![Tailwind CSS](https://img.shields.io/badge/Tailwind-4-38bdf8?logo=tailwindcss&logoColor=white)
![License](https://img.shields.io/badge/license-MIT-green)

</div>

---

## Why this exists

Use a local course to practise one question or sit a full timed section. The exam controls
follow the [mainland China test-day guidance](https://www.chinaielts.org/book-ielts/test-day/process-ielts)
and [computer test overview](https://www.chinaielts.org/about-ielts/computer). This independent
practice app uses a simulated candidate and a local sound check. Centre software can vary.

---

## Getting started

Use Node.js 20.9+ and a current desktop browser with the CSS Custom Highlight API.

```bash
npm ci
npm run dev -- --hostname 127.0.0.1
```

Open <http://127.0.0.1:3000>. Keep private test materials on your machine.
Anyone who can reach the server can request files under `public/`, including answer keys.

### Taking a test

1. Select Listening or Reading, a course, a paper and a practice mode.
2. For a full test, confirm the section and adjust Settings. Listening includes a headphone check.
3. Start Test requests fullscreen. The timer starts with the test.
4. Use Help to see the instructions or end a practice test early. After submission, review the answers and save a PDF if needed.

The Reading setup offers a 12-question demo when you have yet to register a Reading course. Its
files are available as examples:

```
public/samples/demo-reading.questions.json
public/samples/demo-reading.answers.json
```

### Course library and single-question practice

Register a folder of your own question and answer JSON pairs once to access it from the Listening
and Reading setup pages.

    npm run library:add -- my-course "My IELTS course" local-data/my-course

Use matching filenames such as test-1-reading.questions.json and test-1-reading.answers.json.
Listening URLs still need to point to available recordings. For example, put your MP3s under
public/local-library/audio/ and use URLs starting with /local-library/audio/.

Start or restart the local server after adding a course. The generated library lives in
public/local-library/ and is ignored by Git. To serve your local library on this machine, run
npm run dev -- --hostname 127.0.0.1.

Choose **Full test** for the timed exam or **Single question** to work through a selected question
without a timer. Single-question practice keeps the passage, shared notes or diagram and relevant
recording. Listening recordings can be paused and replayed in this mode. Multiple-choice questions
with linked answer numbers are practised together.

---

## What it reproduces

| Feature | Behaviour |
| --- | --- |
| Reading | Independently scrolling panes, a draggable divider and alerts at 10 and 5 minutes. Select a statement to expand its TRUE/FALSE or YES/NO options. |
| Listening | One pass through the audio, volume at the top right, playback checkpoints and two minutes for final review |
| Navigation | Select a number under its Part, use the arrows or tick Review to circle the number. Empty gaps show their question number until focused. |
| Timer | Hover for the exact time. Hide covers the test while the clock and any audio continue. Open Help for full screen or early submission. |
| Annotations | Select text and right-click. Highlights and notes are scoped to one passage or question pane. Clear all affects the current pane. |
| Matching | Drag or click to place options. Paragraph and map labels can use a grid. |
| Accessibility | Three contrast modes and text sizes, keyboard focus and reduced motion |

The playback clock follows the recording so a failed load can be retried at the saved position.
The final check uses a wall-clock deadline. Single-question practice is untimed and permits audio replay.

---

## Test files

A test is two JSON files: the paper and the answer key.

```jsonc
// demo-reading.questions.json
{
  "formatVersion": 1,
  "type": "reading",
  "title": "Demo Reading — The Lighthouse Keepers",
  "durationSeconds": 900,
  "parts": [{
    "part": 1,
    "passage": { "title": "The Lighthouse Keepers", "paragraphs": [ … ] },
    "groups": [{
      "type": "tf-ng",
      "instructions": "Do the following statements agree with the information given?",
      "questions": [{ "n": 4, "prompt": "Rock stations were staffed by three keepers…" }]
    }]
  }]
}
```

```jsonc
// demo-reading.answers.json
{
  "formatVersion": 1,
  "answers": {
    "4": "TRUE",
    "7": "Clockwork",
    "12": ["verandas", "verandahs"]   // any one accepted
  }
}
```

The renderer supports six question groups.

| Type | Used for |
| :-- | :-- |
| `mcq` | Multiple choice, one answer |
| `mcq-multi` | "Choose TWO letters, A–E" — one mark per correct selection, in either order |
| `gap` | Sentence, note, table, form and flow-chart completion |
| `tf-ng` | TRUE / FALSE / NOT GIVEN |
| `yn-ng` | YES / NO / NOT GIVEN |
| `matching` | Matching headings, sentence endings, and word banks |

Notes, tables and flow charts are **not** separate types. Any group may carry a `body` whose
`{{7}}` placeholders become inline answer boxes, which keeps one mechanism behind every layout
IELTS uses.

📖 **[Read the full format specification →](docs/FORMAT.md)**

### Answer matching

Marking is deliberately forgiving in the ways IELTS is, and strict in the ways it is not:

- Alternatives via an array, or a spaced slash inside one string (`"verandas / verandahs"`).
  The space matters — `km/h` stays a single answer.
- Case, extra whitespace, trailing punctuation, and curly-versus-straight quotes are ignored.
- Word limits apply to gaps. List accepted article variants and number spellings explicitly in the key.
- Anything accepted only after normalisation is flagged **(accepted)** in the review, so you can
  see where leniency saved you.

---

## Architecture

Next.js App Router pages load the catalog, test files, images and audio from their configured URLs. Scoring runs locally.

```
app/                    Routes: home, setup/[type], test, results
components/
  questions/            One component per group type, plus the {{n}} body renderer
  test/                 Timer, nav bar, options menu, audio runner, passage, notes, split pane
  setup/                Course selection, practice mode, audio preflight
  results/              Score, per-part breakdown, answer review
lib/
  schema.ts             Zod schemas — the single source of truth for the file format
  scoring.ts            Answer normalisation and marking
  bandTables.ts         Indicative raw-score → band conversion
  words.ts              Passage tokeniser and the annotation model
  store.ts              Zustand session state
```

### Development

```bash
npm run lint
npx tsc --noEmit
npm test
npm run build
```

The tests cover the built-in examples and automatically include the local Cambridge 20
papers when installed. They check every question anchor, each single-question selection,
answers, word limits, partial credit, annotations and session recovery.

### Data and persistence

Contrast, text size and split ratio are kept in local storage. The latest paper, key, answers,
notes, playback checkpoint and submission status are kept in the current tab's session storage.
Refreshing the results page reconstructs the score. Starting a new test replaces the previous session.

Use **Copy for agent** on the results page to share a paper ID and your responses with the
[local IELTS MCP server](docs/MCP.md). It can also retrieve questions and passages independently of the website.

---

## Roadmap

- [ ] General Training Reading band table
- [ ] Writing and Speaking modules
- [ ] Import from a local audio file rather than a URL

---

## A note on question papers

No copyrighted test material ships with this repository. The bundled samples are original content
written for this project, and exist to demonstrate the file format.

Cambridge IELTS papers and similar published material are copyrighted by their publishers. Convert
your own copies for personal study if you wish, but please do not redistribute them.

---

## License

[MIT](LICENSE) © Asrafuzzaman Khan Nahin

The IELTS trademark is the property of the British Council, IDP: IELTS Australia and Cambridge
University Press & Assessment. This project is unofficial and unaffiliated.
