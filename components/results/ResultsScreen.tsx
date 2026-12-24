"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import {
  categoryLabel,
  classifyGroup,
  formatMinutesSeconds,
  mistakeKey,
  questionPreview,
  type MistakeItem,
} from "@/lib/analytics";
import { formatBand, isStandardLength } from "@/lib/bandTables";
import { partDisplayLabel } from "@/lib/exam";
import {
  buildEmergencyDraftBackup,
  deleteMistake,
  listMistakes,
  saveMistakes,
  triggerBackupDownload,
} from "@/lib/persistence";
import { findQuestion, practiceAnswerKey, selectSubsetTest } from "@/lib/practice";
import type { QuestionResult } from "@/lib/scoring";
import { NO_AUDIO, useTestStore } from "@/lib/store";
import { ExamReviewPane } from "./ExamReviewPane";
import { ReviewAudioPlayer } from "./ReviewAudioPlayer";
import { TranscriptPane } from "./TranscriptPane";
import { ReviewCopy } from "./ReviewCopy";

type Filter = "all" | "wrong";

export function buildMistakeItem(
  session: NonNullable<ReturnType<typeof useTestStore.getState>["session"]>,
  q: QuestionResult,
  existing: MistakeItem | null,
): MistakeItem {
  const id = mistakeKey(session.paperId, session.test.title, q.n);
  const found = findQuestion(session.test, q.n);
  const category = q.questionType ?? (found ? classifyGroup(found.group) : "gap");
  const now = Date.now();
  const attemptId = session.attemptId;

  if (existing) {
    const prevIds = new Set<string>(existing.recordedAttemptIds ?? []);
    if (existing.attemptId) prevIds.add(existing.attemptId);
    const alreadyRecordedForThisAttempt = Boolean(attemptId && prevIds.has(attemptId));
    if (attemptId) prevIds.add(attemptId);

    return {
      ...existing,
      lastGiven: q.given,
      expected: q.expected,
      wrongCount: alreadyRecordedForThisAttempt
        ? Math.max(existing.wrongCount, prevIds.size)
        : existing.wrongCount + 1,
      status:
        !alreadyRecordedForThisAttempt && existing.status === "mastered"
          ? "reviewing"
          : existing.status,
      lastWrongAt: alreadyRecordedForThisAttempt ? existing.lastWrongAt : now,
      attemptId: attemptId ?? existing.attemptId,
      recordedAttemptIds: [...prevIds],
    };
  }

  return {
    id,
    paperId: session.paperId,
    testTitle: session.test.title,
    type: session.test.type,
    part: q.part,
    questionNumber: q.n,
    groupType: q.groupType,
    questionType: category,
    promptPreview: questionPreview(session.test, q.n),
    expected: q.expected,
    lastGiven: q.given,
    wrongCount: 1,
    reviewCount: 0,
    status: "new",
    note: "",
    attemptId,
    recordedAttemptIds: attemptId ? [attemptId] : [],
    addedAt: now,
    lastWrongAt: now,
  };
}

export function ResultsScreen() {
  const router = useRouter();
  const hydrated = useTestStore((s) => s.hydrated);
  const report = useTestStore((s) => s.report);
  const endedBy = useTestStore((s) => s.endedBy);
  const session = useTestStore((s) => s.session);
  const submitError = useTestStore((s) => s.submitError);
  const submitting = useTestStore((s) => s.submitting);
  const pendingSubmission = useTestStore((s) => s.pendingSubmission);
  const retrySubmit = useTestStore((s) => s.retrySubmit);
  const start = useTestStore((s) => s.start);
  const reset = useTestStore((s) => s.reset);
  const [filter, setFilter] = useState<Filter>("all");
  const [reviewQuestion, setReviewQuestion] = useState<number | null>(null);
  const [reviewAudioPart, setReviewAudioPart] = useState<number>(1);
  const [showAudioTranscript, setShowAudioTranscript] = useState(false);
  const [mistakeMap, setMistakeMap] = useState<Map<string, MistakeItem>>(new Map());
  const [statusNotice, setStatusNotice] = useState<string | null>(null);

  const practice = session?.practice;
  const isRedo = practice?.mode === "redo";
  const type = session?.test.type;
  const audio = session?.test.audio ?? NO_AUDIO;

  useEffect(() => {
    if (hydrated && report === null) router.replace("/");
    // Leaving fullscreen makes the review readable at a normal window size.
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
  }, [hydrated, report, router]);

  // Load existing mistake notebook entries from Neon so buttons reflect live state.
  useEffect(() => {
    if (!session) return;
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
  }, [session, report]);

  const mistakeNumbers = useMemo(() => {
    const matched = new Set<number>();
    if (!session || !report) return matched;
    for (const q of report.questions) {
      const id = mistakeKey(session.paperId, session.test.title, q.n);
      if (mistakeMap.has(id)) matched.add(q.n);
    }
    return matched;
  }, [mistakeMap, session, report]);

  const shown = useMemo(
    () => (report ? report.questions.filter((q) => filter === "all" || !q.correct) : []),
    [report, filter],
  );

  if (!report || !session) return null;

  const wrongQuestions = report.questions.filter((q) => !q.correct);
  const wrong = wrongQuestions.length;
  const partLabel = type === "reading" ? "Passage" : "Part";

  async function toggleMistake(q: QuestionResult) {
    if (!session) return;
    const id = mistakeKey(session.paperId, session.test.title, q.n);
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
    if (!session || wrongQuestions.length === 0) return;
    const items = wrongQuestions.map((q) => {
      const id = mistakeKey(session.paperId, session.test.title, q.n);
      return buildMistakeItem(session, q, mistakeMap.get(id) ?? null);
    });
    try {
      await saveMistakes(items, "merge");
      setMistakeMap((prev) => {
        const next = new Map(prev);
        for (const item of items) next.set(item.id, item);
        return next;
      });
      setStatusNotice(`已将本次 ${wrongQuestions.length} 道错题全部加入错题本。`);
    } catch (err) {
      setStatusNotice(`批量保存错题失败：${err instanceof Error ? err.message : "网络异常"}`);
    }
  }

  async function markCorrectRedoMastered() {
    if (!session || !report) return;
    const correctOnes = report.questions.filter((q) => q.correct);
    const updatedItems: MistakeItem[] = [];
    const reviewedAt = Date.now();
    for (const q of correctOnes) {
      const id = mistakeKey(session.paperId, session.test.title, q.n);
      const existing = mistakeMap.get(id);
      if (existing) {
        updatedItems.push({
          ...existing,
          status: "mastered",
          reviewCount: existing.reviewCount + 1,
          lastReviewedAt: reviewedAt,
        });
      }
    }
    if (updatedItems.length === 0) {
      setStatusNotice("本次答对的题目尚未在错题本中。");
      return;
    }
    try {
      await saveMistakes(updatedItems, "exact");
      setMistakeMap((prev) => {
        const next = new Map(prev);
        for (const item of updatedItems) next.set(item.id, item);
        return next;
      });
      setStatusNotice(`已将 ${updatedItems.length} 道重做正确的错题标记为“已掌握”。`);
    } catch (err) {
      setStatusNotice(`更新错题状态失败：${err instanceof Error ? err.message : "网络异常"}`);
    }
  }

  function startRedoWrong() {
    if (!session || wrongQuestions.length === 0) return;
    const wrongNums = wrongQuestions.map((q) => q.n);
    const subset = selectSubsetTest(session.test, wrongNums);
    if (!subset) return;
    const subKey = practiceAnswerKey(session.key, subset);
    start(
      subset,
      subKey,
      {
        returnTo: "/results",
        mode: "redo",
        sourceAttemptId: session.attemptId,
      },
      undefined,
      session.volume,
      session.paperId,
    );
    router.push("/test");
  }

  if (reviewQuestion !== null) {
    return (
      <ExamReviewPane
        session={session}
        report={report}
        selectedQuestion={reviewQuestion}
        mistakeNumbers={mistakeNumbers}
        onSelectQuestion={setReviewQuestion}
        onToggleMistake={(q) => void toggleMistake(q)}
        onClose={() => setReviewQuestion(null)}
      />
    );
  }

  return (
    <main className="mx-auto max-w-4xl px-6 py-10">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-[var(--muted)]">
            {session.test.title}
          </p>
          <h1 className="mt-1 text-2xl font-bold">
            {isRedo ? "错题重做结果" : practice ? "Practice results" : "Results"}
          </h1>
          {!practice && (
            <p className="mt-1 text-sm text-[var(--muted)]">
              {session.partSession
                ? `由 ${session.test.parts.length} 个 ${session.test.type === "reading" ? "Passage" : "Part"} 分段完成并合并生成完整成绩。`
                : endedBy === "time"
                  ? "Time expired and the test was submitted automatically."
                  : "Submitted early."}
              {submitting
                ? " · 正在同步成绩到 Neon…"
                : submitError || pendingSubmission
                  ? " · 云端成绩待同步（请点击下方重试交卷）"
                  : " · 已保存至云端学习记录"}
            </p>
          )}
        </div>
        <div className="no-print flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setReviewQuestion(wrongQuestions[0]?.n ?? report.questions[0]?.n ?? 1)}
            className="rounded border border-[var(--accent)] px-3.5 py-2 text-sm font-semibold text-[var(--accent)]"
          >
            原题复盘视图
          </button>
          {wrong > 0 && (
            <button
              type="button"
              onClick={startRedoWrong}
              className="rounded bg-[var(--accent)] px-3.5 py-2 text-sm font-semibold text-[var(--accent-fg)]"
            >
              只重做本次错题 ({wrong})
            </button>
          )}
          <Link
            href="/history"
            className="rounded border border-[var(--border-strong)] px-3.5 py-2 text-sm font-medium"
          >
            学习记录
          </Link>
          <ReviewCopy />
          <button
            type="button"
            onClick={() => window.print()}
            className="rounded border border-[var(--border-strong)] px-3.5 py-2 text-sm font-medium"
          >
            Print / PDF
          </button>
          <Link
            href={practice?.returnTo && practice.returnTo !== "/results" ? practice.returnTo : "/"}
            onClick={practice && practice.returnTo !== "/results" ? undefined : reset}
            className="rounded border border-[var(--border-strong)] px-3.5 py-2 text-sm font-medium"
          >
            {practice && practice.returnTo !== "/results" ? "返回" : "Back to home"}
          </Link>
        </div>
      </header>

      {(submitError || pendingSubmission) && (
        <div
          role="alert"
          className="no-print mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border-2 border-[var(--incorrect)]/60 bg-[var(--bg-panel)] px-4 py-3 text-sm"
        >
          <span className="font-medium text-[var(--incorrect)]">
            {submitError ?? "本次交卷记录尚未确认写入云端，请点击「重试交卷」完成同步。"}
          </span>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={submitting}
              onClick={() => void retrySubmit()}
              className="rounded bg-[var(--accent)] px-3.5 py-1.5 text-xs font-semibold text-[var(--accent-fg)] disabled:opacity-60"
            >
              {submitting ? "正在重试交卷…" : "重试交卷"}
            </button>
            <button
              type="button"
              onClick={() =>
                triggerBackupDownload(
                  buildEmergencyDraftBackup(null, pendingSubmission),
                  "ielts-unsynced-result",
                )
              }
              className="rounded border border-[var(--border-strong)] px-3 py-1.5 text-xs font-medium"
            >
              导出本次成绩备份
            </button>
          </div>
        </div>
      )}

      {statusNotice && (
        <div
          role="status"
          className="no-print mt-4 flex items-center justify-between rounded-lg border border-[var(--border)] bg-[var(--bg-panel)] px-4 py-2.5 text-sm"
        >
          <span>{statusNotice}</span>
          <button
            type="button"
            onClick={() => setStatusNotice(null)}
            className="text-xs text-[var(--muted)] hover:text-[var(--fg)]"
          >
            关闭
          </button>
        </div>
      )}

      {isRedo && report.raw > 0 && (
        <div className="no-print mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[var(--correct)]/40 bg-[var(--bg-panel)] px-4 py-3 text-sm">
          <span>
            本次重做答对 <strong>{report.raw}</strong> / {report.total} 题。
          </span>
          <button
            type="button"
            onClick={() => void markCorrectRedoMastered()}
            className="rounded bg-[var(--accent)] px-3 py-1.5 text-xs font-semibold text-[var(--accent-fg)]"
          >
            将答对题目在错题本标记为“已掌握”
          </button>
        </div>
      )}

      <section className={"mt-6 grid gap-4 " + (practice ? "sm:grid-cols-2 sm:max-w-lg" : "sm:grid-cols-3")}>
        {!practice && (
          <Tile
            label={
              session.test.type === "reading" && session.test.module === "general"
                ? "Estimated band (GT)"
                : "Estimated band"
            }
            value={formatBand(report.band)}
            big
          />
        )}
        <Tile label={practice ? "Correct answers" : "Raw score"} value={report.raw + " / " + report.total} big />
        <Tile label="Incorrect" value={String(wrong)} big />
      </section>

      {!practice && !isStandardLength(report.total) && (
        <p className="mt-3 text-sm text-[var(--muted)]">
          This test has {report.total} questions rather than 40, so the raw score was scaled to 40
          before converting to a band. Treat the band as indicative.
        </p>
      )}

      {!practice && (
        <section className="mt-6 rounded-lg border border-[var(--border)] p-4">
          <h2 className="font-semibold">By {partLabel.toLowerCase()}</h2>
          <ul className="mt-3 space-y-2">
            {report.parts.map((p) => {
              const partSecs = Math.round((session.partTimeMs?.[p.part] ?? 0) / 1000);
              const partDef = session.test.parts.find((item) => item.part === p.part);
              const label = partDef
                ? partDisplayLabel(partDef, session.test.type)
                : `${partLabel} ${p.part}`;
              return (
                <li key={p.part} className="flex items-center gap-3 text-sm">
                  <span className="w-32 shrink-0 font-medium">{label}</span>
                  <span className="h-2 flex-1 overflow-hidden rounded bg-[var(--bg-panel)]">
                    <span
                      className="block h-full rounded"
                      style={{
                        width: `${(p.correct / p.total) * 100}%`,
                        background: "var(--correct)",
                      }}
                    />
                  </span>
                  <span className="w-14 shrink-0 text-right tabular-nums">
                    {p.correct}/{p.total}
                  </span>
                  {partSecs > 0 && (
                    <span className="w-20 shrink-0 text-right text-xs tabular-nums text-[var(--muted)]">
                      用时 {formatMinutesSeconds(partSecs)}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {audio.length > 0 && (() => {
        const activeAudioPart =
          session.test.parts.find((p) => p.part === reviewAudioPart) ?? session.test.parts[0];
        const partTranscript = activeAudioPart?.transcript;
        const anyTranscript = session.test.parts.some((p) => (p.transcript?.length ?? 0) > 0);
        return (
          <section className="mt-6">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-semibold">
                听力精听复盘（支持分 Part 切换、倍速、A-B 区间循环{anyTranscript ? "与原文对照" : ""}）
              </h2>
              {partTranscript && partTranscript.length > 0 && (
                <button
                  type="button"
                  onClick={() => setShowAudioTranscript((v) => !v)}
                  className="no-print rounded border border-[var(--border-strong)] px-3 py-1 text-xs font-semibold hover:border-[var(--accent)]"
                >
                  {showAudioTranscript
                    ? `收起 Part ${activeAudioPart.part} 原文`
                    : `展开 Part ${activeAudioPart.part} 听力原文`}
                </button>
              )}
            </div>
            <ReviewAudioPlayer
              tracks={audio}
              activePart={activeAudioPart?.part}
              onPartChange={setReviewAudioPart}
            />
            {showAudioTranscript && partTranscript && partTranscript.length > 0 && (
              <div className="no-print mt-3 max-h-[28rem] overflow-y-auto rounded-xl border border-edge bg-bg p-4 shadow-sm">
                <TranscriptPane
                  key={activeAudioPart.part}
                  part={activeAudioPart.part}
                  heading={partDisplayLabel(activeAudioPart, session.test.type)}
                  entries={partTranscript}
                  embedded
                />
              </div>
            )}
          </section>
        );
      })()}

      <section className="mt-8">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold">Answer review</h2>
            <p className="text-xs text-[var(--muted)]">
              点击任意题号或“查看原题”即可进入
              {type === "reading"
                ? "左右分栏（保留高亮与笔记）"
                : session.test.parts.some((p) => (p.transcript?.length ?? 0) > 0)
                  ? "左右分栏（听力原文 + 原题 + 倍速/循环音频）"
                  : "带倍速/循环音频的原题"}
              复盘视图
            </p>
          </div>
          <div className="no-print flex flex-wrap items-center gap-2">
            {wrong > 0 && (
              <button
                type="button"
                onClick={() => void addAllWrongToMistakes()}
                className="rounded border border-[var(--border-strong)] px-3 py-1 text-xs font-semibold hover:border-[var(--accent)]"
              >
                + 全部错题加入错题本 ({wrong})
              </button>
            )}
            <div className="flex gap-1 rounded border border-[var(--border)] p-0.5 text-sm">
              {(["all", "wrong"] as const).map((f) => (
                <button
                  key={f}
                  type="button"
                  onClick={() => setFilter(f)}
                  className={`rounded px-3 py-1 font-medium ${
                    filter === f ? "bg-[var(--accent)] text-[var(--accent-fg)]" : ""
                  }`}
                >
                  {f === "all" ? `All ${report.total}` : `Incorrect (${wrong})`}
                </button>
              ))}
            </div>
          </div>
        </div>

        {shown.length === 0 ? (
          <p className="mt-4 text-[var(--muted)]">Nothing to show — every answer was correct.</p>
        ) : (
          <ul className="mt-4 divide-y divide-[var(--border)] border-y border-[var(--border)]">
            {shown.map((q) => (
              <Row
                key={q.n}
                q={q}
                inMistakeBook={mistakeNumbers.has(q.n)}
                onInspect={() => setReviewQuestion(q.n)}
                onToggleMistake={() => void toggleMistake(q)}
              />
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}

function Tile({ label, value, big }: { label: string; value: string; big?: boolean }) {
  return (
    <div className="rounded-lg border border-[var(--border)] bg-[var(--bg-panel)] px-5 py-4">
      <p className="text-sm text-[var(--muted)]">{label}</p>
      <p className={`mt-1 font-bold tabular-nums ${big ? "text-3xl" : "text-xl"}`}>{value}</p>
    </div>
  );
}

function Row({
  q,
  inMistakeBook,
  onInspect,
  onToggleMistake,
}: {
  q: QuestionResult;
  inMistakeBook: boolean;
  onInspect: () => void;
  onToggleMistake: () => void;
}) {
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-2 py-2.5 text-sm hover:bg-[var(--bg-panel)]/50">
      <button
        type="button"
        onClick={onInspect}
        className="grid min-w-0 flex-1 grid-cols-[2.5rem_1.5rem_minmax(0,1fr)_minmax(0,1fr)] items-baseline gap-3 text-left"
        title="点击查看原题复盘"
      >
        <span className="font-bold tabular-nums underline decoration-dotted underline-offset-4">
          {q.n}
        </span>
        <span
          aria-label={q.correct ? "correct" : "incorrect"}
          style={{ color: q.correct ? "var(--correct)" : "var(--incorrect)" }}
          className="text-base font-bold"
        >
          {q.correct ? "✓" : "✕"}
        </span>
        <span className="min-w-0">
          <span className="text-[var(--muted)]">You: </span>
          {q.blank ? (
            <em className="text-[var(--muted)]">blank</em>
          ) : (
            <span className="break-words">{q.given}</span>
          )}
          {q.lenient && q.correct && (
            <span className="ml-2 text-xs text-[var(--muted)]">(accepted)</span>
          )}
        </span>
        <span className="min-w-0">
          <span className="text-[var(--muted)]">Answer: </span>
          <span className="break-words font-medium">{q.expected}</span>
        </span>
      </button>

      <div className="no-print flex shrink-0 items-center gap-1.5">
        <span className="hidden rounded bg-[var(--bg-panel)] px-2 py-0.5 text-xs text-[var(--muted)] sm:inline">
          {categoryLabel(q.questionType, q.groupType)}
        </span>
        <button
          type="button"
          onClick={onInspect}
          className="rounded border border-[var(--border)] px-2 py-1 text-xs font-medium hover:border-[var(--accent)]"
        >
          查看原题
        </button>
        {!q.correct || inMistakeBook ? (
          <button
            type="button"
            onClick={onToggleMistake}
            className={
              "rounded px-2 py-1 text-xs font-medium " +
              (inMistakeBook
                ? "border border-[var(--accent)] text-[var(--accent)]"
                : "border border-[var(--border)] text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--fg)]")
            }
          >
            {inMistakeBook ? "已在错题本 ✓" : "+ 错题本"}
          </button>
        ) : null}
      </div>
    </li>
  );
}
