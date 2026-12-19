"use client";

import { useRouter } from "next/navigation";
import { useEffect, useId, useMemo, useState } from "react";
import { loadCatalog, loadLibraryTest, type Course } from "@/lib/library";
import { findQuestion, practiceAnswerKey, selectPracticeQuestion, tracksForPart } from "@/lib/practice";
import {
  groupQuestionNumbers,
  parseAnswerKey,
  parseTest,
  validateAgainstAnswers,
  validateTestInternals,
  type AnswerKey,
  type Test,
  type TestType,
  type ValidationIssue,
} from "@/lib/schema";
import { NO_AUDIO, useTestStore } from "@/lib/store";
import { formatClock, formatDuration } from "@/lib/useTimer";
import { PracticeSettings, type PracticeMode } from "./PracticeSettings";
import { ExamBriefing } from "./ExamBriefing";
import { listeningTime } from "@/lib/exam";
import { useFullscreen } from "@/lib/useFullscreen";
import { StartLayout } from "./StartLayout";

type Catalog = { courses: Course[]; error?: string };
type LoadedTest = {
  course: string;
  id: string;
  data?: { test: Test; key: AnswerKey };
  issues?: ValidationIssue[];
  error?: string;
};

export function SetupPage({ type }: { type: TestType }) {
  const router = useRouter();
  const start = useTestStore((state) => state.start);
  const courseSelectId = useId();
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [loadedTest, setLoadedTest] = useState<LoadedTest | null>(null);
  const [courseId, setCourseId] = useState<string | null>(null);
  const [testId, setTestId] = useState<string | null>(null);
  const [mode, setMode] = useState<PracticeMode>("exam");
  const [question, setQuestion] = useState<number | null>(null);
  const { enter } = useFullscreen();
  const [briefing, setBriefing] = useState(false);
  const [starting, setStarting] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams(window.location.search);
    const selectedQuestion = Number(params.get("question"));
    loadCatalog(controller.signal).then((courses) => {
      if (controller.signal.aborted) return;
      setCourseId(params.get("course"));
      setTestId(params.get("test"));
      setMode(params.get("mode") === "question" ? "question" : "exam");
      if (Number.isInteger(selectedQuestion) && selectedQuestion > 0) setQuestion(selectedQuestion);
      setCatalog({ courses });
    }).catch((error: Error) => {
      if (!controller.signal.aborted) setCatalog({ courses: [], error: error.message });
    });
    return () => controller.abort();
  }, []);

  const courses = catalog?.courses.filter((entry) => entry.tests.some((test) => test.type === type)) ?? [];
  const course = courses.find((entry) => entry.id === courseId) ?? courses[0];
  const choices = course?.tests.filter((entry) => entry.type === type) ?? [];
  const entry = choices.find((entry) => entry.id === testId) ?? choices[0];
  const requestedCourse = course?.id;
  const requestedTest = entry?.id;

  useEffect(() => {
    if (!requestedCourse || !requestedTest) return;
    const controller = new AbortController();
    const selection = { course: requestedCourse, id: requestedTest };
    loadLibraryTest(requestedCourse, requestedTest, controller.signal).then((files) => {
      if (controller.signal.aborted) return;
      const paper = parseTest(JSON.parse(files.questions));
      const answers = parseAnswerKey(JSON.parse(files.answers));
      if (!paper.ok || !answers.ok) {
        setLoadedTest({
          ...selection,
          issues: [...(paper.ok ? [] : paper.issues), ...(answers.ok ? [] : answers.issues)],
        });
        return;
      }
      if (paper.value.type !== type) {
        setLoadedTest({ ...selection, error: "This test is listed under the wrong section." });
        return;
      }
      const issues = [...validateTestInternals(paper.value), ...validateAgainstAnswers(paper.value, answers.value)];
      const data = issues.some((issue) => issue.level === "error")
        ? undefined
        : { test: paper.value, key: answers.value };
      setLoadedTest({ ...selection, data, issues });
    }).catch((error: Error) => {
      if (!controller.signal.aborted) setLoadedTest({ ...selection, error: error.message });
    });
    return () => controller.abort();
  }, [requestedCourse, requestedTest, type]);

  const library = loadedTest?.course === requestedCourse && loadedTest?.id === requestedTest ? loadedTest : null;
  const test = library?.data?.test;
  const key = library?.data?.key;
  const firstQuestion = test ? groupQuestionNumbers(test.parts[0].groups[0])[0] : undefined;
  const choice = test && (
    findQuestion(test, question ?? 0) ?? findQuestion(test, firstQuestion ?? 0)
  );
  const selectedNumbers = choice?.numbers ?? [];
  const selectedPart = choice?.part.part;

  const tracks = useMemo(() => {
    if (test?.type !== "listening") return NO_AUDIO;
    if (mode === "question" && selectedPart !== undefined) return tracksForPart(test, selectedPart) ?? NO_AUDIO;
    return test.audio ?? NO_AUDIO;
  }, [test, mode, selectedPart]);
  const audio = useAudioCheck(tracks);
  const audioReady = test?.type !== "listening" || (tracks.length > 0 && audio.ready);
  const audioMessage = test?.type === "listening" && !audioReady
    ? audio.problem ? "Could not load the recording for Part " + audio.problem.part + "."
      : !tracks.length ? "No recording is available for this question."
        : "Loading audio…"
    : null;

  const section = type === "listening" ? "Listening" : "Reading";
  const questionLabel = selectedNumbers.length > 1
    ? "Questions " + selectedNumbers[0] + "–" + selectedNumbers.at(-1)
    : "Question " + selectedNumbers[0];

  const duration = test?.type === "listening" ? (audioReady ? formatClock(listeningTime(audio.durations, 0, 0)) + " including check time" : "Loading…") : formatDuration(test?.durationSeconds ?? 0);

  function onStart(volume = 0.8) {
    if (!test || !key || !audioReady || !course || !entry) return;
    const paperId = course.id + "/" + entry.id;
    if (mode === "question") {
      const practice = selectPracticeQuestion(test, selectedNumbers[0]);
      if (!practice) return;
      const params = new URLSearchParams({
        mode: "question",
        question: String(selectedNumbers[0]),
        course: course.id,
        test: entry.id,
      });
      start(practice, practiceAnswerKey(key, practice), { returnTo: "/setup/" + type + "?" + params }, undefined, volume, paperId);
    } else {
      void enter();
      start(test, key, undefined, audio.durations, volume, paperId);
    }
    setStarting(true);
    router.replace("/test");
  }

  if (starting) return <main className="p-8" role="status">Starting…</main>;
  if (briefing && test && audioReady) return <ExamBriefing test={test} duration={duration}
    onStart={onStart} onBack={() => setBriefing(false)} />;

  return (
    <StartLayout type={type} courseId={requestedCourse}>
      <h1 className="mb-6 font-serif text-4xl leading-none tracking-tight sm:mb-8 sm:text-5xl">{section}</h1>
      <div className="rounded-2xl border border-edge bg-bg shadow-sm">
        <section aria-label={section + " setup"} className="space-y-5 p-5 sm:p-7">
          {!catalog && <p role="status" className="text-sm text-muted">Loading courses…</p>}
          {catalog?.error && <p role="alert" className="text-sm text-incorrect">{catalog.error}</p>}
          {catalog && !catalog.error && !course && (
            <div>
              <h2 className="font-semibold">No {section.toLowerCase()} courses installed</h2>
              <p className="mt-2 text-sm text-muted">Add a course with <code>npm run library:add</code> and restart the local server.</p>
            </div>
          )}
          {course && (
            <>
              {courses.length > 1 ? (
                <div>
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
                </div>
              ) : (
                <h2 className="text-lg font-semibold tracking-tight">{course.title}</h2>
              )}
              {choices.length > 1 && (
                <fieldset className="min-w-0">
                  <legend className="mb-2 text-sm font-semibold">Test</legend>
                  <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,6rem),1fr))] gap-2">
                    {choices.map((option) => (
                      <button
                        key={option.id}
                        type="button"
                        aria-pressed={entry.id === option.id}
                        onClick={() => {
                          if (entry.id !== option.id) setQuestion(null);
                          setTestId(option.id);
                        }}
                        className="rounded-lg border border-edge px-3 py-2.5 text-sm font-medium hover:border-accent aria-pressed:border-accent aria-pressed:bg-[color-mix(in_srgb,var(--accent)_6%,var(--bg))] aria-pressed:font-semibold aria-pressed:text-accent"
                      >
                        {option.label}
                      </button>
                    ))}
                  </div>
                </fieldset>
              )}
              {!library && <p role="status" className="text-sm text-muted">Loading test…</p>}
            </>
          )}
          {library?.error && <p role="alert" className="text-sm text-incorrect">{library.error}</p>}
          {library?.issues && library.issues.length > 0 && (
            <ul aria-label="Test file issues" className="list-disc space-y-1 pl-5 text-sm">
              {library.issues.map((issue, i) => (
                <li key={i} className={issue.level === "error" ? "text-incorrect" : "text-muted"}>{issue.message}</li>
              ))}
            </ul>
          )}
          {test && (
            <PracticeSettings
              test={test}
              mode={mode}
              partNumber={selectedPart}
              selected={selectedNumbers}
              onMode={setMode}
              onQuestion={setQuestion}
            />
          )}
        </section>
        {test && (
          <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-4 rounded-b-2xl border-t border-edge bg-[color-mix(in_srgb,var(--bg-panel)_50%,var(--bg))] px-5 py-4 sm:px-7">
            <div className="text-sm leading-relaxed">
              <p className="font-medium">
                {mode === "exam"
                  ? test.parts.flatMap((part) => part.groups.flatMap(groupQuestionNumbers)).length + " questions · " + duration
                  : questionLabel + " · Untimed"}
              </p>
              {audioMessage && (
                <p aria-live="polite" className={audio.problem || !tracks.length ? "text-incorrect" : "text-muted"}>{audioMessage}</p>
              )}
            </div>
            <button
              type="button"
              disabled={!key || !audioReady}
              onClick={() => mode === "exam" ? setBriefing(true) : onStart()}
              className="w-full rounded-lg bg-accent px-5 py-2.5 text-sm font-semibold text-accent-fg transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50 sm:w-auto"
            >
              {mode === "question" ? "Start practice" : "Continue"}
              <span aria-hidden className="ml-2">→</span>
            </button>
          </div>
        )}
      </div>
    </StartLayout>
  );
}

function useAudioCheck(tracks: NonNullable<Test["audio"]>) {
  const [states, setStates] = useState<Record<string, number | "failed">>({});
  useEffect(() => {
    let cancelled = false;
    const elements = tracks.map(({ url }) => {
      const el = new Audio();
      const settle = (status: number | "failed") => {
        if (!cancelled) setStates((previous) => previous[url] === status ? previous : { ...previous, [url]: status });
      };
      el.preload = "auto";
      el.addEventListener("canplay", () => settle(Number.isFinite(el.duration) && el.duration > 0 ? el.duration : "failed"), { once: true });
      el.addEventListener("canplaythrough", () => settle(Number.isFinite(el.duration) && el.duration > 0 ? el.duration : "failed"), { once: true });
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
  const durations = tracks.map(({ url, endSeconds }) => {
    const duration = states[url];
    return typeof duration === "number" ? Math.min(endSeconds ?? duration, duration) : 0;
  });
  return { durations, ready: durations.every((d) => d > 0), problem: tracks.find(({ url }) => states[url] === "failed") };
}
