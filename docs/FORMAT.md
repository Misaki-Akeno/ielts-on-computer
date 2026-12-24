# Test file format (v1)

Every test is **two JSON files**:

| File | Contains |
| --- | --- |
| `<name>.questions.json` | The test itself — passages, questions, timing, audio |
| `<name>.answers.json` | The answer key, keyed by question number |

Both are validated when you load them. Errors block the start; warnings don't.

Two worked examples live in [`public/samples/`](../public/samples):

- `demo-reading.*` — a runnable 12-question Reading test
- `demo-listening.*` — a Listening skeleton showing the `audio` array and form/table completion
  (replace the placeholder URLs with your own recordings before running it)

Copy whichever is closer to what you're transcribing and edit it.

---

## Questions file

```jsonc
{
  "formatVersion": 1,
  "type": "listening",              // "listening" | "reading"
  "module": "academic",             // optional: "academic" (default) | "general" (General Training)
  "title": "Demo Listening — Format Template",
  "durationSeconds": 2040,          // reading deadline in seconds, nominal duration for listening
  "instructions": "…",              // optional — shown before the test and in Help
  "audio": [                        // listening only
    { "part": 1, "url": "https://…/part1.mp3" },
    { "part": 2, "url": "https://…/part2.mp3" }
  ],
  "parts": [ … ]
}
```

### `audio` (Listening only)

Supply one recording for the entire paper or one track per part in order. Use local URLs under
`public/` or accessible HTTP(S) URLs. Setup checks playability and duration. An optional
`endSeconds` on a track stops playback at the specified time, useful for ending a paper-based
recording before the transfer instructions. The exam clock follows actual playback and gives
120 seconds of final review after the last track.

### `parts`

```jsonc
{
  "part": 1,
  "heading": "Part 1",                       // optional
  "instructions": "Listen and answer questions 1–10.",   // optional, shown in the box at the top
  "passage": { … },                          // reading only — required for reading
  "transcript": [                            // listening only — optional, shown only in post-exam review
    { "speaker": "OFFICER", "text": "Good morning. What can I do for you?" },
    { "text": "Monologue paragraph without a speaker label." }
  ],
  "groups": [ … ]
}
```

### `passage` (Reading only)

```jsonc
{
  "title": "The Lighthouse Keepers",
  "subtitle": "For three centuries a scattered profession kept the coastlines lit.",
  "paragraphs": [
    { "text": "The job of the lighthouse keeper was, for most of its history…" },
    { "heading": "How to claim", "text": "You'll need an MA1 claim form…" },      // optional subheading (common in GT)
    { "label": "A", "heading": "Esy Rice Cooker", "text": "This has a 1.8 litre pot…" }
  ]
}
```

Include `label` only when the questions refer to paragraphs or items by letter (matching headings / GT reviews). Include `heading` when a paragraph or lettered item has a bold subheading (see [General Training Import SOP](./GT_IMPORT_SOP.md)). Highlighting and notes work across the whole passage, including across paragraph boundaries.

---

## Question groups

Six group types cover every IELTS question format. Each group carries its own `instructions`, and any group may add an `intro` (a line of bold text above the questions) or a `body` (see [Bodies](#bodies)).

A group can show a diagram or map with `"image": { "src": "/maps/site.png", "alt": "Site map", "width": 900, "height": 700 }`.
Use a file served by the app from `public/` and give its actual dimensions.

### `mcq` — multiple choice, one answer

Options are auto-lettered **A, B, C, D…** in array order. The answer key uses the letter.

```jsonc
{
  "type": "mcq",
  "instructions": "Choose the correct letter, A, B or C.",
  "questions": [
    {
      "n": 1,
      "prompt": "Where does the caller want to travel?",
      "options": ["the coast", "the mountains", "the lakes"]
    }
  ]
}
```

### `mcq-multi` — "Choose TWO letters, A–E"

One prompt, one option bank, several answers. `range` is the **inclusive span of question numbers** the group consumes, and its length must equal `pick`.

```jsonc
{
  "type": "mcq-multi",
  "instructions": "Choose TWO letters, A–E.",
  "prompt": "Which TWO reasons does the writer give for retaining human keepers?",
  "options": ["They cost less", "They can supply weather reports", "…"],
  "pick": 2,
  "range": [11, 12]
}
```

Each distinct correct selection earns one mark in any order. A selection fills one numbered slot.

### `gap` — short written answers

Two shapes. Either give each question its own `prompt`:

```jsonc
{
  "type": "gap",
  "instructions": "Complete the sentences below.",
  "limit": "NO MORE THAN THREE WORDS",
  "questions": [
    { "n": 9, "prompt": "The relief boat was delayed by __________" }
  ]
}
```

…or place `{{n}}` placeholders inside a `body`, and list the numbers with no prompt:

```jsonc
{
  "type": "gap",
  "instructions": "Complete the table below.",
  "limit": "NO MORE THAN THREE WORDS OR A NUMBER",
  "body": {
    "kind": "table",
    "headers": ["Field", "Detail"],
    "rows": [
      ["Surname", "{{3}}"],
      ["Reference number", "{{4}}"]
    ]
  },
  "questions": [{ "n": 3 }, { "n": 4 }]
}
```

Use standard limits such as `ONE WORD ONLY`, `NO MORE THAN THREE WORDS OR A NUMBER` and `ONE WORD AND/OR A NUMBER`. Hyphenated words count once. For a number written in words, supply the numeric form and accepted spellings together.

### `tf-ng` and `yn-ng`

No options needed — the three buttons are fixed. Use `tf-ng` for TRUE / FALSE / NOT GIVEN (facts) and `yn-ng` for YES / NO / NOT GIVEN (the writer's claims).

```jsonc
{
  "type": "tf-ng",
  "instructions": "Do the following statements agree with the information given?\n\nTRUE if…",
  "questions": [
    { "n": 4, "prompt": "Rock stations were staffed by three keepers after an earlier death." }
  ]
}
```

Answer key values are the words: `"TRUE"`, `"FALSE"`, `"NOT GIVEN"`, `"YES"`, `"NO"`.

### `matching` — headings, sentence endings, word banks

Set `layout` to `grid` or `drag` to select the interaction, and `reusable` to allow multiple assignments of the same option. Without these settings, the renderer infers the layout from the options title and reuse from the instructions and question count.

```jsonc
{
  "type": "matching",
  "instructions": "Choose the correct heading for paragraphs B, C and E.",
  "optionsTitle": "List of Headings",
  "options": [
    { "key": "i",  "text": "A debate that remains open" },
    { "key": "iv", "text": "Why three was the required number" }
  ],
  "examples": [{ "prompt": "Paragraph A", "key": "vi" }],   // shown, not answerable
  "questions": [
    { "n": 1, "prompt": "Paragraph B" },
    { "n": 2, "prompt": "Paragraph C" }
  ]
}
```

`key` identifies the option in the answer file. For a word bank, make the key the word itself (`{ "key": "Monday", "text": "Monday" }`) so the key file reads naturally.

---

## Bodies

Any group may carry a `body` — a block of content rendered above the questions, in which `{{n}}` becomes an inline answer box for question `n`. This is how notes, tables and flow-chart completion work without needing their own group types.

Four kinds:

```jsonc
{ "kind": "text",  "lines": ["Paragraph one with a {{7}} gap.", "Paragraph two."] }

{ "kind": "list",  "ordered": false, "items": ["First point {{8}}", "Second point"] }

{ "kind": "notes",
  "heading": "Decline of the profession",
  "items": [
    { "text": "Each technological change removed a task:",     "indent": 0 },
    { "text": "{{7}} mechanisms replaced by electric motors",  "indent": 1 }
  ] }

{ "kind": "table",
  "headers": ["Field", "Detail"],
  "rows": [["Surname", "{{3}}"]] }
```

`indent` is 0–3; anything above 0 renders as a nested bullet. A `\n` inside any string becomes a line break — useful inside a table cell.

Every `{{n}}` must appear in the group's `questions` list, or loading fails with a clear error.

---

## Answers file

```jsonc
{
  "formatVersion": 1,
  "title": "Demo Listening — Format Template",   // optional
  "answers": {
    "1": "B",
    "3": ["Whitfield", "Whitfeld"],
    "7": "Clockwork / clockwork",
    "5": "A",
    "6": "C"
  }
}
```

Keys are question numbers as strings. A value is either one accepted answer or an array of alternatives — **any one** of which is correct.

`mcq-multi` groups are keyed **per question number**: `"5": "A"` and `"6": "C"` together mean "the accepted set is {A, C}". You don't put both letters under one key.

### How answers are matched

Checked in this order — an exact match is always preferred:

1. **Exact**, after collapsing runs of whitespace.
2. **Lenient**, which additionally ignores letter case, a trailing `.,;:!?`, curly vs straight quotes, and dash variants. Answers accepted this way are marked "(accepted)" in the review so you can see where you were saved by leniency.
3. **Articles** count towards the word limit. Include permitted variants in the key.

A **spaced slash** separates alternatives inside a single string, so `"verandas / verandahs"` behaves the same as `["verandas", "verandahs"]`. The space is required — `km/h` stays one answer.

A missing answer or a key with no valid option blocks the start of a test.

---

## Band scores

Raw score converts to an estimated band using approximate tables — the Listening table for `"type": "listening"`, the Academic Reading table for `"type": "reading"` (default), and the General Training Reading table when `"type": "reading"` and `"module": "general"`. If a file has some number of questions other than 40, the raw score is scaled to 40 first and the results page says so.

---

## Checklist for a new test

- [ ] `formatVersion: 1` in both files
- [ ] `type` matches the page you load it on
- [ ] Question numbers run consecutively with no gaps or duplicates (1–40 for a full paper)
- [ ] Every question number has an entry in `answers`
- [ ] Every `{{n}}` appears in its group's `questions`
- [ ] `mcq-multi`: `range` length equals `pick`
- [ ] `matching`: answer-key values match an option `key`
- [ ] Listening: at least one `audio` entry, and every URL loads
- [ ] Reading: every part has a `passage`
