"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useMemo, useState } from "react";
import { loadCatalog, loadLibraryTest, type Course } from "@/lib/library";
import { findQuestion, practiceAnswerKey, selectPracticeQuestion, tracksForPart } from "@/lib/practice";
import {
  groupQuestionNumbers,
  parseAnswerKey,
  parseJson,
  parseTest,
  validateAgainstAnswers,
  validateTestInternals,
  type AnswerKey,
  type Test,
  type TestType,
  type ValidationIssue,
} from "@/lib/schema";
import { NO_AUDIO, useTestStore } from "@/lib/store";
import { FileDrop } from "./FileDrop";
import { PracticeSettings, type PracticeMode } from "./PracticeSettings";
import { SampleTests } from "./SampleTests";

type Slot<T> = { filename: string | null; value: T | null; issues: ValidationIssue[] };
type FilePair = { questions: Slot<Test>; answers: Slot<AnswerKey> };
type Catalog = { courses: Course[]; error?: string };
type LibraryFiles = { course: string; test: string; files?: FilePair; error?: string };

const EMPTY = { filename: null, value: null, issues: [] };

function questionsSlot(text: string, filename: string): Slot<Test> {
  const json = parseJson(text);
  if (!json.ok) return { filename, value: null, issues: json.issues };
  const parsed = parseTest(json.value);
  if (!parsed.ok) return { filename, value: null, issues: parsed.issues };
  const issues = validateTestInternals(parsed.value);
  return {
    filename,
    value: issues.some((issue) => issue.level === "error") ? null : parsed.value,
    issues,
  };
}

function answersSlot(text: string, filename: string): Slot<AnswerKey> {
  const json = parseJson(text);
  if (!json.ok) return { filename, value: null, issues: json.issues };
  const parsed = parseAnswerKey(json.value);
  return parsed.ok
    ? { filename, value: parsed.value, issues: [] }
    : { filename, value: null, issues: parsed.issues };
}

export function SetupPage({ type }: { type: TestType }) {
  const router = useRouter();
  const start = useTestStore((state) => state.start);
  const courseSelectId = useId();
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [libraryFiles, setLibraryFiles] = useState<LibraryFiles | null>(null);
  const [courseId, setCourseId] = useState<string | null>(null);
  const [testId, setTestId] = useState<string | null>(null);
  const [source, setSource] = useState<"library" | "import">("library");
  const [mode, setMode] = useState<PracticeMode>("exam");
  const [question, setQuestion] = useState<number | null>(null);
  const [manualQuestions, setManualQuestions] = useState<Slot<Test>>(EMPTY);
  const [manualAnswers, setManualAnswers] = useState<Slot<AnswerKey>>(EMPTY);
  const [starting, setStarting] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams(window.location.search);
    const selectedQuestion = Number(params.get("question"));
    queueMicrotask(() => {
      if (controller.signal.aborted) return;
      if (params.get("source") === "import") {
        setSource("import");
        const draft = useTestStore.getState().session?.practice?.imported;
        if (draft?.test.type === type) {
          setManualQuestions({ filename: draft.questionsFile, value: draft.test, issues: validateTestInternals(draft.test) });
          setManualAnswers({ filename: draft.answersFile, value: draft.key, issues: [] });
        }
      }
      setCourseId(params.get("course"));
      setTestId(params.get("test"));
      setMode(params.get("mode") === "question" ? "question" : "exam");
      setQuestion(Number.isInteger(selectedQuestion) && selectedQuestion > 0 ? selectedQuestion : null);
    });
    loadCatalog(controller.signal).then((courses) => {
      if (!controller.signal.aborted) setCatalog({ courses });
    }).catch((error: Error) => {
      if (!controller.signal.aborted) setCatalog({ courses: [], error: error.message });
    });
    return () => controller.abort();
  }, [type]);

  const courses = catalog?.courses.filter((entry) => entry.tests.some((test) => test.type === type)) ?? [];
  const course = courses.find((entry) => entry.id === courseId) ?? courses[0];
  const tests = course?.tests.filter((entry) => entry.type === type) ?? [];
  const entry = tests.find((entry) => entry.id === testId) ?? tests[0];
  const requestedCourse = source === "library" ? course?.id : undefined;
  const requestedTest = source === "library" ? entry?.id : undefined;

  useEffect(() => {
    if (!requestedCourse || !requestedTest) return;
    const controller = new AbortController();
    const selection = { course: requestedCourse, test: requestedTest };
    loadLibraryTest(requestedCourse, requestedTest, controller.signal).then(({ questions, answers }) => {
      if (controller.signal.aborted) return;
      setLibraryFiles({
        ...selection,
        files: {
          questions: questionsSlot(questions.text, questions.filename),
          answers: answersSlot(answers.text, answers.filename),
        },
      });
    }).catch((error: Error) => {
      if (!controller.signal.aborted) setLibraryFiles({ ...selection, error: error.message });
    });
    return () => controller.abort();
  }, [requestedCourse, requestedTest]);

  const library = libraryFiles?.course === requestedCourse && libraryFiles?.test === requestedTest
    ? libraryFiles
    : null;
  const questions = source === "import" ? manualQuestions : library?.files?.questions ?? EMPTY;
  const answers = source === "import" ? manualAnswers : library?.files?.answers ?? EMPTY;
  const wrongType = questions.value !== null && questions.value.type !== type;
  const test = wrongType ? null : questions.value;
  const key = answers.value;
  const firstQuestion = test ? groupQuestionNumbers(test.parts[0].groups[0])[0] : undefined;
  const selected = test && findQuestion(test, question ?? firstQuestion ?? 0);
  const choice = selected || (test && firstQuestion !== undefined ? findQuestion(test, firstQuestion) : undefined);
  const selectedNumber = choice?.numbers[0];
  const selectedPart = choice?.part.part;
  const selectedRange = choice?.numbers ?? [];
  const targetTest = useMemo(() => {
    if (test && mode === "question" && selectedNumber !== undefined) return selectPracticeQuestion(test, selectedNumber);
    return test;
  }, [test, mode, selectedNumber]);

  const tracks = useMemo(() => {
    if (test?.type !== "listening") return NO_AUDIO;
    if (mode === "question" && selectedPart !== undefined) return tracksForPart(test, selectedPart) ?? NO_AUDIO;
    return test.audio ?? NO_AUDIO;
  }, [test, mode, selectedPart]);
  const audio = useAudioCheck(tracks);
  const audioReady = targetTest?.type !== "listening" || (tracks.length > 0 && audio.ready);
  const crossIssues = useMemo(() => test && key ? validateAgainstAnswers(test, key) : [], [test, key]);

  const label = type === "listening" ? "Listening" : "Reading";
  const heading = mode === "question"
    ? selectedRange.length > 1
      ? "Practice Questions " + selectedRange[0] + "–" + selectedRange[selectedRange.length - 1]
      : "Practice Question " + selectedRange[0]
    : "Start full test";

  function onStart() {
    if (!test || !targetTest || !key || !audioReady) return;
    setStarting(true);
    if (mode === "question") {
      const params = new URLSearchParams({ mode: "question" });
      if (selectedNumber !== undefined) params.set("question", String(selectedNumber));
      if (source === "library" && course && entry) {
        params.set("course", course.id);
        params.set("test", entry.id);
      } else {
        params.set("source", "import");
      }
      const imported = source === "import" && questions.filename && answers.filename
        ? { test, key, questionsFile: questions.filename, answersFile: answers.filename }
        : undefined;
      start(targetTest, practiceAnswerKey(key, targetTest), { returnTo: "/setup/" + type + "?" + params, imported });
    } else {
      start(targetTest, key);
    }
    router.push("/test");
  }

  return (
    <main className="mx-auto max-w-6xl px-4 py-8 sm:px-8 sm:py-12">
      <Link href="/" className="text-sm font-medium text-muted hover:underline">← Home</Link>
      <div className="mt-4 flex flex-wrap items-end justify-between gap-5 border-b border-edge pb-6">
        <div>
          <h1 className="text-3xl font-bold tracking-tight sm:text-4xl">IELTS {label}</h1>
          <p className="mt-2 text-sm text-muted">Choose a course and take a full test or practise a single question.</p>
        </div>
        <nav aria-label="Test type" className="inline-flex gap-1 rounded-lg border border-edge bg-panel p-1">
          {(["listening", "reading"] as const).map((tab) => (
            <Link
              key={tab}
              href={"/setup/" + tab + (course ? "?course=" + course.id : "")}
              aria-current={tab === type ? "page" : undefined}
              className="rounded-md px-4 py-2 text-sm font-semibold capitalize text-muted hover:text-fg aria-[current=page]:bg-bg aria-[current=page]:text-fg aria-[current=page]:shadow-sm"
            >
              {tab}
            </Link>
          ))}
        </nav>
      </div>

      <div className="mt-7 grid items-start gap-6 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
        <section aria-label="Question source" className="rounded-xl border border-edge bg-bg p-4 sm:p-6">
          <div role="group" aria-label="Question source" className="flex gap-1 rounded-lg bg-panel p-1">
            <button type="button" aria-pressed={source === "library"} onClick={() => {
              setSource("library");
              setQuestion(null);
            }} className="flex-1 rounded-md px-3 py-2 text-sm font-semibold text-muted aria-pressed:bg-bg aria-pressed:text-fg aria-pressed:shadow-sm">
              Course library
            </button>
            <button type="button" aria-pressed={source === "import"} onClick={() => {
              setSource("import");
              setQuestion(null);
            }} className="flex-1 rounded-md px-3 py-2 text-sm font-semibold text-muted aria-pressed:bg-bg aria-pressed:text-fg aria-pressed:shadow-sm">
              Import JSON
            </button>
          </div>

          {source === "library" ? (
            <div className="mt-6">
              {!catalog && <p role="status" className="text-sm text-muted">Loading courses…</p>}
              {catalog?.error && <p role="alert" className="text-sm text-incorrect">{catalog.error}</p>}
              {catalog && !catalog.error && !course && (
                <div>
                  <p className="font-medium">No courses installed</p>
                  <p className="mt-2 text-sm text-muted">Use Import JSON to load a test or try the demo.</p>
                </div>
              )}
              {course && (
                <>
                  <label htmlFor={courseSelectId} className="block text-sm font-semibold">Course</label>
                  <select
                    id={courseSelectId}
                    value={course.id}
                    onChange={(event) => {
                      setCourseId(event.target.value);
                      setTestId(null);
                      setQuestion(null);
                    }}
                    className="mt-2 w-full rounded-lg px-3 py-2.5 text-sm"
                  >
                    {courses.map((option) => <option key={option.id} value={option.id}>{option.title}</option>)}
                  </select>
                  <fieldset className="mt-5">
                    <legend className="text-sm font-semibold">Test</legend>
                    <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
                      {tests.map((option) => (
                        <button
                          key={option.id}
                          type="button"
                          aria-pressed={entry.id === option.id}
                          onClick={() => {
                            if (entry.id !== option.id) setQuestion(null);
                            setTestId(option.id);
                          }}
                          className="rounded-lg border border-edge px-2 py-2.5 text-sm font-semibold hover:border-accent aria-pressed:border-accent aria-pressed:bg-accent aria-pressed:text-accent-fg"
                        >
                          {option.label}
                        </button>
                      ))}
                    </div>
                  </fieldset>
                </>
              )}
              {library?.error && <p role="alert" className="mt-4 text-sm text-incorrect">{library.error}</p>}
            </div>
          ) : (
            <div className="mt-5 grid gap-3">
              <FileDrop
                label="Questions file"
                hint=".questions.json"
                filename={questions.filename}
                status={!questions.filename ? "empty" : !questions.value || wrongType ? "error" : "ok"}
                onText={(text, filename) => {
                  setManualQuestions(questionsSlot(text, filename));
                  setQuestion(null);
                }}
              />
              <FileDrop
                label="Answers file"
                hint=".answers.json"
                filename={answers.filename}
                status={!answers.filename ? "empty" : answers.value ? "ok" : "error"}
                onText={(text, filename) => setManualAnswers(answersSlot(text, filename))}
              />
              {!questions.filename && (
                <SampleTests type={type} onLoad={(files) => {
                  setManualQuestions(questionsSlot(files.questions.text, files.questions.filename));
                  setManualAnswers(answersSlot(files.answers.text, files.answers.filename));
                  setQuestion(null);
                }} />
              )}
            </div>
          )}

          {wrongType && <p role="alert" className="mt-4 text-sm text-incorrect">Choose a {label} questions file.</p>}
          <IssueList title="Questions file" issues={questions.issues} />
          <IssueList title="Answers file" issues={answers.issues} />
          <IssueList title="Questions and answers" issues={crossIssues} />
        </section>

        <section aria-label="Practice settings" className="rounded-xl border border-edge bg-panel p-4 sm:p-6">
          {test ? (
            <>
              {source === "import" && <p className="mb-4 text-lg font-bold">{test.title}</p>}
              <PracticeSettings test={test} mode={mode} selected={selectedRange} onMode={setMode} onQuestion={setQuestion} />

              {targetTest?.type === "listening" && (
                <p aria-live="polite" className={"mt-4 text-sm " + (audio.problem || !tracks.length ? "text-incorrect" : "text-muted")}>
                  {audio.problem
                    ? "Could not load the recording for Part " + audio.problem.part + "."
                    : !tracks.length
                      ? "This question has no recording."
                      : audio.ready
                        ? tracks.length > 1 ? "Recordings ready" : "Recording ready"
                        : "Loading audio…"}
                </p>
              )}
              {!key && <p className="mt-4 text-sm text-muted">Load the matching answer file to continue.</p>}
              <button
                type="button"
                disabled={!targetTest || !key || !audioReady || starting}
                onClick={onStart}
                className="mt-5 w-full rounded-lg bg-accent px-5 py-3.5 font-semibold text-accent-fg disabled:cursor-not-allowed disabled:opacity-50"
              >
                {starting ? "Starting…" : heading}
              </button>
              {mode === "exam" && (
                <p className="mt-2 text-center text-xs leading-relaxed text-muted">
                  Opens fullscreen and starts the timer.{type === "listening" ? " Audio plays once." : ""}
                </p>
              )}
            </>
          ) : (
            <p role="status" className="text-sm text-muted">
              {source === "import" ? "Load a questions file to choose a practice mode."
                : requestedTest && !library ? "Loading test…"
                  : "Choose a test to see the practice options."}
            </p>
          )}
        </section>
      </div>
    </main>
  );
}

function useAudioCheck(tracks: NonNullable<Test["audio"]>) {
  const [states, setStates] = useState<Record<string, "ok" | "failed">>({});
  useEffect(() => {
    let cancelled = false;
    const elements = tracks.map(({ url }) => {
      const el = new Audio();
      const settle = (status: "ok" | "failed") => {
        if (!cancelled) setStates((previous) => previous[url] === status ? previous : { ...previous, [url]: status });
      };
      el.preload = "auto";
      el.addEventListener("canplay", () => settle("ok"), { once: true });
      el.addEventListener("canplaythrough", () => settle("ok"), { once: true });
      el.addEventListener("error", () => settle("failed"), { once: true });
      el.src = url;
      el.load();
      return el;
    });
    return () => {
      cancelled = true;
      for (const el of elements) {
        el.removeAttribute("src");
        el.load();
      }
    };
  }, [tracks]);
  return { ready: tracks.every(({ url }) => states[url] === "ok"), problem: tracks.find(({ url }) => states[url] === "failed") };
}

function IssueList({ title, issues }: { title: string; issues: ValidationIssue[] }) {
  if (!issues.length) return null;
  return (
    <section className="mt-4 rounded-lg border border-edge p-3" role="status">
      <h2 className="text-sm font-semibold">{title}</h2>
      <ul className="mt-2 list-disc space-y-1 pl-5 text-sm">
        {issues.map((issue, i) => (
          <li key={i} className={issue.level === "error" ? "text-incorrect" : "text-muted"}>{issue.message}</li>
        ))}
      </ul>
    </section>
  );
}
