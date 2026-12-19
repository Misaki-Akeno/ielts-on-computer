"use client";

import { useRouter } from "next/navigation";
import { useEffect, useId, useMemo, useState, useSyncExternalStore } from "react";
import {
  getAudioCacheEntry,
  preloadAudioTrack,
  subscribeAudioCache,
  type TrackCacheEntry,
} from "@/lib/audioCache";
import { listeningTime } from "@/lib/exam";
import { loadCatalog, loadLibraryTest, type Course } from "@/lib/library";
import { findQuestion, practiceAnswerKey, selectPracticeQuestion, tracksForPart } from "@/lib/practice";
import { answeredSet, navEntries } from "@/lib/progress";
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
import { useFullscreen } from "@/lib/useFullscreen";
import { formatClock, formatDuration } from "@/lib/useTimer";
import { ExamBriefing } from "./ExamBriefing";
import { PracticeSettings, type PracticeMode } from "./PracticeSettings";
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
  const existingPhase = useTestStore((state) => state.phase);
  const existingSession = useTestStore((state) => state.session);
  const resumeSavedSession = useTestStore((state) => state.resumeSavedSession);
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
  const [confirmOverwrite, setConfirmOverwrite] = useState<"exam" | "question" | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams(window.location.search);
    const selectedQuestion = Number(params.get("question"));
    loadCatalog(controller.signal)
      .then((courses) => {
        if (controller.signal.aborted) return;
        setCourseId(params.get("course"));
        setTestId(params.get("test"));
        setMode(params.get("mode") === "question" ? "question" : "exam");
        if (Number.isInteger(selectedQuestion) && selectedQuestion > 0) setQuestion(selectedQuestion);
        setCatalog({ courses });
      })
      .catch((error: Error) => {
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
    loadLibraryTest(requestedCourse, requestedTest, controller.signal)
      .then((files) => {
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
        const issues = [
          ...validateTestInternals(paper.value),
          ...validateAgainstAnswers(paper.value, answers.value),
        ];
        const data = issues.some((issue) => issue.level === "error")
          ? undefined
          : { test: paper.value, key: answers.value };
        setLoadedTest({ ...selection, data, issues });
      })
      .catch((error: Error) => {
        if (!controller.signal.aborted) setLoadedTest({ ...selection, error: error.message });
      });
    return () => controller.abort();
  }, [requestedCourse, requestedTest, type]);

  const library =
    loadedTest?.course === requestedCourse && loadedTest?.id === requestedTest ? loadedTest : null;
  const test = library?.data?.test;
  const key = library?.data?.key;
  const firstQuestion = test ? groupQuestionNumbers(test.parts[0].groups[0])[0] : undefined;
  const choice =
    test && (findQuestion(test, question ?? 0) ?? findQuestion(test, firstQuestion ?? 0));
  const selectedNumbers = choice?.numbers ?? [];
  const selectedPart = choice?.part.part;

  const tracks = useMemo(() => {
    if (test?.type !== "listening") return NO_AUDIO;
    if (mode === "question" && selectedPart !== undefined) {
      return tracksForPart(test, selectedPart) ?? NO_AUDIO;
    }
    return test.audio ?? NO_AUDIO;
  }, [test, mode, selectedPart]);

  const audio = useAudioPreloader(tracks, test?.durationSeconds ?? 1800);
  const audioAllReady = test?.type !== "listening" || (tracks.length > 0 && audio.allReady);
  const canProceedWithPartial =
    test?.type === "listening" &&
    tracks.length > 0 &&
    !audio.allReady &&
    !audio.anyLoading &&
    audio.anyReady &&
    audio.failedTracks.length > 0;

  const section = type === "listening" ? "Listening" : "Reading";
  const questionLabel =
    selectedNumbers.length > 1
      ? "Questions " + selectedNumbers[0] + "–" + selectedNumbers.at(-1)
      : "Question " + selectedNumbers[0];

  const duration =
    test?.type === "listening"
      ? audioAllReady || canProceedWithPartial
        ? formatClock(listeningTime(audio.durations, 0, 0)) + " including check time"
        : "Loading…"
      : formatDuration(test?.durationSeconds ?? 0);

  const hasUnfinishedExam =
    existingPhase === "running" && existingSession !== null && !existingSession.endedBy;

  function requestBegin(targetMode: "exam" | "question") {
    if (hasUnfinishedExam) {
      setConfirmOverwrite(targetMode);
      return;
    }
    if (targetMode === "exam") setBriefing(true);
    else onStart();
  }

  function onStart(volume = 0.8) {
    if (!test || !key || !course || !entry) return;
    if (test.type === "listening" && !audioAllReady && !canProceedWithPartial) return;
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
      start(
        practice,
        practiceAnswerKey(key, practice),
        { returnTo: "/setup/" + type + "?" + params, mode: "question" },
        undefined,
        volume,
        paperId,
      );
    } else {
      void enter();
      start(test, key, undefined, audio.durations, volume, paperId);
    }
    setStarting(true);
    router.replace("/test");
  }

  if (starting) {
    return (
      <main className="p-8" role="status">
        Starting…
      </main>
    );
  }
  if (briefing && test && (audioAllReady || canProceedWithPartial)) {
    return (
      <ExamBriefing
        test={test}
        duration={duration}
        onStart={onStart}
        onBack={() => setBriefing(false)}
      />
    );
  }

  const unfinishedAnswered = hasUnfinishedExam
    ? answeredSet(existingSession.test, existingSession.responses).size
    : 0;
  const unfinishedTotal = hasUnfinishedExam ? navEntries(existingSession.test).length : 0;

  return (
    <StartLayout type={type} courseId={requestedCourse}>
      <h1 className="mb-6 font-serif text-4xl leading-none tracking-tight sm:mb-8 sm:text-5xl">
        {section}
      </h1>
      <div className="rounded-2xl border border-edge bg-bg shadow-sm">
        <section aria-label={section + " setup"} className="space-y-5 p-5 sm:p-7">
          {!catalog && (
            <p role="status" className="text-sm text-muted">
              Loading courses…
            </p>
          )}
          {catalog?.error && (
            <p role="alert" className="text-sm text-incorrect">
              {catalog.error}
            </p>
          )}
          {catalog && !catalog.error && !course && (
            <div>
              <h2 className="font-semibold">No {section.toLowerCase()} courses installed</h2>
              <p className="mt-2 text-sm text-muted">
                Add a course with <code>npm run library:add</code> and restart the local server.
              </p>
            </div>
          )}
          {course && (
            <>
              {courses.length > 1 ? (
                <div>
                  <label htmlFor={courseSelectId} className="block text-sm font-semibold">
                    Course
                  </label>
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
                    {courses.map((option) => (
                      <option key={option.id} value={option.id}>
                        {option.title}
                      </option>
                    ))}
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
              {!library && (
                <p role="status" className="text-sm text-muted">
                  Loading test…
                </p>
              )}
            </>
          )}
          {library?.error && (
            <p role="alert" className="text-sm text-incorrect">
              {library.error}
            </p>
          )}
          {library?.issues && library.issues.length > 0 && (
            <ul aria-label="Test file issues" className="list-disc space-y-1 pl-5 text-sm">
              {library.issues.map((issue, i) => (
                <li key={i} className={issue.level === "error" ? "text-incorrect" : "text-muted"}>
                  {issue.message}
                </li>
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

          {test?.type === "listening" && tracks.length > 0 && (
            <AudioPreloadPanel
              title={`Listening · ${entry?.label ?? test.title}`}
              tracks={tracks}
              items={audio.items}
              onRetry={audio.retryTrack}
              onRetryAll={audio.retryFailed}
              isFormal={mode === "exam"}
            />
          )}
        </section>

        {test && (
          <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-4 rounded-b-2xl border-t border-edge bg-[color-mix(in_srgb,var(--bg-panel)_50%,var(--bg))] px-5 py-4 sm:px-7">
            <div className="text-sm leading-relaxed">
              <p className="font-medium">
                {mode === "exam"
                  ? test.parts.flatMap((part) => part.groups.flatMap(groupQuestionNumbers)).length +
                    " questions · " +
                    duration
                  : questionLabel + " · Untimed"}
              </p>
              {test.type === "listening" && !audioAllReady && (
                <p
                  aria-live="polite"
                  className={audio.failedTracks.length > 0 ? "text-incorrect" : "text-muted"}
                >
                  {audio.failedTracks.length > 0
                    ? `${audio.failedTracks.length} 段音频加载失败，可单独重试${canProceedWithPartial ? "，或跳过失败段继续" : ""}。`
                    : `正在预缓存音频（${audio.readyCount}/${tracks.length} 已就绪）…`}
                </p>
              )}
              {test.type === "listening" && audioAllReady && tracks.length > 0 && (
                <p className="text-xs text-correct">
                  {audio.allBlobCached
                    ? "全部音频已完整缓存至本地内存，考试中途不受网络波动影响。"
                    : "全部音频已预缓冲就绪。"}
                </p>
              )}
            </div>
            <div className="flex w-full flex-wrap items-center justify-end gap-2 sm:w-auto">
              {canProceedWithPartial && (
                <button
                  type="button"
                  onClick={() => requestBegin(mode)}
                  className="rounded-lg border border-edge-strong bg-bg px-4 py-2.5 text-sm font-medium hover:border-accent"
                >
                  仍要继续 →
                </button>
              )}
              <button
                type="button"
                disabled={!key || !audioAllReady}
                onClick={() => requestBegin(mode)}
                className="w-full rounded-lg bg-accent px-5 py-2.5 text-sm font-semibold text-accent-fg transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50 sm:w-auto"
              >
                {mode === "question" ? "Start practice" : "Continue"}
                <span aria-hidden className="ml-2">
                  →
                </span>
              </button>
            </div>
          </div>
        )}
      </div>

      {confirmOverwrite && hasUnfinishedExam && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="overwrite-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
        >
          <div className="w-full max-w-md rounded-2xl border border-edge bg-bg p-6 shadow-xl">
            <h2 id="overwrite-title" className="text-lg font-bold">
              检测到未完成的考试记录
            </h2>
            <p className="mt-2 text-sm leading-relaxed text-muted">
              你当前有一场未完成的考试：
              <strong className="text-fg"> {existingSession.test.title} </strong>
              （已作答 {unfinishedAnswered}/{unfinishedTotal} 题）。
            </p>
            <p className="mt-2 text-sm text-muted">
              开始新考试将会覆盖当前未完成的答题进度（已提交的历史成绩不会受影响）。是否继续？
            </p>
            <div className="mt-5 flex flex-wrap justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmOverwrite(null)}
                className="rounded-lg border border-edge px-3.5 py-2 text-sm font-medium hover:border-edge-strong"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => {
                  setConfirmOverwrite(null);
                  resumeSavedSession();
                  router.push("/test");
                }}
                className="rounded-lg border border-accent px-3.5 py-2 text-sm font-semibold text-accent hover:bg-panel"
              >
                继续上次考试
              </button>
              <button
                type="button"
                onClick={() => {
                  const target = confirmOverwrite;
                  setConfirmOverwrite(null);
                  if (target === "exam") setBriefing(true);
                  else onStart();
                }}
                className="rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-accent-fg"
              >
                覆盖并开始
              </button>
            </div>
          </div>
        </div>
      )}
    </StartLayout>
  );
}

function AudioPreloadPanel({
  title,
  tracks,
  items,
  onRetry,
  onRetryAll,
  isFormal,
}: {
  title: string;
  tracks: NonNullable<Test["audio"]>;
  items: TrackCacheEntry[];
  onRetry: (url: string) => void;
  onRetryAll: () => void;
  isFormal: boolean;
}) {
  const failedCount = items.filter((item) => item.status === "failed").length;

  return (
    <div className="rounded-xl border border-edge bg-panel/60 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold">{title}</h3>
          <p className="text-xs text-muted">
            {isFormal ? "正式模考前预缓存全部音频，减少中途断流风险" : "按当前题所属段落预加载音频"}
          </p>
        </div>
        {failedCount > 1 && (
          <button
            type="button"
            onClick={onRetryAll}
            className="rounded-md border border-edge-strong bg-bg px-2.5 py-1 text-xs font-semibold hover:border-accent"
          >
            全部重试 ({failedCount})
          </button>
        )}
      </div>

      <ul className="mt-3 divide-y divide-edge/70 text-sm">
        {tracks.map((track, idx) => {
          const item = items[idx] ?? getAudioCacheEntry(track.url);
          const durationSec =
            item.duration > 0 ? Math.min(track.endSeconds ?? item.duration, item.duration) : 0;
          return (
            <li key={`${track.part}-${track.url}`} className="flex items-center justify-between gap-3 py-2">
              <div className="flex min-w-0 items-center gap-2.5">
                <span
                  aria-hidden
                  className={
                    item.status === "ready"
                      ? "font-bold text-correct"
                      : item.status === "failed"
                        ? "font-bold text-incorrect"
                        : "inline-block animate-spin text-muted"
                  }
                >
                  {item.status === "ready" ? "✓" : item.status === "failed" ? "!" : "⟳"}
                </span>
                <span className="font-medium">Part {track.part}</span>
                {item.status === "ready" && (
                  <span className="text-xs text-correct">
                    Ready
                    {item.cachedMode === "blob" ? " · 已缓存" : " · 已缓冲"}
                    {durationSec > 0 ? ` (${formatClock(Math.round(durationSec))})` : ""}
                  </span>
                )}
                {(item.status === "loading" || item.status === "idle") && (
                  <span className="text-xs text-muted">
                    Loading… {item.progress > 0 ? `${item.progress}%` : ""}
                  </span>
                )}
                {item.status === "failed" && (
                  <span className="truncate text-xs text-incorrect">
                    Failed{item.error ? ` · ${item.error}` : ""}
                  </span>
                )}
              </div>

              <div className="flex shrink-0 items-center gap-2">
                {(item.status === "loading" || item.status === "idle") && (
                  <div className="h-1.5 w-20 overflow-hidden rounded-full bg-edge/60">
                    <div
                      className="h-full rounded-full bg-accent transition-[width] duration-200"
                      style={{ width: `${Math.max(8, item.progress)}%` }}
                    />
                  </div>
                )}
                {item.status === "failed" && (
                  <button
                    type="button"
                    onClick={() => onRetry(track.url)}
                    className="rounded-md border border-edge-strong bg-bg px-2.5 py-1 text-xs font-semibold hover:border-accent"
                  >
                    Retry
                  </button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function useAudioPreloader(tracks: NonNullable<Test["audio"]>, fallbackTotalSeconds: number) {
  // Re-render whenever any entry in the global audio cache changes.
  const cacheVersion = useSyncExternalStore(
    subscribeAudioCache,
    () =>
      tracks
        .map((t) => {
          const e = getAudioCacheEntry(t.url);
          return `${t.url}:${e.status}:${e.progress}:${e.duration}:${e.cachedMode}`;
        })
        .join("|"),
    () => "",
  );

  useEffect(() => {
    if (tracks.length === 0) return;
    let cancelled = false;
    const queue = tracks.map((t) => t.url);
    const concurrency = 2;

    async function worker() {
      while (!cancelled && queue.length > 0) {
        const url = queue.shift();
        if (!url) break;
        const current = getAudioCacheEntry(url);
        if (current.status === "ready" || current.status === "loading") continue;
        await preloadAudioTrack(url);
      }
    }

    const workers = Array.from({ length: Math.min(concurrency, tracks.length) }, () => worker());
    void Promise.all(workers);

    return () => {
      cancelled = true;
    };
  }, [tracks]);

  const items = useMemo(
    () => tracks.map((t) => getAudioCacheEntry(t.url)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [tracks, cacheVersion],
  );

  const fallbackPerTrack =
    tracks.length > 0 ? Math.max(60, (fallbackTotalSeconds - 120) / tracks.length) : 0;

  const durations = tracks.map((track, idx) => {
    const entry = items[idx];
    if (entry?.status === "ready" && entry.duration > 0) {
      return Math.min(track.endSeconds ?? entry.duration, entry.duration);
    }
    return track.endSeconds ?? fallbackPerTrack;
  });

  const readyCount = items.filter((item) => item.status === "ready").length;
  const anyReady = readyCount > 0;
  const allReady = tracks.length > 0 && readyCount === tracks.length;
  const anyLoading = items.some((item) => item.status === "loading" || item.status === "idle");
  const allBlobCached = allReady && items.every((item) => item.cachedMode === "blob");
  const failedTracks = tracks.filter((_, idx) => items[idx]?.status === "failed");

  return {
    items,
    durations,
    readyCount,
    anyReady,
    allReady,
    anyLoading,
    allBlobCached,
    failedTracks,
    retryTrack: (url: string) => {
      void preloadAudioTrack(url, { force: true });
    },
    retryFailed: () => {
      for (const track of failedTracks) {
        void preloadAudioTrack(track.url, { force: true });
      }
    },
  };
}
