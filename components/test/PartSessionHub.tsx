"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import {
  categoryLabel,
  formatMinutesSeconds,
  mistakeKey,
  type MistakeItem,
} from "@/lib/analytics";
import {
  getAudioCacheEntry,
  preloadAudioTrack,
  subscribeAudioCache,
  type TrackStatus,
} from "@/lib/audioCache";
import { partDisplayLabel } from "@/lib/exam";
import {
  deleteMistake,
  listMistakes,
  saveMistakes,
} from "@/lib/persistence";
import {
  practiceAnswerKey,
  selectPracticePart,
  selectPracticeParts,
  tracksForPart,
} from "@/lib/practice";
import { answeredSet } from "@/lib/progress";
import { groupQuestionNumbers, type Part } from "@/lib/schema";
import { score, type QuestionResult } from "@/lib/scoring";
import { useTestStore, type Session } from "@/lib/store";
import { ExamReviewPane } from "@/components/results/ExamReviewPane";
import { buildMistakeItem } from "@/components/results/ResultsScreen";
import { ReviewAudioPlayer } from "@/components/results/ReviewAudioPlayer";
import { ReviewCopy } from "@/components/results/ReviewCopy";
import { TranscriptPane } from "@/components/results/TranscriptPane";
import { Modal } from "./Modal";

export function PartSessionHub({
  session,
  initialReview = false,
  onConsumedInitialReview,
}: {
  session: Session;
  initialReview?: boolean;
  onConsumedInitialReview?: () => void;
}) {
  const router = useRouter();
  const selectPartToWork = useTestStore((s) => s.selectPartToWork);
  const reset = useTestStore((s) => s.reset);
  const partSession = session.partSession;
  const completedParts = useMemo(
    () => partSession?.completedParts ?? [],
    [partSession?.completedParts],
  );
  const completedSet = useMemo(() => new Set(completedParts), [completedParts]);

  const { test, key, responses } = session;
  const totalParts = test.parts.length;
  const completedCount = completedSet.size;
  const remainingParts = useMemo(
    () => test.parts.filter((p) => !completedSet.has(p.part)),
    [test.parts, completedSet],
  );
  const nextPart = remainingParts[0];

  const completedTest = useMemo(
    () => (completedParts.length > 0 ? selectPracticeParts(test, completedParts) : undefined),
    [test, completedParts],
  );
  const completedReport = useMemo(() => {
    if (!completedTest) return null;
    return score(completedTest, practiceAnswerKey(key, completedTest), responses);
  }, [completedTest, key, responses]);

  const wrongQuestions = useMemo(
    () => (completedReport ? completedReport.questions.filter((q) => !q.correct) : []),
    [completedReport],
  );

  const [expandedReviewPart, setExpandedReviewPart] = useState<number | null>(
    partSession?.lastCompletedPart ?? null,
  );
  const [expandedTranscriptPart, setExpandedTranscriptPart] = useState<number | null>(null);
  const [confirmAbandon, setConfirmAbandon] = useState(false);
  const [reviewQuestion, setReviewQuestion] = useState<number | null>(() => {
    if (!completedReport || completedReport.questions.length === 0) return null;
    if (initialReview) {
      return wrongQuestions[0]?.n ?? completedReport.questions[0]?.n ?? null;
    }
    if (typeof window === "undefined") return null;
    const params = new URLSearchParams(window.location.search);
    if (params.get("review") !== "1") return null;
    const requestedQ = Number(params.get("q"));
    const requestedPart = Number(params.get("part"));
    return (
      (Number.isInteger(requestedQ)
        ? completedReport.questions.find((q) => q.n === requestedQ)?.n
        : undefined) ??
      (Number.isInteger(requestedPart)
        ? (completedReport.questions.find((q) => q.part === requestedPart && !q.correct)?.n ??
          completedReport.questions.find((q) => q.part === requestedPart)?.n)
        : undefined) ??
      wrongQuestions[0]?.n ??
      completedReport.questions[0]?.n ??
      null
    );
  });
  const [mistakeMap, setMistakeMap] = useState<Map<string, MistakeItem>>(new Map());
  const [statusNotice, setStatusNotice] = useState<string | null>(null);

  // Clean up one-shot review triggers (?review=1 or initialReview prop) after mount.
  useEffect(() => {
    if (initialReview) {
      onConsumedInitialReview?.();
    }
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    if (params.get("review") !== "1") return;
    params.delete("review");
    params.delete("q");
    params.delete("part");
    const nextSearch = params.toString();
    const nextUrl = window.location.pathname + (nextSearch ? `?${nextSearch}` : "");
    window.history.replaceState(null, "", nextUrl);
  }, [initialReview, onConsumedInitialReview]);

  // Load existing mistake notebook entries from Neon so buttons reflect live state.
  useEffect(() => {
    let active = true;
    listMistakes()
      .then((all) => {
        if (!active) return;
        setMistakeMap(new Map(all.map((m) => [m.id, m])));
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [session.attemptId, completedCount]);

  const mistakeNumbers = useMemo(() => {
    const matched = new Set<number>();
    if (!completedReport) return matched;
    for (const q of completedReport.questions) {
      const id = mistakeKey(session.paperId, test.title, q.n);
      if (mistakeMap.has(id)) matched.add(q.n);
    }
    return matched;
  }, [mistakeMap, session.paperId, test.title, completedReport]);

  // Background-preload listening tracks for remaining parts so starting the next part is instant.
  const remainingAudioUrls = useMemo(() => {
    if (test.type !== "listening") return [];
    const urls = new Set<string>();
    for (const p of remainingParts) {
      for (const track of tracksForPart(test, p.part) ?? []) {
        urls.add(track.url);
      }
    }
    return [...urls];
  }, [test, remainingParts]);

  useEffect(() => {
    if (remainingAudioUrls.length === 0) return;
    let active = true;
    for (const url of remainingAudioUrls) {
      if (!active) break;
      void preloadAudioTrack(url);
    }
    return () => {
      active = false;
    };
  }, [remainingAudioUrls]);

  if (!partSession) return null;

  function handleStartPart(partNumber: number) {
    selectPartToWork(partNumber);
  }

  function handleAbandon() {
    const returnTo = partSession?.returnTo || `/setup/${test.type}`;
    reset();
    router.replace(returnTo);
  }

  async function toggleMistake(q: QuestionResult) {
    const id = mistakeKey(session.paperId, test.title, q.n);
    try {
      if (mistakeMap.has(id)) {
        await deleteMistake(id);
        setMistakeMap((prev) => {
          const next = new Map(prev);
          next.delete(id);
          return next;
        });
        setStatusNotice(`已将第 ${q.n} 题移出错题本。`);
      } else {
        const item = buildMistakeItem(session, q, mistakeMap.get(id) ?? null);
        await saveMistakes([item], "merge");
        setMistakeMap((prev) => new Map(prev).set(id, item));
        setStatusNotice(`已将第 ${q.n} 题加入错题本。`);
      }
    } catch (err) {
      setStatusNotice(`保存错题本失败：${err instanceof Error ? err.message : "网络异常"}`);
    }
  }

  async function addAllWrongToMistakes() {
    if (wrongQuestions.length === 0) return;
    const items = wrongQuestions.map((q) => {
      const id = mistakeKey(session.paperId, test.title, q.n);
      return buildMistakeItem(session, q, mistakeMap.get(id) ?? null);
    });
    try {
      await saveMistakes(items, "merge");
      setMistakeMap((prev) => {
        const next = new Map(prev);
        for (const item of items) next.set(item.id, item);
        return next;
      });
      setStatusNotice(`已将已完成部分的 ${wrongQuestions.length} 道错题全部加入错题本。`);
    } catch (err) {
      setStatusNotice(`批量保存错题失败：${err instanceof Error ? err.message : "网络异常"}`);
    }
  }

  if (reviewQuestion !== null && completedTest && completedReport) {
    return (
      <ExamReviewPane
        session={session}
        report={completedReport}
        reviewTest={completedTest}
        selectedQuestion={reviewQuestion}
        mistakeNumbers={mistakeNumbers}
        backLabel="← 返回分 Part 进度"
        modeLabel={`阶段复盘 (${completedCount}/${totalParts})`}
        onSelectQuestion={setReviewQuestion}
        onToggleMistake={(q) => void toggleMistake(q)}
        onClose={() => setReviewQuestion(null)}
      />
    );
  }

  const pct = totalParts > 0 ? Math.round((completedCount / totalParts) * 100) : 0;

  return (
    <main className="min-h-dvh bg-[color-mix(in_srgb,var(--bg-panel)_66%,var(--bg))]">
      <header className="border-b border-edge bg-bg">
        <div className="mx-auto flex max-w-4xl flex-wrap items-center justify-between gap-4 px-5 py-4 sm:px-8">
          <Link href="/" className="border-l-2 border-accent pl-3 text-sm font-bold tracking-tight">
            IELTS on computer
          </Link>
          <div className="flex flex-wrap items-center gap-2">
            <Link
              href="/"
              className="rounded-lg border border-edge-strong bg-bg px-3.5 py-1.5 text-sm font-medium hover:border-accent"
            >
              稍后继续（返回首页）
            </Link>
            <button
              type="button"
              onClick={() => setConfirmAbandon(true)}
              className="rounded-lg border border-incorrect/60 px-3.5 py-1.5 text-sm font-medium text-incorrect hover:bg-panel"
            >
              放弃本次测试
            </button>
          </div>
        </div>
      </header>

      <div className="mx-auto max-w-4xl space-y-6 px-5 py-8 sm:px-8 sm:py-10">
        <section className="rounded-2xl border border-edge bg-bg p-6 shadow-sm">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-1">
              <p className="text-xs font-semibold uppercase tracking-wide text-accent">
                分 Part 模式 · 进度总览
              </p>
              <h1 className="font-serif text-2xl font-bold tracking-tight sm:text-3xl">
                {test.title}
              </h1>
              <p className="text-sm text-muted">
                已完成 <strong className="text-fg">{completedCount}</strong> / {totalParts} 个{" "}
                {test.type === "reading" ? "Passage" : "Part"} ·
                全部完成后将自动合并为 1 份完整成绩（含总分与预估 Band）并计入学习记录
              </p>
            </div>
            {nextPart && (
              <button
                type="button"
                onClick={() => handleStartPart(nextPart.part)}
                className="rounded-lg bg-accent px-5 py-2.5 text-sm font-semibold text-accent-fg transition-opacity hover:opacity-90"
              >
                继续下一个：{partDisplayLabel(nextPart, test.type)} →
              </button>
            )}
          </div>

          <div className="mt-5">
            <div className="h-2.5 w-full overflow-hidden rounded-full bg-panel">
              <div
                className="h-full rounded-full bg-accent transition-all duration-300"
                style={{ width: `${pct}%` }}
              />
            </div>
            <p className="mt-2 text-xs text-muted">
              当前进度已自动保存至本机与云端，你可以随时复盘已完成部分、离开并在首页继续剩余{" "}
              {test.type === "reading" ? "Passage" : "Part"}，也可以随时中途放弃。
            </p>
          </div>

          {completedReport && completedTest && (
            <div className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-accent/35 bg-[color-mix(in_srgb,var(--accent)_5%,var(--bg))] px-4 py-3.5">
              <div className="space-y-0.5 text-sm">
                <p className="font-semibold text-fg">
                  已完成部分阶段统计：
                  <span className="ml-1 text-accent tabular-nums">
                    {completedReport.raw} / {completedReport.total}
                  </span>
                  <span className="ml-2 text-xs font-normal text-muted">
                    （错 {wrongQuestions.length} 题 · 未完成部分已隐藏防剧透）
                  </span>
                </p>
                <p className="text-xs text-muted">
                  无需等全部做完，现在即可进入完整复盘模式查看原题、原文、精听音频，或复制给 AI 助手立即获取逐题解析。
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    setReviewQuestion(
                      wrongQuestions[0]?.n ?? completedReport.questions[0]?.n ?? null,
                    )
                  }
                  className="rounded-lg border border-accent bg-bg px-3.5 py-2 text-sm font-semibold text-accent hover:bg-panel"
                >
                  原题复盘模式
                </button>
                {wrongQuestions.length > 0 && (
                  <button
                    type="button"
                    onClick={() => void addAllWrongToMistakes()}
                    className="rounded-lg border border-edge-strong bg-bg px-3.5 py-2 text-xs font-semibold hover:border-accent"
                  >
                    + 错题加入错题本 ({wrongQuestions.length})
                  </button>
                )}
                <ReviewCopy
                  test={completedTest}
                  label="复制给 AI 解析"
                  copiedLabel="已复制给 AI ✓"
                  className="rounded-lg border border-edge-strong bg-bg px-3.5 py-2 text-xs font-semibold hover:border-accent"
                />
              </div>
            </div>
          )}
        </section>

        {statusNotice && (
          <div
            role="status"
            className="flex items-center justify-between rounded-xl border border-edge bg-bg px-4 py-2.5 text-sm shadow-sm"
          >
            <span>{statusNotice}</span>
            <button
              type="button"
              onClick={() => setStatusNotice(null)}
              className="text-xs text-muted hover:text-fg"
            >
              关闭
            </button>
          </div>
        )}

        <section aria-label="Parts progress" className="space-y-3">
          {test.parts.map((part) => (
            <PartCard
              key={part.part}
              session={session}
              part={part}
              completed={completedSet.has(part.part)}
              isNext={nextPart?.part === part.part}
              isLastCompleted={partSession.lastCompletedPart === part.part}
              reviewOpen={expandedReviewPart === part.part}
              transcriptOpen={expandedTranscriptPart === part.part}
              mistakeNumbers={mistakeNumbers}
              onToggleReview={() =>
                setExpandedReviewPart((cur) => (cur === part.part ? null : part.part))
              }
              onToggleTranscript={() =>
                setExpandedTranscriptPart((cur) => (cur === part.part ? null : part.part))
              }
              onOpenFullReview={(qNum) => setReviewQuestion(qNum)}
              onToggleMistake={(q) => void toggleMistake(q)}
              onStart={() => handleStartPart(part.part)}
            />
          ))}
        </section>
      </div>

      {confirmAbandon && (
        <Modal
          title="放弃本次分 Part 测试？"
          onClose={() => setConfirmAbandon(false)}
          footer={
            <>
              <button type="button" className="exam-tool" onClick={() => setConfirmAbandon(false)}>
                继续保留进度
              </button>
              <button
                type="button"
                onClick={handleAbandon}
                className="rounded bg-[var(--incorrect)] px-4 py-2 text-sm font-semibold text-white"
              >
                确认放弃
              </button>
            </>
          }
        >
          <p>
            当前已完成 <strong>{completedCount}</strong> / {totalParts} 个{" "}
            {test.type === "reading" ? "Passage" : "Part"}。放弃后，本次测试的所有作答、高亮与笔记将被清空，不会生成学习记录。
          </p>
        </Modal>
      )}
    </main>
  );
}

function PartCard({
  session,
  part,
  completed,
  isNext,
  isLastCompleted,
  reviewOpen,
  transcriptOpen,
  mistakeNumbers,
  onToggleReview,
  onToggleTranscript,
  onOpenFullReview,
  onToggleMistake,
  onStart,
}: {
  session: Session;
  part: Part;
  completed: boolean;
  isNext: boolean;
  isLastCompleted: boolean;
  reviewOpen: boolean;
  transcriptOpen: boolean;
  mistakeNumbers: Set<number>;
  onToggleReview: () => void;
  onToggleTranscript: () => void;
  onOpenFullReview: (qNum: number) => void;
  onToggleMistake: (q: QuestionResult) => void;
  onStart: () => void;
}) {
  const { test, key, responses, partTimeMs } = session;
  const [filter, setFilter] = useState<"all" | "wrong">("all");
  const numbers = useMemo(() => part.groups.flatMap(groupQuestionNumbers), [part]);
  const rangeLabel =
    numbers.length > 0 ? `Q${numbers[0]}–${numbers[numbers.length - 1]}` : "";
  const partTest = useMemo(() => selectPracticePart(test, part.part), [test, part.part]);
  const partAnswered = useMemo(
    () => (partTest ? answeredSet(partTest, responses).size : 0),
    [partTest, responses],
  );
  const partReport = useMemo(() => {
    if (!completed || !partTest) return null;
    return score(partTest, practiceAnswerKey(key, partTest), responses);
  }, [completed, partTest, key, responses]);

  const partWrong = useMemo(
    () => (partReport ? partReport.questions.filter((q) => !q.correct) : []),
    [partReport],
  );
  const shownQuestions = useMemo(
    () =>
      partReport
        ? partReport.questions.filter((q) => filter === "all" || !q.correct)
        : [],
    [partReport, filter],
  );

  const timeSec = Math.round((partTimeMs?.[part.part] ?? 0) / 1000);
  const partTracks = test.type === "listening" ? (tracksForPart(test, part.part) ?? []) : [];
  const trackUrl = partTracks[0]?.url;
  const cacheStatus = useSyncExternalStore<TrackStatus | null>(
    subscribeAudioCache,
    () => (trackUrl ? getAudioCacheEntry(trackUrl).status : null),
    () => null,
  );

  return (
    <div
      className={
        "rounded-2xl border bg-bg p-5 shadow-sm transition-colors " +
        (isLastCompleted
          ? "border-correct/60"
          : isNext
            ? "border-accent/60"
            : "border-edge")
      }
    >
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-semibold">{partDisplayLabel(part, test.type)}</h2>
            <span className="text-xs text-muted">{rangeLabel}</span>
            {completed ? (
              <span className="rounded-full bg-[color-mix(in_srgb,var(--correct)_12%,var(--bg))] px-2.5 py-0.5 text-xs font-semibold text-correct">
                已完成
              </span>
            ) : partAnswered > 0 ? (
              <span className="rounded-full bg-accent/10 px-2.5 py-0.5 text-xs font-semibold text-accent">
                进行中 · 已答 {partAnswered}/{numbers.length} 题
              </span>
            ) : (
              <span className="rounded-full bg-panel px-2.5 py-0.5 text-xs text-muted">
                未开始
              </span>
            )}
          </div>

          {completed && partReport ? (
            <p className="text-sm text-muted">
              本 Part 得分{" "}
              <strong className="text-fg">
                {partReport.raw} / {partReport.total}
              </strong>
              {partWrong.length > 0 && ` · 错 ${partWrong.length} 题`}
              {timeSec > 0 && ` · 用时 ${formatMinutesSeconds(timeSec)}`}
            </p>
          ) : (
            <p className="text-xs text-muted">
              共 {numbers.length} 题
              {test.type === "listening" && trackUrl && (
                <>
                  {" · "}
                  {cacheStatus === "ready"
                    ? "音频已缓存就绪"
                    : cacheStatus === "failed"
                      ? "音频预加载失败（进入后仍可播放）"
                      : "音频准备中…"}
                </>
              )}
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {completed && partReport ? (
            <>
              <button
                type="button"
                onClick={() =>
                  onOpenFullReview(partWrong[0]?.n ?? partReport.questions[0]?.n ?? numbers[0])
                }
                className="rounded-lg border border-accent bg-bg px-3.5 py-2 text-sm font-semibold text-accent hover:bg-panel"
              >
                原题复盘
              </button>
              <button
                type="button"
                onClick={onToggleReview}
                className="rounded-lg border border-edge-strong bg-bg px-3.5 py-2 text-sm font-medium hover:border-accent"
              >
                {reviewOpen ? "收起答案表" : "展开答案表"}
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={onStart}
              className={
                isNext
                  ? "rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-accent-fg transition-opacity hover:opacity-90"
                  : "rounded-lg border border-edge-strong bg-bg px-4 py-2 text-sm font-medium hover:border-accent"
              }
            >
              {partAnswered > 0 ? "继续" : "开始"} {partDisplayLabel(part, test.type)} →
            </button>
          )}
        </div>
      </div>

      {completed && reviewOpen && partReport && (
        <div className="mt-4 space-y-4 border-t border-edge pt-4">
          {test.type === "listening" && partTracks.length > 0 && (
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-muted">
                  本 Part 精听回放（支持倍速与 A-B 区间循环）
                </span>
                {part.transcript && part.transcript.length > 0 && (
                  <button
                    type="button"
                    onClick={onToggleTranscript}
                    className="rounded border border-edge-strong bg-bg px-2.5 py-1 text-xs font-medium hover:border-accent"
                  >
                    {transcriptOpen ? "收起听力原文" : "展开听力原文"}
                  </button>
                )}
              </div>
              <ReviewAudioPlayer tracks={partTracks} activePart={part.part} />
              {transcriptOpen && part.transcript && part.transcript.length > 0 && (
                <div className="max-h-80 overflow-y-auto rounded-lg border border-edge bg-bg p-4">
                  <TranscriptPane
                    part={part.part}
                    entries={part.transcript}
                    heading={partDisplayLabel(part, test.type)}
                    embedded
                  />
                </div>
              )}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-muted">
              点击任意题号或「查看原题」即可进入分栏复盘视图（保留你的高亮与笔记）
            </p>
            <div className="flex gap-1 rounded border border-edge p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setFilter("all")}
                className={
                  "rounded px-2.5 py-1 font-medium " +
                  (filter === "all" ? "bg-accent text-accent-fg" : "text-muted hover:text-fg")
                }
              >
                全部 ({partReport.total})
              </button>
              <button
                type="button"
                onClick={() => setFilter("wrong")}
                className={
                  "rounded px-2.5 py-1 font-medium " +
                  (filter === "wrong" ? "bg-accent text-accent-fg" : "text-muted hover:text-fg")
                }
              >
                仅错题 ({partWrong.length})
              </button>
            </div>
          </div>

          {shownQuestions.length === 0 ? (
            <p className="text-sm text-muted">本 Part 全部答对，没有错题。</p>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-edge">
              <table className="w-full border-collapse text-left text-sm">
                <thead className="border-b border-edge bg-panel text-xs uppercase text-muted">
                  <tr>
                    <th className="px-3 py-2">#</th>
                    <th className="px-3 py-2">你的答案</th>
                    <th className="px-3 py-2">正确答案</th>
                    <th className="hidden px-3 py-2 sm:table-cell">题型</th>
                    <th className="px-3 py-2 text-right">结果与操作</th>
                  </tr>
                </thead>
                <tbody>
                  {shownQuestions.map((q) => {
                    const inMistake = mistakeNumbers.has(q.n);
                    return (
                      <tr
                        key={q.n}
                        className="border-b border-edge last:border-b-0 hover:bg-panel/40"
                      >
                        <td className="px-3 py-2 font-mono text-xs">
                          <button
                            type="button"
                            onClick={() => onOpenFullReview(q.n)}
                            className="font-bold underline decoration-dotted underline-offset-4 hover:text-accent"
                            title="点击查看原题复盘"
                          >
                            {q.n}
                          </button>
                        </td>
                        <td className="px-3 py-2">
                          {q.blank ? <span className="text-muted">（未作答）</span> : q.given}
                          {q.lenient && q.correct && (
                            <span className="ml-1.5 text-xs text-muted">(accepted)</span>
                          )}
                        </td>
                        <td className="px-3 py-2 font-medium">{q.expected}</td>
                        <td className="hidden px-3 py-2 text-xs text-muted sm:table-cell">
                          {categoryLabel(q.questionType, q.groupType)}
                        </td>
                        <td className="px-3 py-2 text-right">
                          <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                            <span
                              className={
                                "mr-1 font-semibold " +
                                (q.correct ? "text-correct" : "text-incorrect")
                              }
                            >
                              {q.correct ? "✓" : "✗"}
                            </span>
                            <button
                              type="button"
                              onClick={() => onOpenFullReview(q.n)}
                              className="rounded border border-edge bg-bg px-2 py-0.5 text-xs font-medium hover:border-accent"
                            >
                              查看原题
                            </button>
                            {(!q.correct || inMistake) && (
                              <button
                                type="button"
                                onClick={() => onToggleMistake(q)}
                                className={
                                  "rounded px-2 py-0.5 text-xs font-medium " +
                                  (inMistake
                                    ? "border border-accent text-accent"
                                    : "border border-edge text-muted hover:border-accent hover:text-fg")
                                }
                              >
                                {inMistake ? "已在错题本 ✓" : "+ 错题本"}
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
