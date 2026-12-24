import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { GroupView } from "../components/questions/GroupView";
import { TranscriptPane } from "../components/results/TranscriptPane";
import { Passage } from "../components/test/Passage";
import { transcriptAsPassage } from "../mcp/analysis";
import { toBand } from "../lib/bandTables";
import {
  AnswerKeySchema,
  TestSchema,
  groupQuestionNumbers,
  testQuestionNumbers,
  validateAgainstAnswers,
  validateTestInternals,
  type Test,
} from "../lib/schema";
import { findQuestion, practiceAnswerKey, selectPracticePart, selectPracticeQuestion } from "../lib/practice";
import { getAudioCacheEntry } from "../lib/audioCache";
import { answeredSet } from "../lib/progress";
import { score, withinLimit, type ResponseMap } from "../lib/scoring";
import { clockLabel, listeningTime, partDisplayLabel, partInstructions, partNavLabel, timeAlert } from "../lib/exam";
import { useTestStore, hydrateStore } from "../lib/store";
import { expandRangeToWords, type TextRun } from "../lib/words";

const json = (path: string) => JSON.parse(readFileSync(path, "utf8"));
const demo = TestSchema.parse(json("public/samples/demo-reading.questions.json"));
const key = AnswerKeySchema.parse(json("public/samples/demo-reading.answers.json"));

function checkPaper(stem: string) {
  const paper = TestSchema.parse(json(stem + ".questions.json"));
  const answers = AnswerKeySchema.parse(json(stem + ".answers.json"));
  assert.deepEqual([...validateTestInternals(paper), ...validateAgainstAnswers(paper, answers)], []);
  const local = stem.startsWith("public/local-library/");
  if (local) {
    assert.equal(testQuestionNumbers(paper).length, 40);
    for (const ext of [".questions.json", ".answers.json"]) {
      assert.deepEqual(json(stem + ext), json(stem.replace("public/local-library", "local-data") + ext));
    }
    for (const track of paper.audio ?? []) assert.ok(existsSync("public" + track.url));
  }
  const responses: ResponseMap = {};
  const html = paper.parts
    .flatMap((p) =>
      p.groups.map((g) => {
        const nn = groupQuestionNumbers(g);
        if (g.image) assert.ok(existsSync("public" + g.image.src));
        if (g.type === "mcq-multi") {
          const choices = nn.map((n) => [answers.answers[n]].flat()[0]);
          responses[nn[0]] = [...choices].reverse();
          assert.equal(score(paper, answers, { [nn[0]]: [choices[0]] }).raw, 1);
          assert.equal(answeredSet(paper, { [nn[0]]: [choices[0]] }).size, 1);
        } else {
          for (const n of nn) {
            const options = [answers.answers[n]].flat();
            responses[n] = options[0].split(" / ")[0];
            for (const item of options) {
              const first = item.split(" / ")[0];
              assert.equal(score(paper, answers, { [n]: first }).raw, 1, "rejected key " + n);
              if (g.type === "gap" && /^[a-z]+$/i.test(first)) {
                assert.equal(score(paper, answers, { [n]: "the " + first }).raw, 0);
              }
            }
          }
        }
        return renderToStaticMarkup(createElement(GroupView, { group: g }));
      }),
    )
    .join("");
  assert.doesNotMatch(html, /on your answer sheet/i);
  const numbers = testQuestionNumbers(paper);
  const ids = (markup: string) =>
    Array.from(markup.matchAll(/id="q-(\d+)"/g), (m) => +m[1]).sort((a, b) => a - b);
  assert.deepEqual(ids(html), numbers);
  assert.equal(score(paper, answers, responses).raw, numbers.length);
  assert.equal(answeredSet(paper, responses).size, numbers.length);
  for (const n of numbers) {
    const choice = findQuestion(paper, n)!;
    const single = selectPracticeQuestion(paper, choice.numbers[0])!;
    assert.ok(testQuestionNumbers(single).includes(n));
    assert.equal(choice.group.type === "mcq-multi" || choice.numbers.length === 1, true);
    const group = single.parts[0].groups[0];
    assert.deepEqual(ids(renderToStaticMarkup(createElement(GroupView, { group }))), choice.numbers);
    const report = score(single, practiceAnswerKey(answers, single), responses);
    assert.equal(report.raw, choice.numbers.length);
  }
}

test("bundled reading paper and individual questions", () => checkPaper("public/samples/demo-reading"));
test("listening template", () => checkPaper("public/samples/demo-listening"));
const libraryRoot = "public/local-library";
if (existsSync(libraryRoot)) {
  for (const entry of readdirSync(libraryRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = libraryRoot + "/" + entry.name;
    for (const file of readdirSync(dir).filter((s) => s.endsWith(".questions.json"))) {
      test("local paper, anchors, keys and individual questions: " + entry.name + "/" + file, () =>
        checkPaper(dir + "/" + file.replace(".questions.json", "")),
      );
    }
  }
}

test("each distinct choice earns its mark in any order", () => {
  const paper: Test = {
    ...demo,
    parts: [
      {
        part: 1,
        groups: [
          {
            type: "mcq-multi",
            prompt: "Choose two",
            options: ["one", "two", "three"],
            range: [1, 2],
            pick: 2,
          },
        ],
      },
    ],
  };
  const answers = { ...key, answers: { 1: "A", 2: "B" } };
  for (const [input, marks] of [
    [["B", "A"], 2],
    [["B", "C"], 1],
    [["B"], 1],
    [["A", "A"], 1],
    [[], 0],
  ] as const) {
    const report = score(paper, answers, { 1: [...input] });
    assert.equal(report.raw, marks);
    assert.ok(report.questions.every((r) => !r.correct || r.given === r.expected));
  }
  assert.equal(score(paper, { ...key, answers: { 1: ["B", "A"], 2: "B" } }, { 1: ["B", "A"] }).raw, 2);
});

test("word limits, number exceptions and warning windows", () => {
  assert.ok(withinLimit("check-in", "ONE WORD ONLY"));
  assert.ok(!withinLimit("the fish", "ONE WORD ONLY"));
  assert.ok(withinLimit("June 12", "ONE WORD AND/OR A NUMBER"));
  assert.ok(!withinLimit("June 12", "NO MORE THAN TWO WORDS OR A NUMBER"));
  assert.ok(withinLimit("12", "NO MORE THAN TWO WORDS OR A NUMBER"));
  assert.ok(!withinLimit("12 13", "ONE WORD AND/OR A NUMBER"));
  assert.deepEqual([601, 600, 596, 595, 301, 300, 296, 295].map(timeAlert), [
    false,
    true,
    true,
    false,
    false,
    true,
    true,
    false,
  ]);
});

test("annotations remain isolated across passages and question panes", () => {
  const api = useTestStore.getState();
  api.start({ ...demo, parts: [demo.parts[0], { ...demo.parts[0], part: 2 }] }, key);
  api.addHighlightRange("passage", 2, 7);
  api.addHighlightRange("passage", 5, 9);
  api.addNoteRange("passage", 2, 7);
  api.addHighlightRange("questions", 2, 7);
  api.navigate(2);
  api.addHighlightRange("passage", 2, 7);
  api.addNoteRange("passage", 2, 7);
  api.clearAnnotations("passage");
  const session = useTestStore.getState().session!;
  assert.deepEqual(
    session.highlights.map((a) => [a.part, a.area, a.end]),
    [
      [1, "passage", 9],
      [1, "questions", 7],
    ],
  );
  assert.deepEqual(
    session.notes.map((a) => a.part),
    [1],
  );
  api.reset();
});

test("expandRangeToWords snaps partial selections to whole words without crossing runs", () => {
  const toRuns = (...parts: string[]): TextRun[] => {
    let start = 0;
    return parts.map((text) => {
      const run = { text, start, end: start + text.length };
      start = run.end;
      return run;
    });
  };
  const slice = (runs: TextRun[], range: { start: number; end: number } | null) => {
    if (!range) return null;
    return runs
      .map((r) => {
        const s = Math.max(range.start, r.start) - r.start;
        const e = Math.min(range.end, r.end) - r.start;
        return e > s ? r.text.slice(s, e) : "";
      })
      .join("");
  };

  // Single run: partial middle, first letter, last letter, multi-word
  const single = toRuns("The lighthouse keeper's work was exacting.");
  assert.equal(slice(single, expandRangeToWords(single, 6, 10)), "lighthouse"); // "ghth"
  assert.equal(slice(single, expandRangeToWords(single, 4, 5)), "lighthouse"); // "l"
  assert.equal(slice(single, expandRangeToWords(single, 13, 14)), "lighthouse"); // "e"
  assert.equal(slice(single, expandRangeToWords(single, 10, 18)), "lighthouse keeper's"); // "ouse kee"
  assert.equal(slice(single, expandRangeToWords(single, 17, 20)), "keeper's"); // "epe"
  assert.equal(slice(single, expandRangeToWords(single, 21, 23)), "keeper's"); // "'s"

  // Accidental leading/trailing whitespace does not pull in neighboring words
  assert.equal(slice(single, expandRangeToWords(single, 3, 8)), "lighthouse"); // " ligh"
  assert.equal(slice(single, expandRangeToWords(single, 10, 15)), "lighthouse"); // "ouse "
  assert.equal(expandRangeToWords(single, 3, 4), null); // " " only

  // Punctuation adjacent to words
  assert.equal(slice(single, expandRangeToWords(single, 35, 41)), "exacting"); // "acting" (no period)
  assert.equal(slice(single, expandRangeToWords(single, 35, 42)), "exacting."); // "acting." (period explicitly selected)

  // Separate DOM text runs (e.g. paragraph label "A" + paragraph text) must never merge into one word
  const labeled = toRuns("A", "For centuries, towers stood.");
  assert.equal(slice(labeled, expandRangeToWords(labeled, 1, 3)), "For"); // "Fo" must not include label "A"
  assert.equal(slice(labeled, expandRangeToWords(labeled, 0, 1)), "A");

  // Cross-run selection expands each boundary within its own run and trims whitespace-only boundary slices
  const multi = toRuns("First ending ", " second starting");
  assert.equal(slice(multi, expandRangeToWords(multi, 8, 17)), "ending  second"); // "ding " + " sec"
  assert.equal(slice(multi, expandRangeToWords(multi, 12, 17)), "second"); // trailing space of run 0 + " sec"
  assert.equal(slice(multi, expandRangeToWords(multi, 8, 14)), "ending"); // "ding " + leading space of run 1
});

test("audio resumes from checkpoint, finishes once and preserves the review deadline across refresh", () => {
  const data = new Map<string, string>();
  const storage = {
    getItem: (k: string) => data.get(k),
    setItem: (k: string, v: string) => data.set(k, v),
    removeItem: (k: string) => data.delete(k),
  };
  const api = useTestStore.getState();
  const now = Date.now;
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { sessionStorage: storage, localStorage: storage },
  });
  try {
    const paper = TestSchema.parse(json("public/samples/demo-listening.questions.json"));
    const answers = AnswerKeySchema.parse(json("public/samples/demo-listening.answers.json"));
    Date.now = () => 100000;
    api.start(paper, answers, undefined, [100, 200]);
    assert.equal(listeningTime([100, 200, 300, 400], 1, 50), 970);
    api.advanceAudio(1);
    api.checkpoint(2, 51.5);
    hydrateStore();
    assert.equal(useTestStore.getState().session!.position, 51.5);
    assert.equal(useTestStore.getState().session!.audioPart, 2);
    api.advanceAudio(2);
    assert.equal(useTestStore.getState().session!.endsAt, 220000);
    Date.now = () => 130000;
    api.advanceAudio(2);
    assert.equal(useTestStore.getState().session!.endsAt, 220000);
    Date.now = () => 221000;
    hydrateStore();
    assert.equal(useTestStore.getState().endedBy, "time");
    assert.equal(useTestStore.getState().phase, "finished");
    api.start(demo, key);
    api.answer(1, "iv");
    api.submit("manual");
    hydrateStore();
    assert.equal(useTestStore.getState().report?.raw, 1);
    assert.equal(useTestStore.getState().endedBy, "manual");
  } finally {
    api.reset();
    Date.now = now;
    Reflect.deleteProperty(globalThis, "window");
  }
});

test("a transcription error in the key or gap numbering blocks the paper", () => {
  assert.equal(
    validateAgainstAnswers(demo, { ...key, answers: { ...key.answers, 1: "invalid" } })[0].level,
    "error",
  );
  const copy = structuredClone(demo);
  const group = copy.parts[0].groups.find((item) => item.type === "gap")!;
  group.body = { kind: "text", lines: ["{{7}} {{7}} {{8}} {{9}}"] };
  assert.ok(validateTestInternals(copy).some((issue) => issue.level === "error"));
});

test("the header uses the paper's range and switches to seconds for the final minute", () => {
  assert.deepEqual(partInstructions(demo, demo.parts[0]), {
    lead: "Read the text below and answer questions",
    range: "1 – 12",
  });
  const listening = TestSchema.parse(json("public/samples/demo-listening.questions.json"));
  assert.deepEqual(partInstructions(listening, listening.parts[0]), {
    lead: "Listen and answer questions",
    range: "1 – 4",
  });
  assert.deepEqual(clockLabel(3599), { value: 60, unit: "minutes" });
  assert.deepEqual(clockLabel(61), { value: 2, unit: "minutes" });
  assert.deepEqual(clockLabel(60), { value: 60, unit: "seconds" });
  assert.deepEqual(clockLabel(1), { value: 1, unit: "second" });
});

test("judgment groups initially show only the first set of radio buttons", () => {
  const group = demo.parts[0].groups.find((g) => g.type === "tf-ng")!;
  const html = renderToStaticMarkup(createElement(GroupView, { group }));
  const numbers = groupQuestionNumbers(group);
  assert.equal(html.match(/aria-expanded="true"/g)?.length, 1);
  assert.equal(html.match(/aria-expanded="false"/g)?.length, numbers.length - 1);
  assert.match(html, /Choose <strong>TRUE<\/strong>/);
  assert.doesNotMatch(html, /answer sheet/);
  for (const [i, n] of numbers.entries()) {
    assert.ok(html.includes(`<div ${i ? 'hidden="" ' : ""}id="choices-${n}">`));
    assert.equal(html.split(`name="q-${n}"`).length - 1, 3);
  }
});

test("inline gaps keep their numbering inside the input and show the paper's word limit once", () => {
  const group = demo.parts[0].groups.find((g) => g.type === "gap")!;
  const html = renderToStaticMarkup(createElement(GroupView, { group }));
  assert.equal(html.split("NO MORE THAN TWO WORDS").length - 1, 1);
  assert.match(html, /<strong>NO MORE THAN TWO WORDS<\/strong> from the passage in each gap/);
  for (const n of groupQuestionNumbers(group)) {
    assert.ok(html.includes(`placeholder="${n}"`));
    assert.ok(html.includes(`aria-label="Answer for question ${n}"`));
  }
});

test("General Training reading band table, section labels, and passage headings", () => {
  // Academic Reading 30/40 = 7.0, General Training Reading 30/40 = 6.0; 34/40 = 7.0; 40/40 = 9.0
  assert.equal(toBand(30, 40, "reading", "academic"), 7.0);
  assert.equal(toBand(30, 40, "reading", "general"), 6.0);
  assert.equal(toBand(34, 40, "reading", "general"), 7.0);
  assert.equal(toBand(39, 40, "reading", "general"), 8.5);
  assert.equal(toBand(40, 40, "reading", "general"), 9.0);
  // Listening band table is identical across Academic and General Training
  assert.equal(toBand(30, 40, "listening", "general"), 7.0);

  const gtPart = { ...demo.parts[0], part: 2, heading: "Section 1 · Text 2" };
  const s3Part = { ...demo.parts[0], part: 5, heading: "Section 3" };
  assert.equal(partNavLabel(gtPart), "S1-2");
  assert.equal(partNavLabel(s3Part), "S3");
  assert.equal(partDisplayLabel(gtPart, "reading"), "Section 1 · Text 2");
  assert.equal(partDisplayLabel({ ...demo.parts[0], heading: "Reading Passage 1" }, "reading"), "Passage 1");

  const html = renderToStaticMarkup(
    createElement(Passage, {
      passage: {
        title: "Rice cookers",
        subtitle: "What's the best rice cooker for you?",
        paragraphs: [
          { label: "A", heading: "Esy Rice Cooker", text: "Compact glass lid." },
          { heading: "How to claim", text: "Fill in the form." },
        ],
      },
    }),
  );
  assert.match(html, /Esy Rice Cooker/);
  assert.match(html, /<h3>How to claim<\/h3>/);
});

test("listening transcript schema, TranscriptPane rendering, and MCP passage adapter", () => {
  const listening = TestSchema.parse({
    ...json("public/samples/demo-listening.questions.json"),
    parts: [
      {
        ...json("public/samples/demo-listening.questions.json").parts[0],
        transcript: [
          { speaker: "OFFICER", text: "Good morning. What can I do for you?" },
          { speaker: "LOUISE", text: "I want to report a theft." },
          { text: "Monologue segment with no speaker label." },
        ],
      },
    ],
  });
  const entries = listening.parts[0].transcript!;
  assert.equal(entries.length, 3);
  const html = renderToStaticMarkup(
    createElement(TranscriptPane, { part: 1, heading: "Part 1", entries }),
  );
  assert.match(html, /Part 1 · 听力原文/);
  assert.match(html, /OFFICER/);
  assert.match(html, /I want to report a theft\./);
  assert.match(html, /盲听遮罩/);

  const adapted = transcriptAsPassage(1, entries);
  assert.equal(adapted.title, "Part 1 Audioscript");
  assert.equal(adapted.paragraphs[0].label, "OFFICER");
  assert.equal(adapted.paragraphs[2].label, undefined);
});

test("single-part mode combines all parts into one complete test result and supports abandoning partway", () => {
  const fourPartTest: Test = {
    formatVersion: 1,
    type: "listening",
    title: "Mock 4-Part Listening",
    durationSeconds: 1800,
    audio: [
      { part: 1, url: "/a/p1.mp3" },
      { part: 2, url: "/a/p2.mp3" },
      { part: 3, url: "/a/p3.mp3" },
      { part: 4, url: "/a/p4.mp3" },
    ],
    parts: [1, 2, 3, 4].map((p) => ({
      part: p,
      heading: `Part ${p}`,
      groups: [
        {
          type: "gap" as const,
          questions: [
            { n: (p - 1) * 2 + 1, prompt: `Q${(p - 1) * 2 + 1}` },
            { n: (p - 1) * 2 + 2, prompt: `Q${(p - 1) * 2 + 2}` },
          ],
        },
      ],
    })),
  };
  const fourPartKey = AnswerKeySchema.parse({
    formatVersion: 1,
    answers: {
      "1": "alpha",
      "2": "beta",
      "3": "gamma",
      "4": "delta",
      "5": "epsilon",
      "6": "zeta",
      "7": "eta",
      "8": "theta",
    },
  });

  // selectPracticePart isolates just that part and its audio track
  const part2View = selectPracticePart(fourPartTest, 2)!;
  assert.deepEqual(testQuestionNumbers(part2View), [3, 4]);
  assert.deepEqual(part2View.audio, [{ part: 2, url: "/a/p2.mp3" }]);

  // 1) Start in single-part mode on Part 2 (non-sequential order supported)
  const store = useTestStore.getState();
  store.reset();
  store.startPartTest(fourPartTest, fourPartKey, 2, "/setup/listening", 0.8, "mock/test-1");
  let st = useTestStore.getState();
  assert.equal(st.phase, "running");
  assert.equal(st.session?.activePart, 2);
  assert.equal(st.session?.activeQuestion, 3);
  assert.equal(st.session?.practice, undefined);
  assert.deepEqual(st.session?.partSession?.completedParts, []);
  assert.equal(st.session?.partSession?.stage, "working");

  // Answer Part 2 and complete -> enters checkpoint hub
  useTestStore.getState().answer(3, "gamma");
  useTestStore.getState().answer(4, "wrong");
  assert.equal(useTestStore.getState().completeCurrentPart(), "checkpoint");
  st = useTestStore.getState();
  assert.equal(st.phase, "running");
  assert.deepEqual(st.session?.partSession?.completedParts, [2]);
  assert.equal(st.session?.partSession?.stage, "hub");
  assert.equal(st.session?.partSession?.lastCompletedPart, 2);

  // Completed Part 2 is locked against further edits and cannot be reopened
  assert.equal(useTestStore.getState().selectPartToWork(2), false);
  useTestStore.getState().answer(4, "delta");
  assert.equal(useTestStore.getState().session?.responses[4], "wrong");

  // Complete remaining parts (1, 3, 4) -> final part combines into ONE complete result
  assert.equal(useTestStore.getState().selectPartToWork(1), true);
  useTestStore.getState().answer(1, "alpha");
  useTestStore.getState().answer(2, "beta");
  assert.equal(useTestStore.getState().completeCurrentPart(), "checkpoint");

  assert.equal(useTestStore.getState().selectPartToWork(3), true);
  useTestStore.getState().answer(5, "epsilon");
  useTestStore.getState().answer(6, "zeta");
  assert.equal(useTestStore.getState().completeCurrentPart(), "checkpoint");

  assert.equal(useTestStore.getState().selectPartToWork(4), true);
  useTestStore.getState().answer(7, "eta");
  useTestStore.getState().answer(8, "theta");
  assert.equal(useTestStore.getState().completeCurrentPart(), "combined");

  st = useTestStore.getState();
  assert.equal(st.phase, "finished");
  assert.equal(st.session?.practice, undefined);
  assert.equal(st.report?.total, 8);
  assert.equal(st.report?.raw, 7);
  assert.equal(st.report?.parts.length, 4);

  // 2) Start another single-part test, finish Part 1, then abandon partway through
  useTestStore.getState().startPartTest(fourPartTest, fourPartKey, 1, "/setup/listening", 0.8, "mock/test-2");
  useTestStore.getState().answer(1, "alpha");
  assert.equal(useTestStore.getState().completeCurrentPart(), "checkpoint");
  assert.equal(useTestStore.getState().phase, "running");
  useTestStore.getState().reset();
  st = useTestStore.getState();
  assert.equal(st.phase, "idle");
  assert.equal(st.session, null);
  assert.equal(st.report, null);

  // 3) Audio cache idle snapshot must be referentially stable for useSyncExternalStore (prevents React #185)
  assert.equal(
    Object.is(getAudioCacheEntry("/a/uncached.mp3"), getAudioCacheEntry("/a/uncached.mp3")),
    true,
  );
});
