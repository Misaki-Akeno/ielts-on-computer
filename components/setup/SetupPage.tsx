"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useId, useMemo, useState, useSyncExternalStore } from "react";
import {
  getAudioCacheEntry,
  preloadAudioTrack,
  subscribeAudioCache,
  type TrackCacheEntry,
} from "@/lib/audioCache";
import { formatBand } from "@/lib/bandTables";
import { listeningTime, partDisplayLabel } from "@/lib/exam";
import { loadCatalog, loadLibraryTest, type Course } from "@/lib/library";
import {
  buildPaperHistoryIndex,
  findNextUnattemptedPaper,
  formatAttemptTimestamp,
  mergePendingAttempt,
  shouldWarnRetake,
  type AttemptSummary,
  type PaperHistorySummary,
  type UnattemptedPaperTarget,
} from "@/lib/paperHistory";
import { loadAttemptSummaries } from "@/lib/persistence";
import { practiceAnswerKey, selectPracticePart, tracksForPart } from "@/lib/practice";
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
import { score } from "@/lib/scoring";
import { NO_AUDIO, useTestStore } from "@/lib/store";
import { useFullscreen } from "@/lib/useFullscreen";
import { formatClock, formatDuration } from "@/lib/useTimer";
import { ExamBriefing } from "./ExamBriefing";
import { PracticeSettings, type PartProgressMap, type PracticeMode } from "./PracticeSettings";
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
  const startPartTest = useTestStore((state) => state.startPartTest);
  const selectPartToWork = useTestStore((state) => state.selectPartToWork);
  const openPartHub = useTestStore((state) => state.openPartHub);
  const reset = useTestStore((state) => state.reset);
  const existingPhase = useTestStore((state) => state.phase);
  const existingSession = useTestStore((state) => state.session);
  const pendingSubmission = useTestStore((state) => state.pendingSubmission);
  const resumeSavedSession = useTestStore((state) => state.resumeSavedSession);
  const courseSelectId = useId();
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [loadedTest, setLoadedTest] = useState<LoadedTest | null>(null);
  const [courseId, setCourseId] = useState<string | null>(null);
  const [testId, setTestId] = useState<string | null>(null);
  const [mode, setMode] = useState<PracticeMode>("exam");
  const [partChoice, setPartChoice] = useState<number | null>(null);
  const { enter } = useFullscreen();
  const [briefing, setBriefing] = useState(false);
  const [starting, setStarting] = useState(false);
  const [confirmOverwrite, setConfirmOverwrite] = useState<PracticeMode | null>(null);
  const [confirmRetake, setConfirmRetake] = useState<PracticeMode | null>(null);
  const [confirmAbandonSamePaper, setConfirmAbandonSamePaper] = useState(false);
  const [rawAttempts, setRawAttempts] = useState<AttemptSummary[]>([]);
  const [historyStatus, setHistoryStatus] = useState<"loading" | "ready" | "unconfigured" | "error">("loading");
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [historyReloadKey, setHistoryReloadKey] = useState(0);

  const retryHistory = useCallback(() => {
    setHistoryStatus("loading");
    setHistoryError(null);
    setHistoryReloadKey((k) => k + 1);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    loadAttemptSummaries(type, controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        setRawAttempts(res.attempts);
        setHistoryStatus(res.configured ? "ready" : "unconfigured");
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setHistoryStatus("error");
        setHistoryError(err instanceof Error ? err.message : "无法获取历史成绩");
      });
    return () => controller.abort();
  }, [type, historyReloadKey]);

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams(window.location.search);
    const requestedPart = Number(params.get("part"));
    const requestedMode = params.get("mode");
    loadCatalog(controller.signal)
      .then((courses) => {
        if (controller.signal.aborted) return;
        setCourseId(params.get("course"));
        setTestId(params.get("test"));
        setMode(requestedMode === "part" || requestedMode === "question" ? "part" : "exam");
        if (Number.isInteger(requestedPart) && requestedPart > 0) setPartChoice(requestedPart);
        setCatalog({ courses });
      })
      .catch((error: Error) => {
        if (!controller.signal.aborted) setCatalog({ courses: [], error: error.message });
      });
    return () => controller.abort();
  }, []);

  const courses = useMemo(
    () => catalog?.courses.filter((entry) => entry.tests.some((test) => test.type === type)) ?? [],
    [catalog, type],
  );
  const course = courses.find((entry) => entry.id === courseId) ?? courses[0];
  const choices = course?.tests.filter((entry) => entry.type === type) ?? [];
  const entry = choices.find((entry) => entry.id === testId) ?? choices[0];
  const requestedCourse = course?.id;
  const requestedTest = entry?.id;

  const currentPaperId = course && entry ? `${course.id}/${entry.id}` : undefined;
  const library =
    loadedTest?.course === requestedCourse && loadedTest?.id === requestedTest ? loadedTest : null;
  const test = library?.data?.test;
  const key = library?.data?.key;

  const loadedTestTitle = test?.title;
  const loadedTitles = useMemo(
    () => (currentPaperId && loadedTestTitle ? { [currentPaperId]: loadedTestTitle } : undefined),
    [currentPaperId, loadedTestTitle],
  );
  const allAttempts = useMemo(
    () => mergePendingAttempt(rawAttempts, pendingSubmission, type),
    [rawAttempts, pendingSubmission, type],
  );
  const historyIndex = useMemo(
    () => buildPaperHistoryIndex(allAttempts, courses, type, loadedTitles),
    [allAttempts, courses, type, loadedTitles],
  );
  const currentPaperHistory = currentPaperId ? historyIndex.byPaperId[currentPaperId] : undefined;
  const nextUnattempted = findNextUnattemptedPaper(
    courses,
    type,
    historyIndex.byPaperId,
    requestedCourse,
    requestedTest,
  );
  const anyChoiceHasHistory = Boolean(
    course && choices.some((opt) => Boolean(historyIndex.byPaperId[`${course.id}/${opt.id}`])),
  );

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

  const hasUnfinishedExam =
    existingPhase === "running" && existingSession !== null && !existingSession.endedBy;
  const samePaperPartSession =
    hasUnfinishedExam &&
    Boolean(existingSession.partSession) &&
    existingSession.paperId === currentPaperId
      ? existingSession
      : null;

  const completedPartSet = useMemo(
    () => new Set(samePaperPartSession?.partSession?.completedParts ?? []),
    [samePaperPartSession],
  );

  const partProgress = useMemo<PartProgressMap | undefined>(() => {
    if (!test || !samePaperPartSession) return undefined;
    const map: PartProgressMap = {};
    for (const part of test.parts) {
      const partTest = selectPracticePart(test, part.part);
      const total = part.groups.flatMap(groupQuestionNumbers).length;
      const answered = partTest ? answeredSet(partTest, samePaperPartSession.responses).size : 0;
      const completed = completedPartSet.has(part.part);
      let partScore: { raw: number; total: number } | undefined;
      if (completed && partTest && key) {
        const rep = score(partTest, practiceAnswerKey(key, partTest), samePaperPartSession.responses);
        partScore = { raw: rep.raw, total: rep.total };
      }
      map[part.part] = { completed, answered, total, score: partScore };
    }
    return map;
  }, [test, key, samePaperPartSession, completedPartSet]);

  const firstRemainingPart =
    test?.parts.find((p) => !completedPartSet.has(p.part))?.part ?? test?.parts[0]?.part ?? 1;
  const selectedPart =
    test &&
    partChoice !== null &&
    test.parts.some((p) => p.part === partChoice) &&
    !completedPartSet.has(partChoice)
      ? partChoice
      : firstRemainingPart;
  const activePartObj = test?.parts.find((p) => p.part === selectedPart) ?? test?.parts[0];
  const selectedPartNumbers = activePartObj
    ? activePartObj.groups.flatMap(groupQuestionNumbers)
    : [];

  const tracks = useMemo(() => {
    if (test?.type !== "listening") return NO_AUDIO;
    if (mode === "part") {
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
  const partRangeLabel =
    selectedPartNumbers.length > 0
      ? `Q${selectedPartNumbers[0]}–${selectedPartNumbers[selectedPartNumbers.length - 1]}`
      : "";
  const selectedPartLabel = activePartObj
    ? `${partDisplayLabel(activePartObj, type)}${partRangeLabel ? ` (${partRangeLabel})` : ""}`
    : `Part ${selectedPart}`;

  const duration =
    test?.type === "listening"
      ? audioAllReady || canProceedWithPartial
        ? formatClock(listeningTime(audio.durations, 0, 0)) + " including check time"
        : "Loading…"
      : formatDuration(test?.durationSeconds ?? 0);

  function proceedAfterRetakeCheck(targetMode: PracticeMode) {
    if (hasUnfinishedExam) {
      setConfirmOverwrite(targetMode);
      return;
    }
    if (targetMode === "exam") setBriefing(true);
    else onStart();
  }

  function requestBegin(targetMode: PracticeMode) {
    // Continuing an active single-part session on the exact same test needs no overwrite or retake confirmation.
    if (targetMode === "part" && samePaperPartSession) {
      onStart();
      return;
    }
    if (shouldWarnRetake(currentPaperHistory, targetMode, selectedPart)) {
      setConfirmRetake(targetMode);
      return;
    }
    proceedAfterRetakeCheck(targetMode);
  }

  function switchToPaper(target: UnattemptedPaperTarget) {
    setCourseId(target.courseId);
    setTestId(target.testId);
    setPartChoice(null);
    setConfirmRetake(null);
    setConfirmAbandonSamePaper(false);
  }

  function onStart(volume = 0.8) {
    if (!test || !key || !course || !entry) return;
    if (test.type === "listening" && !audioAllReady && !canProceedWithPartial) return;
    const paperId = course.id + "/" + entry.id;
    if (mode === "part") {
      if (samePaperPartSession) {
        resumeSavedSession();
        selectPartToWork(selectedPart);
      } else {
        const params = new URLSearchParams({
          mode: "part",
          part: String(selectedPart),
          course: course.id,
          test: entry.id,
        });
        startPartTest(
          test,
          key,
          selectedPart,
          "/setup/" + type + "?" + params,
          volume,
          paperId,
        );
      }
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
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <label htmlFor={courseSelectId} className="block text-sm font-semibold">
                      Course
                    </label>
                    {historyStatus === "ready" && historyIndex.totalTests > 0 && (
                      <span className="text-xs text-muted">
                        已刷 {historyIndex.totalDoneTests}/{historyIndex.totalTests} 套
                        {historyIndex.totalUnattemptedTests > 0
                          ? ` · 剩余 ${historyIndex.totalUnattemptedTests} 套未刷`
                          : " · 全部已刷"}
                      </span>
                    )}
                  </div>
                  <select
                    id={courseSelectId}
                    value={course.id}
                    onChange={(event) => {
                      setCourseId(event.target.value);
                      setTestId(null);
                      setPartChoice(null);
                      setConfirmRetake(null);
                      setConfirmAbandonSamePaper(false);
                    }}
                    className="mt-2 w-full rounded-lg px-3 py-2.5 text-sm"
                  >
                    {courses.map((option) => {
                      const stat = historyIndex.byCourseId[option.id];
                      const suffix =
                        stat && stat.doneTests > 0
                          ? stat.doneTests >= stat.totalTests
                            ? `（已全刷 ${stat.doneTests}/${stat.totalTests}）`
                            : `（已刷 ${stat.doneTests}/${stat.totalTests}）`
                          : "";
                      return (
                        <option key={option.id} value={option.id}>
                          {option.title}
                          {suffix}
                        </option>
                      );
                    })}
                  </select>
                </div>
              ) : (
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h2 className="text-lg font-semibold tracking-tight">{course.title}</h2>
                  {historyStatus === "ready" && historyIndex.totalTests > 0 && (
                    <span className="text-xs text-muted">
                      已刷 {historyIndex.totalDoneTests}/{historyIndex.totalTests} 套
                    </span>
                  )}
                </div>
              )}
              {choices.length > 1 && (
                <fieldset className="min-w-0">
                  <legend className="mb-2 text-sm font-semibold">Test</legend>
                  <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,6.5rem),1fr))] gap-2">
                    {choices.map((option) => {
                      const optPaperId = `${course.id}/${option.id}`;
                      const optHist = historyIndex.byPaperId[optPaperId];
                      const isPressed = entry.id === option.id;
                      const statusTag = optHist?.hasFormal && optHist.latestFormal
                        ? `✓ ${formatBand(optHist.latestFormal.band)}分`
                        : optHist
                          ? `练过 ${optHist.attempts.length}次`
                          : anyChoiceHasHistory
                            ? "未刷"
                            : null;

                      return (
                        <button
                          key={option.id}
                          type="button"
                          aria-pressed={isPressed}
                          onClick={() => {
                            if (entry.id !== option.id) {
                              setPartChoice(null);
                              setConfirmRetake(null);
                              setConfirmAbandonSamePaper(false);
                            }
                            setTestId(option.id);
                          }}
                          className="flex flex-col items-center justify-center rounded-lg border border-edge px-3 py-2 text-sm font-medium hover:border-accent aria-pressed:border-accent aria-pressed:bg-[color-mix(in_srgb,var(--accent)_6%,var(--bg))] aria-pressed:font-semibold aria-pressed:text-accent"
                        >
                          <span>{option.label}</span>
                          {statusTag && (
                            <span
                              className={
                                "mt-0.5 text-[11px] font-medium " +
                                (optHist?.hasFormal
                                  ? "text-correct"
                                  : optHist
                                    ? "text-accent"
                                    : "text-muted")
                              }
                            >
                              {statusTag}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </fieldset>
              )}

              {historyStatus === "error" && (
                <div
                  role="alert"
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-edge-strong bg-panel px-4 py-2.5 text-xs text-muted"
                >
                  <span>历史成绩检测失败（{historyError ?? "网络异常"}），暂时无法判断是否刷过此题。</span>
                  <button
                    type="button"
                    onClick={retryHistory}
                    className="rounded-md border border-edge-strong bg-bg px-2.5 py-1 font-medium text-fg hover:border-accent"
                  >
                    重试检测
                  </button>
                </div>
              )}

              {currentPaperHistory && (
                <PaperHistoryBanner
                  history={currentPaperHistory}
                  nextUnattempted={nextUnattempted}
                  onSwitchUnattempted={switchToPaper}
                />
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
              selectedPart={selectedPart}
              partProgress={partProgress}
              partHistory={currentPaperHistory?.partHistory}
              onMode={setMode}
              onPart={setPartChoice}
            />
          )}

          {mode === "part" && samePaperPartSession && test && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-accent/50 bg-[color-mix(in_srgb,var(--accent)_5%,var(--bg))] px-4 py-3 text-sm">
              <div className="space-y-0.5">
                <p className="font-semibold text-accent">
                  当前试卷有进行中的分 Part 测试（已完成{" "}
                  {samePaperPartSession.partSession?.completedParts.length ?? 0}/{test.parts.length}）
                </p>
                <p className="text-xs text-muted">
                  选择上方任意未完成的 {type === "reading" ? "Passage" : "Part"} 即可继续并合并为同一份完整成绩。
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {(samePaperPartSession.partSession?.completedParts.length ?? 0) > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      resumeSavedSession();
                      openPartHub();
                      router.push("/test?review=1");
                    }}
                    className="rounded-lg border border-accent bg-bg px-3 py-1.5 text-xs font-semibold text-accent hover:bg-panel"
                  >
                    复盘已完成部分
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    resumeSavedSession();
                    openPartHub();
                    router.push("/test");
                  }}
                  className="rounded-lg border border-edge-strong bg-bg px-3 py-1.5 text-xs font-medium hover:border-accent"
                >
                  查看进度总览
                </button>
                {confirmAbandonSamePaper ? (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        reset();
                        setConfirmAbandonSamePaper(false);
                      }}
                      className="rounded-lg border border-incorrect px-3 py-1.5 text-xs font-semibold text-incorrect hover:bg-panel"
                    >
                      确认放弃
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmAbandonSamePaper(false)}
                      className="rounded-lg border border-edge px-2.5 py-1.5 text-xs text-muted hover:text-fg"
                    >
                      取消
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmAbandonSamePaper(true)}
                    className="rounded-lg border border-edge px-3 py-1.5 text-xs font-medium text-muted hover:border-incorrect hover:text-incorrect"
                  >
                    放弃本次测试
                  </button>
                )}
              </div>
            </div>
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
                  : `${selectedPartLabel} · 不限时`}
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
                {mode === "part"
                  ? samePaperPartSession
                    ? `继续 ${activePartObj ? partDisplayLabel(activePartObj, type) : `Part ${selectedPart}`}`
                    : `Start ${activePartObj ? partDisplayLabel(activePartObj, type) : `Part ${selectedPart}`}`
                  : "Continue"}
                <span aria-hidden className="ml-2">
                  →
                </span>
              </button>
            </div>
          </div>
        )}
      </div>

      {confirmRetake && currentPaperHistory && course && entry && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="retake-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
        >
          <div className="w-full max-w-md rounded-2xl border border-edge bg-bg p-6 shadow-xl">
            <h2 id="retake-title" className="text-lg font-bold">
              {confirmRetake === "part"
                ? `该 ${type === "reading" ? "Passage" : "Part"} 已有历史记录，确认重刷？`
                : "该试题已有历史成绩，确认重刷？"}
            </h2>
            <p className="mt-2 text-sm leading-relaxed text-muted">
              当前所选试卷为
              <strong className="text-fg">
                {" "}
                {course.title} · {entry.label}
              </strong>
              {confirmRetake === "part" && activePartObj
                ? `（${partDisplayLabel(activePartObj, type)}）`
                : ""}
              。
            </p>
            <div className="mt-3 rounded-xl border border-edge bg-panel px-3.5 py-2.5 text-xs leading-relaxed">
              {currentPaperHistory.latestFormal ? (
                <>
                  <p className="font-semibold text-fg">
                    已完成 {currentPaperHistory.formalAttempts.length} 次完整模考
                    {currentPaperHistory.practiceAttempts.length > 0
                      ? ` · ${currentPaperHistory.practiceAttempts.length} 次练习/重做`
                      : ""}
                  </p>
                  <p className="mt-0.5 text-muted">
                    最近一次：Band {formatBand(currentPaperHistory.latestFormal.band)}（
                    {currentPaperHistory.latestFormal.raw}/{currentPaperHistory.latestFormal.total}）·{" "}
                    {formatAttemptTimestamp(currentPaperHistory.latestFormal.finishedAt)}
                  </p>
                  {currentPaperHistory.formalAttempts.length > 1 && currentPaperHistory.bestFormal && (
                    <p className="mt-0.5 text-muted">
                      历史最高：Band {formatBand(currentPaperHistory.bestFormal.band)}（
                      {currentPaperHistory.bestFormal.raw}/{currentPaperHistory.bestFormal.total}）
                    </p>
                  )}
                </>
              ) : (
                currentPaperHistory.latestAttempt && (
                  <>
                    <p className="font-semibold text-fg">
                      已有 {currentPaperHistory.attempts.length} 次练习 / 错题重做记录
                    </p>
                    <p className="mt-0.5 text-muted">
                      最近一次：{currentPaperHistory.latestAttempt.raw}/
                      {currentPaperHistory.latestAttempt.total}（
                      {currentPaperHistory.latestAttempt.isRedo ? "错题重做" : "练习"}）·{" "}
                      {formatAttemptTimestamp(currentPaperHistory.latestAttempt.finishedAt)}
                    </p>
                  </>
                )
              )}
              {confirmRetake === "part" && currentPaperHistory.partHistory[selectedPart] && (
                <p className="mt-1 border-t border-edge pt-1 text-muted">
                  当前 {type === "reading" ? "Passage" : "Part"} {selectedPart} 历史成绩：
                  {currentPaperHistory.partHistory[selectedPart].latestCorrect}/
                  {currentPaperHistory.partHistory[selectedPart].latestTotal}（刷过{" "}
                  {currentPaperHistory.partHistory[selectedPart].attemptsCount} 次）
                </p>
              )}
            </div>
            <p className="mt-2.5 text-xs leading-relaxed text-muted">
              重复作答不会覆盖初刷正确率统计；如果希望刷全新的未做真题，可直接切换下一套未刷试卷。
            </p>
            <div className="mt-5 flex flex-wrap justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmRetake(null)}
                className="rounded-lg border border-edge px-3.5 py-2 text-sm font-medium hover:border-edge-strong"
              >
                取消
              </button>
              {nextUnattempted && (
                <button
                  type="button"
                  onClick={() => switchToPaper(nextUnattempted)}
                  className="rounded-lg border border-accent px-3.5 py-2 text-sm font-semibold text-accent hover:bg-panel"
                >
                  换一套未刷的题
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  const target = confirmRetake;
                  setConfirmRetake(null);
                  proceedAfterRetakeCheck(target);
                }}
                className="rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-accent-fg"
              >
                仍然重刷
              </button>
            </div>
          </div>
        </div>
      )}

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

function PaperHistoryBanner({
  history,
  nextUnattempted,
  onSwitchUnattempted,
}: {
  history: PaperHistorySummary;
  nextUnattempted: UnattemptedPaperTarget | null;
  onSwitchUnattempted: (target: UnattemptedPaperTarget) => void;
}) {
  const latestFormal = history.latestFormal;
  const bestFormal = history.bestFormal;
  const latestAny = history.latestAttempt;

  return (
    <div
      role="status"
      aria-live="polite"
      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-edge-strong bg-[var(--warn-bg)] px-4 py-3 text-sm text-[var(--warn-fg)]"
    >
      <div className="min-w-0 space-y-0.5">
        <p className="font-semibold">
          {history.hasFormal
            ? `已检测到该试卷的历史成绩（${history.formalAttempts.length} 次模考${
                history.practiceAttempts.length > 0
                  ? ` · ${history.practiceAttempts.length} 次练习/重做`
                  : ""
              }）`
            : `已检测到该试卷的历史练习记录（共 ${history.attempts.length} 次）`}
        </p>
        {latestFormal ? (
          <p className="text-xs opacity-90">
            最近一次：Band {formatBand(latestFormal.band)}（{latestFormal.raw}/{latestFormal.total}
            ）· {formatAttemptTimestamp(latestFormal.finishedAt)}
            {history.formalAttempts.length > 1 && bestFormal
              ? ` · 最高 Band ${formatBand(bestFormal.band)}（${bestFormal.raw}/${bestFormal.total}）`
              : ""}
          </p>
        ) : (
          latestAny && (
            <p className="text-xs opacity-90">
              最近一次：{latestAny.raw}/{latestAny.total}（
              {latestAny.isRedo ? "错题重做" : "练习"}）·{" "}
              {formatAttemptTimestamp(latestAny.finishedAt)}
            </p>
          )
        )}
        {!nextUnattempted && (
          <p className="text-xs opacity-80">当前科目题库中所有试卷均已有作答记录。</p>
        )}
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-2">
        {nextUnattempted && (
          <button
            type="button"
            onClick={() => onSwitchUnattempted(nextUnattempted)}
            title={`切换到 ${nextUnattempted.courseTitle} · ${nextUnattempted.testLabel}`}
            className="rounded-lg border border-edge-strong bg-bg px-3 py-1.5 text-xs font-semibold text-fg hover:border-accent"
          >
            换一套未刷的题
          </button>
        )}
        <Link
          href="/history?tab=history"
          className="rounded-lg border border-edge-strong bg-bg px-3 py-1.5 text-xs font-medium text-fg hover:border-accent"
        >
          查看历史成绩
        </Link>
      </div>
    </div>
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
            {isFormal ? "正式模考前预缓存全部音频，减少中途断流风险" : "按当前所选 Part 预加载音频"}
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
