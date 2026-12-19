"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  categoryLabel,
  computeCategoryComparison,
  computePartTimeStats,
  computeScoreTrend,
  computeStudyQualityMetrics,
  formatMinutesSeconds,
  type ExamAttempt,
  type MistakeItem,
  type MistakeStatus,
  type ScorePoint,
} from "@/lib/analytics";
import { formatBand } from "@/lib/bandTables";
import { loadLibraryTest } from "@/lib/library";
import {
  deleteAttempt as apiDeleteAttempt,
  deleteMistake as apiDeleteMistake,
  exportLearningData,
  importLearningData,
  loadStudyOverview,
  saveMistakes,
  triggerBackupDownload,
} from "@/lib/persistence";
import { practiceAnswerKey, selectPracticeQuestion, selectSubsetTest } from "@/lib/practice";
import { parseAnswerKey, parseTest, type TestType } from "@/lib/schema";
import { hydrateStore, useTestStore } from "@/lib/store";
import { StartLayout } from "@/components/setup/StartLayout";

type Tab = "overview" | "history" | "mistakes" | "backup";
type SectionFilter = "all" | TestType;

const STATUS_META: Record<MistakeStatus, { label: string; tone: string }> = {
  new: { label: "待复习", tone: "text-incorrect border-incorrect/40" },
  reviewing: { label: "复习中", tone: "text-accent border-accent/40" },
  mastered: { label: "已掌握", tone: "text-correct border-correct/40" },
};

function withUpdatedMistakeStatus(m: MistakeItem, status: MistakeStatus): MistakeItem {
  return {
    ...m,
    status,
    reviewCount: status !== "new" ? m.reviewCount + 1 : m.reviewCount,
    lastReviewedAt: Date.now(),
  };
}

function withPracticeReview(m: MistakeItem): MistakeItem {
  return {
    ...m,
    reviewCount: m.reviewCount + 1,
    status: m.status === "new" ? "reviewing" : m.status,
    lastReviewedAt: Date.now(),
  };
}

export function HistoryScreen() {
  const router = useRouter();
  const session = useTestStore((s) => s.session);
  const openAttemptReview = useTestStore((s) => s.openAttemptReview);
  const start = useTestStore((s) => s.start);

  const [tab, setTab] = useState<Tab>("overview");
  const [sectionFilter, setSectionFilter] = useState<SectionFilter>("all");
  const [loading, setLoading] = useState(true);
  const [attempts, setAttempts] = useState<ExamAttempt[]>([]);
  const [mistakes, setMistakes] = useState<MistakeItem[]>([]);
  const [notice, setNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [syncState, setSyncState] = useState<"loading" | "connected" | "unconfigured" | "error">("loading");
  const [busyAttemptId, setBusyAttemptId] = useState<string | null>(null);

  // Mistake filters
  const [mistakeStatusFilter, setMistakeStatusFilter] = useState<"all" | MistakeStatus>("all");
  const [onlyRepeated, setOnlyRepeated] = useState(false);
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [editingNoteText, setEditingNoteText] = useState("");
  const [confirmDeleteAttempt, setConfirmDeleteAttempt] = useState<string | null>(null);

  // Backup/Restore controls
  const [importMode, setImportMode] = useState<"merge" | "replace">("merge");
  const fileInputRef = useRef<HTMLInputElement>(null);

  async function reloadData(showSummary = false) {
    setSyncState("loading");
    try {
      const overview = await loadStudyOverview();
      setAttempts(overview.attempts);
      setMistakes(overview.mistakes);
      setSyncState(overview.configured ? "connected" : "unconfigured");
      if (showSummary) {
        setNotice({
          kind: "ok",
          text: overview.configured
            ? `已从 Neon 数据库刷新：共 ${overview.attempts.length} 条记录、${overview.mistakes.length} 道错题。`
            : "当前未配置 Neon 数据库环境变量（DATABASE_URL）。",
        });
      }
    } catch (err) {
      setSyncState("error");
      setNotice({
        kind: "error",
        text: `读取 Neon 学习记录失败：${err instanceof Error ? err.message : "未知错误"}`,
      });
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    let active = true;
    const params = new URLSearchParams(window.location.search);
    const requestedTab = params.get("tab");
    loadStudyOverview()
      .then((overview) => {
        if (!active) return;
        if (
          requestedTab === "overview" ||
          requestedTab === "history" ||
          requestedTab === "mistakes" ||
          requestedTab === "backup"
        ) {
          setTab(requestedTab);
        }
        setAttempts(overview.attempts);
        setMistakes(overview.mistakes);
        setSyncState(overview.configured ? "connected" : "unconfigured");
        setLoading(false);
      })
      .catch((err) => {
        if (!active) return;
        setNotice({
          kind: "error",
          text: `读取 Neon 学习记录失败：${err instanceof Error ? err.message : "未知错误"}`,
        });
        setSyncState("error");
        setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const formalAttempts = useMemo(
    () => attempts.filter((a) => !a.isPractice && !a.isRedo),
    [attempts],
  );
  const filteredFormal = useMemo(
    () => formalAttempts.filter((a) => sectionFilter === "all" || a.type === sectionFilter),
    [formalAttempts, sectionFilter],
  );
  const categoryStats = useMemo(
    () => computeCategoryComparison(attempts, sectionFilter),
    [attempts, sectionFilter],
  );
  const qualityMetrics = useMemo(
    () => computeStudyQualityMetrics(attempts, mistakes, sectionFilter),
    [attempts, mistakes, sectionFilter],
  );
  const scoreTrend = useMemo(
    () => computeScoreTrend(attempts, sectionFilter),
    [attempts, sectionFilter],
  );
  const readingPartTimes = useMemo(() => computePartTimeStats(attempts, "reading"), [attempts]);
  const listeningPartTimes = useMemo(() => computePartTimeStats(attempts, "listening"), [attempts]);

  const filteredMistakes = useMemo(() => {
    return mistakes.filter((m) => {
      if (sectionFilter !== "all" && m.type !== sectionFilter) return false;
      if (mistakeStatusFilter !== "all" && m.status !== mistakeStatusFilter) return false;
      if (onlyRepeated && m.wrongCount < 2) return false;
      return true;
    });
  }, [mistakes, sectionFilter, mistakeStatusFilter, onlyRepeated]);

  const avgBand =
    filteredFormal.length > 0
      ? filteredFormal.reduce((sum, a) => sum + a.band, 0) / filteredFormal.length
      : null;
  const bestBand =
    filteredFormal.length > 0 ? Math.max(...filteredFormal.map((a) => a.band)) : null;
  const repeatedCount = mistakes.filter((m) => m.wrongCount >= 2).length;

  async function hydrateAttemptSnapshot(attempt: ExamAttempt): Promise<ExamAttempt | null> {
    if (attempt.snapshot) return attempt;
    if (!attempt.paperId || !attempt.paperId.includes("/")) return null;
    const [courseId, testId] = attempt.paperId.split("/");
    const files = await loadLibraryTest(courseId, testId, new AbortController().signal);
    const parsedTest = parseTest(JSON.parse(files.questions));
    const parsedKey = parseAnswerKey(JSON.parse(files.answers));
    if (!parsedTest.ok || !parsedKey.ok) return null;

    const fullTest = parsedTest.value;
    const fullKey = parsedKey.value;
    const questionNums = attempt.questions.map((q) => q.n);
    const reconstructedTest =
      attempt.isRedo || attempt.isPractice
        ? (selectSubsetTest(fullTest, questionNums) ?? fullTest)
        : fullTest;
    const reconstructedKey =
      reconstructedTest === fullTest ? fullKey : practiceAnswerKey(fullKey, reconstructedTest);

    const responses: Record<number, string | string[] | undefined> = {
      ...(attempt.reviewState?.responses ?? {}),
    };
    if (Object.keys(responses).length === 0) {
      for (const q of attempt.questions) {
        if (q.given) responses[q.n] = q.given;
      }
    }

    return {
      ...attempt,
      snapshot: {
        test: reconstructedTest,
        key: reconstructedKey,
        responses,
        highlights: attempt.reviewState?.highlights ?? [],
        notes: attempt.reviewState?.notes ?? [],
        flagged: attempt.reviewState?.flagged ?? [],
        partTimeMs: attempt.reviewState?.partTimeMs,
      },
    };
  }

  async function handleOpenReview(attempt: ExamAttempt) {
    setBusyAttemptId(attempt.id);
    try {
      const hydrated = await hydrateAttemptSnapshot(attempt);
      if (!hydrated || !openAttemptReview(hydrated)) {
        setNotice({ kind: "error", text: "未能加载该次记录对应的试卷原题，无法打开原题复盘。" });
        return;
      }
      router.push("/results");
    } catch (err) {
      setNotice({
        kind: "error",
        text: `加载原题复盘失败：${err instanceof Error ? err.message : "未知错误"}`,
      });
    } finally {
      setBusyAttemptId(null);
    }
  }

  async function handleRedoAttemptWrong(attempt: ExamAttempt) {
    const wrongNums = attempt.questions.filter((q) => !q.correct).map((q) => q.n);
    if (wrongNums.length === 0) {
      setNotice({ kind: "ok", text: "该次模考全部答对，没有错题需要重做。" });
      return;
    }
    setBusyAttemptId(attempt.id);
    try {
      const hydrated = await hydrateAttemptSnapshot(attempt);
      if (!hydrated?.snapshot) {
        setNotice({ kind: "error", text: "该条记录缺少题目快照且无法从题库加载，无法发起错题重做。" });
        return;
      }
      const subset = selectSubsetTest(hydrated.snapshot.test, wrongNums);
      if (!subset) return;
      start(
        subset,
        practiceAnswerKey(hydrated.snapshot.key, subset),
        { returnTo: "/history", mode: "redo", sourceAttemptId: attempt.id },
        undefined,
        0.8,
        attempt.paperId,
      );
      router.push("/test");
    } catch (err) {
      setNotice({
        kind: "error",
        text: `发起错题重做失败：${err instanceof Error ? err.message : "未知错误"}`,
      });
    } finally {
      setBusyAttemptId(null);
    }
  }

  async function handlePracticeMistake(m: MistakeItem) {
    try {
      let test = null;
      let key = null;

      if (m.paperId && m.paperId.includes("/")) {
        const [courseId, testId] = m.paperId.split("/");
        const files = await loadLibraryTest(courseId, testId, new AbortController().signal);
        const parsedTest = parseTest(JSON.parse(files.questions));
        const parsedKey = parseAnswerKey(JSON.parse(files.answers));
        if (parsedTest.ok && parsedKey.ok) {
          test = parsedTest.value;
          key = parsedKey.value;
        }
      }

      if (!test || !key) {
        setNotice({ kind: "error", text: "未能加载该错题对应的试卷文件，请检查题库是否存在。" });
        return;
      }

      const practiceTest = selectPracticeQuestion(test, m.questionNumber);
      if (!practiceTest) {
        setNotice({ kind: "error", text: `试卷中未找到第 ${m.questionNumber} 题。` });
        return;
      }

      // Increment review counter when starting targeted practice.
      const updated = withPracticeReview(m);
      await saveMistakes([updated], "exact");

      start(
        practiceTest,
        practiceAnswerKey(key, practiceTest),
        { returnTo: "/history?tab=mistakes", mode: "question" },
        undefined,
        0.8,
        m.paperId,
      );
      router.push("/test");
    } catch (err) {
      setNotice({
        kind: "error",
        text: `启动错题练习失败：${err instanceof Error ? err.message : "未知错误"}`,
      });
    }
  }

  async function updateMistakeStatus(m: MistakeItem, status: MistakeStatus) {
    const updated = withUpdatedMistakeStatus(m, status);
    try {
      await saveMistakes([updated], "exact");
      setMistakes((prev) => prev.map((item) => (item.id === m.id ? updated : item)));
    } catch (err) {
      setNotice({ kind: "error", text: `更新错题状态失败：${err instanceof Error ? err.message : "未知错误"}` });
    }
  }

  async function saveMistakeNote(m: MistakeItem) {
    const updated: MistakeItem = { ...m, note: editingNoteText.trim() };
    try {
      await saveMistakes([updated], "exact");
      setMistakes((prev) => prev.map((item) => (item.id === m.id ? updated : item)));
      setEditingNoteId(null);
      setEditingNoteText("");
    } catch (err) {
      setNotice({ kind: "error", text: `保存笔记失败：${err instanceof Error ? err.message : "未知错误"}` });
    }
  }

  async function deleteMistake(id: string) {
    try {
      await apiDeleteMistake(id);
      setMistakes((prev) => prev.filter((item) => item.id !== id));
    } catch (err) {
      setNotice({ kind: "error", text: `删除错题失败：${err instanceof Error ? err.message : "未知错误"}` });
    }
  }

  async function deleteAttempt(id: string) {
    try {
      await apiDeleteAttempt(id);
      setAttempts((prev) => prev.filter((item) => item.id !== id));
      setConfirmDeleteAttempt(null);
    } catch (err) {
      setNotice({ kind: "error", text: `删除记录失败：${err instanceof Error ? err.message : "未知错误"}` });
    }
  }

  async function handleExport() {
    try {
      const backup = await exportLearningData(session);
      triggerBackupDownload(backup);
      setNotice({
        kind: "ok",
        text: `已导出学习数据备份（${backup.history.length} 条考试记录，${backup.mistakes.length} 道错题）。`,
      });
    } catch (err) {
      setNotice({
        kind: "error",
        text: `导出失败：${err instanceof Error ? err.message : "未知错误"}`,
      });
    }
  }

  async function handleImportFile(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    try {
      const text = await file.text();
      const summary = await importLearningData(text, importMode);
      await reloadData(false);
      hydrateStore();
      setNotice({
        kind: "ok",
        text: `恢复完成（${importMode === "merge" ? "合并模式" : "覆盖模式"}）：导入 ${summary.attemptsImported} 条考试记录、${summary.mistakesImported} 道错题${summary.restoredSession ? "，并恢复了未完成的考试进度" : ""}。`,
      });
    } catch (err) {
      setNotice({
        kind: "error",
        text: `导入失败：${err instanceof Error ? err.message : "未知错误"}`,
      });
    }
  }

  return (
    <StartLayout activePage="history">
      <header className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-serif text-4xl leading-none tracking-tight sm:text-5xl">学习记录与统计</h1>
          <p className="mt-3 text-sm text-muted">
            追踪模考分数变化、薄弱题型正确率、各 Passage 用时、重复错题与复习进度。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void reloadData(true)}
            disabled={syncState === "loading"}
            className="rounded-lg border border-edge bg-bg px-3 py-1.5 text-xs font-medium text-muted hover:border-edge-strong hover:text-fg disabled:opacity-60"
            title="从 Neon PostgreSQL 重新拉取数据"
          >
            {syncState === "loading"
              ? "读取 Neon 中…"
              : syncState === "connected"
                ? "✓ Neon 已连接 · 刷新"
                : syncState === "unconfigured"
                  ? "未配置 Neon"
                  : "重试连接 Neon"}
          </button>
          <div className="flex items-center gap-1 rounded-lg border border-edge bg-bg p-1 text-xs">
            {(
              [
                ["all", "全部"],
                ["reading", "Reading"],
                ["listening", "Listening"],
              ] as const
            ).map(([val, label]) => (
              <button
                key={val}
                type="button"
                onClick={() => setSectionFilter(val)}
                className={
                  "rounded-md px-3 py-1.5 font-semibold transition-colors " +
                  (sectionFilter === val ? "bg-accent text-accent-fg" : "text-muted hover:text-fg")
                }
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </header>

      <nav aria-label="Learning history views" className="mb-6 flex flex-wrap gap-2 border-b border-edge pb-3">
        {(
          [
            ["overview", "薄弱题型与趋势"],
            ["history", `模考历史 (${attempts.length})`],
            ["mistakes", `错题本 (${mistakes.length})`],
            ["backup", "数据导出 / 恢复"],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            className={
              "rounded-lg px-4 py-2 text-sm font-semibold transition-colors " +
              (tab === id
                ? "bg-accent text-accent-fg"
                : "border border-edge bg-bg text-muted hover:border-edge-strong hover:text-fg")
            }
          >
            {label}
          </button>
        ))}
      </nav>

      {notice && (
        <div
          role={notice.kind === "error" ? "alert" : "status"}
          className={
            "mb-5 flex items-center justify-between gap-3 rounded-xl border px-4 py-3 text-sm " +
            (notice.kind === "error"
              ? "border-incorrect/50 bg-bg text-incorrect"
              : "border-correct/50 bg-bg text-fg")
          }
        >
          <span>{notice.text}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="text-xs text-muted hover:text-fg"
          >
            关闭
          </button>
        </div>
      )}

      {loading ? (
        <p className="text-sm text-muted">正在从 Neon 加载学习数据…</p>
      ) : (
        <>
          {tab === "overview" && (
            <div className="space-y-6">
              <section className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <StatCard label="正式模考次数" value={String(filteredFormal.length)} />
                <StatCard label="平均 / 最高 Band" value={avgBand !== null && bestBand !== null ? `${formatBand(Math.round(avgBand * 2) / 2)} / ${formatBand(bestBand)}` : "—"} />
                <StatCard
                  label="首次 / 重做正确率"
                  value={`${qualityMetrics.firstAttemptAccuracy !== null ? `${qualityMetrics.firstAttemptAccuracy}%` : "—"} / ${qualityMetrics.redoAccuracy !== null ? `${qualityMetrics.redoAccuracy}%` : "—"}`}
                />
                <StatCard
                  label="重复错误率 / 掌握率"
                  value={`${qualityMetrics.repeatErrorRate !== null ? `${qualityMetrics.repeatErrorRate}%` : "—"} / ${qualityMetrics.mistakeMasteryRate !== null ? `${qualityMetrics.mistakeMasteryRate}%` : "—"}`}
                />
              </section>

              {/* Weak Question-Type Table */}
              <section className="rounded-2xl border border-edge bg-bg p-5 shadow-sm sm:p-6">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <div>
                    <h2 className="text-lg font-bold">薄弱题型统计</h2>
                    <p className="mt-0.5 text-xs text-muted">
                      严格按「试卷 ID + 题号」取<strong>最早一次正式作答</strong>计算首次正确率；同卷二刷、错题重做与单题练习统一计入右侧「重做/再刷」，避免反复刷题掩盖薄弱项
                    </p>
                  </div>
                </div>

                {categoryStats.length === 0 ? (
                  <EmptyHint text="完成至少一次模考或练习后，这里会自动汇总各题型的正确率与作答数量。" />
                ) : (
                  <div className="mt-4 overflow-x-auto">
                    <table className="w-full border-collapse text-left text-sm">
                      <thead>
                        <tr className="border-b border-edge text-xs text-muted">
                          <th className="py-2.5 pr-4 font-semibold">题型</th>
                          <th className="py-2.5 pr-4 font-semibold">首次模考正确率</th>
                          <th className="py-2.5 pr-4 text-right font-semibold">首次作答</th>
                          <th className="py-2.5 pr-4 text-right font-semibold">重做 / 练习</th>
                          <th className="py-2.5 text-right font-semibold">首次答错</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-edge/60">
                        {categoryStats.map((row) => (
                          <tr key={row.category}>
                            <td className="py-3 pr-4 font-medium">{row.label}</td>
                            <td className="py-3 pr-4">
                              {row.formalAccuracy !== null ? (
                                <div className="flex items-center gap-3">
                                  <div className="h-2 w-28 overflow-hidden rounded-full bg-panel sm:w-40">
                                    <div
                                      className="h-full rounded-full"
                                      style={{
                                        width: `${row.formalAccuracy}%`,
                                        background:
                                          row.formalAccuracy < 65
                                            ? "var(--incorrect)"
                                            : row.formalAccuracy < 80
                                              ? "var(--accent)"
                                              : "var(--correct)",
                                      }}
                                    />
                                  </div>
                                  <span
                                    className="w-11 font-bold tabular-nums"
                                    style={{
                                      color:
                                        row.formalAccuracy < 65
                                          ? "var(--incorrect)"
                                          : row.formalAccuracy >= 80
                                            ? "var(--correct)"
                                            : "var(--fg)",
                                    }}
                                  >
                                    {row.formalAccuracy}%
                                  </span>
                                </div>
                              ) : (
                                <span className="text-xs text-muted">暂无正式模考</span>
                              )}
                            </td>
                            <td className="py-3 pr-4 text-right tabular-nums">
                              {row.formalTotal > 0 ? (
                                <>
                                  {row.formalTotal}
                                  <span className="ml-1 text-xs text-muted">({row.formalCorrect} 对)</span>
                                </>
                              ) : (
                                <span className="text-xs text-muted">—</span>
                              )}
                            </td>
                            <td className="py-3 pr-4 text-right tabular-nums">
                              {row.redoAccuracy !== null ? (
                                <>
                                  <span className="font-semibold">{row.redoAccuracy}%</span>
                                  <span className="ml-1 text-xs text-muted">
                                    ({row.redoCorrect}/{row.redoTotal})
                                  </span>
                                </>
                              ) : (
                                <span className="text-xs text-muted">—</span>
                              )}
                            </td>
                            <td className="py-3 text-right font-medium tabular-nums text-incorrect">
                              {row.formalWrong}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>

              {/* Score Trend Chart */}
              <section className="rounded-2xl border border-edge bg-bg p-5 shadow-sm sm:p-6">
                <h2 className="text-lg font-bold">模考分数变化趋势</h2>
                <p className="mt-0.5 text-xs text-muted">仅统计正式模考的估算 Band 分数</p>
                {scoreTrend.length === 0 ? (
                  <EmptyHint text="暂无正式模考记录。" />
                ) : (
                  <ScoreTrendChart points={scoreTrend} />
                )}
              </section>

              {/* Passage / Part Time Stats */}
              <section className="grid gap-4 sm:grid-cols-2">
                <PartTimeCard
                  title="Reading 各 Passage 平均用时与正确率"
                  labelPrefix="Passage"
                  items={readingPartTimes}
                />
                <PartTimeCard
                  title="Listening 各 Part 表现"
                  labelPrefix="Part"
                  items={listeningPartTimes}
                />
              </section>
            </div>
          )}

          {tab === "history" && (
            <section className="space-y-3">
              {attempts.filter((a) => sectionFilter === "all" || a.type === sectionFilter).length === 0 ? (
                <div className="rounded-2xl border border-edge bg-bg p-6">
                  <EmptyHint text="还没有已完成的模考记录，完成一套 Listening 或 Reading 模考后会自动保存在这里。" />
                </div>
              ) : (
                attempts
                  .filter((a) => sectionFilter === "all" || a.type === sectionFilter)
                  .map((attempt) => {
                    const wrongCount = attempt.total - attempt.raw;
                    const partPrefix = attempt.type === "reading" ? "P" : "Part ";
                    return (
                      <article
                        key={attempt.id}
                        className="rounded-2xl border border-edge bg-bg p-5 shadow-sm"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div className="space-y-1">
                            <div className="flex flex-wrap items-center gap-2 text-xs">
                              <span className="rounded bg-panel px-2 py-0.5 font-semibold uppercase">
                                {attempt.type}
                              </span>
                              {attempt.isRedo && (
                                <span className="rounded bg-accent/10 px-2 py-0.5 font-semibold text-accent">
                                  错题重做
                                </span>
                              )}
                              {attempt.isPractice && (
                                <span className="rounded bg-panel px-2 py-0.5 text-muted">单题练习</span>
                              )}
                              <span className="text-muted">
                                {new Date(attempt.finishedAt).toLocaleString("zh-CN")}
                              </span>
                              {attempt.totalTimeSeconds > 0 && (
                                <span className="text-muted">
                                  · 总用时 {formatMinutesSeconds(attempt.totalTimeSeconds)}
                                </span>
                              )}
                            </div>
                            <h3 className="font-semibold">{attempt.title}</h3>
                          </div>

                          <div className="flex items-center gap-4">
                            {!attempt.isPractice && !attempt.isRedo && (
                              <div className="text-right">
                                <p className="text-xs text-muted">Band</p>
                                <p className="text-2xl font-bold tabular-nums text-accent">
                                  {formatBand(attempt.band)}
                                </p>
                              </div>
                            )}
                            <div className="text-right">
                              <p className="text-xs text-muted">正确 / 总数</p>
                              <p className="text-lg font-bold tabular-nums">
                                {attempt.raw}/{attempt.total}
                              </p>
                            </div>
                          </div>
                        </div>

                        {attempt.parts.length > 0 && (
                          <div className="mt-3 flex flex-wrap gap-2 text-xs">
                            {attempt.parts.map((p) => (
                              <span
                                key={p.part}
                                className="rounded-md border border-edge bg-panel/60 px-2.5 py-1 tabular-nums"
                              >
                                {partPrefix}
                                {p.part}: <strong>{p.correct}/{p.total}</strong>
                                {p.timeSeconds > 0 && (
                                  <span className="ml-1.5 text-muted">
                                    ({formatMinutesSeconds(p.timeSeconds)})
                                  </span>
                                )}
                              </span>
                            ))}
                          </div>
                        )}

                        <div className="mt-4 flex flex-wrap items-center gap-2">
                          {(attempt.snapshot || attempt.paperId) && (
                            <button
                              type="button"
                              disabled={busyAttemptId === attempt.id}
                              onClick={() => void handleOpenReview(attempt)}
                              className="rounded-lg bg-accent px-3.5 py-1.5 text-xs font-semibold text-accent-fg disabled:opacity-60"
                            >
                              {busyAttemptId === attempt.id ? "加载试卷…" : "查看原题复盘"}
                            </button>
                          )}
                          {(attempt.snapshot || attempt.paperId) && wrongCount > 0 && (
                            <button
                              type="button"
                              disabled={busyAttemptId === attempt.id}
                              onClick={() => void handleRedoAttemptWrong(attempt)}
                              className="rounded-lg border border-accent px-3.5 py-1.5 text-xs font-semibold text-accent hover:bg-panel disabled:opacity-60"
                            >
                              重做本次错题 ({wrongCount})
                            </button>
                          )}
                          {confirmDeleteAttempt === attempt.id ? (
                            <>
                              <button
                                type="button"
                                onClick={() => void deleteAttempt(attempt.id)}
                                className="rounded-lg border border-incorrect px-3 py-1.5 text-xs font-semibold text-incorrect"
                              >
                                确认删除
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteAttempt(null)}
                                className="rounded-lg border border-edge px-3 py-1.5 text-xs text-muted"
                              >
                                取消
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteAttempt(attempt.id)}
                              className="ml-auto rounded-lg border border-edge px-3 py-1.5 text-xs text-muted hover:border-incorrect hover:text-incorrect"
                            >
                              删除
                            </button>
                          )}
                        </div>
                      </article>
                    );
                  })
              )}
            </section>
          )}

          {tab === "mistakes" && (
            <section className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-edge bg-bg p-3.5 text-xs">
                <div className="flex flex-wrap items-center gap-1.5">
                  {(
                    [
                      ["all", `全部 (${mistakes.length})`],
                      ["new", "待复习"],
                      ["reviewing", "复习中"],
                      ["mastered", "已掌握"],
                    ] as const
                  ).map(([val, label]) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => setMistakeStatusFilter(val)}
                      className={
                        "rounded-md px-2.5 py-1 font-semibold " +
                        (mistakeStatusFilter === val
                          ? "bg-accent text-accent-fg"
                          : "border border-edge bg-bg text-muted hover:text-fg")
                      }
                    >
                      {label}
                    </button>
                  ))}
                </div>

                <label className="flex cursor-pointer items-center gap-2 font-medium">
                  <input
                    type="checkbox"
                    checked={onlyRepeated}
                    onChange={(e) => setOnlyRepeated(e.target.checked)}
                  />
                  只看重复错题（错 ≥ 2 次，共 {repeatedCount} 题）
                </label>
              </div>

              {filteredMistakes.length === 0 ? (
                <div className="rounded-2xl border border-edge bg-bg p-6">
                  <EmptyHint text="当前筛选条件下没有错题。可以在成绩复盘页将错题一键加入错题本。" />
                </div>
              ) : (
                <div className="space-y-3">
                  {filteredMistakes.map((m) => {
                    const statusMeta = STATUS_META[m.status];
                    const isEditing = editingNoteId === m.id;
                    return (
                      <article
                        key={m.id}
                        className="rounded-2xl border border-edge bg-bg p-4 shadow-sm sm:p-5"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2 text-xs">
                            <span className="font-bold text-sm">Q{m.questionNumber}</span>
                            <span className="rounded bg-panel px-2 py-0.5 font-medium uppercase">
                              {m.type} · Part {m.part}
                            </span>
                            <span className="rounded bg-panel px-2 py-0.5 text-muted">
                              {categoryLabel(m.questionType, m.groupType)}
                            </span>
                            <span className={"rounded border px-2 py-0.5 font-semibold " + statusMeta.tone}>
                              {statusMeta.label}
                            </span>
                            {m.wrongCount >= 2 && (
                              <span className="rounded bg-incorrect/15 px-2 py-0.5 font-semibold text-incorrect">
                                重复错误 ×{m.wrongCount}
                              </span>
                            )}
                          </div>
                          <span className="text-xs text-muted">
                            已复习 {m.reviewCount} 次
                            {m.lastReviewedAt
                              ? ` · 最近 ${new Date(m.lastReviewedAt).toLocaleDateString("zh-CN")}`
                              : ""}
                          </span>
                        </div>

                        <p className="mt-2 text-xs text-muted">{m.testTitle}</p>
                        <p className="mt-1.5 text-sm leading-relaxed">{m.promptPreview}</p>

                        <div className="mt-2.5 flex flex-wrap gap-x-6 gap-y-1 text-xs">
                          <span>
                            <span className="text-muted">上次作答：</span>
                            <strong className="text-incorrect">{m.lastGiven || "（未作答）"}</strong>
                          </span>
                          <span>
                            <span className="text-muted">标准答案：</span>
                            <strong className="text-correct">{m.expected}</strong>
                          </span>
                        </div>

                        <div className="mt-3">
                          {isEditing ? (
                            <div className="space-y-2">
                              <textarea
                                value={editingNoteText}
                                onChange={(e) => setEditingNoteText(e.target.value)}
                                rows={2}
                                placeholder="记录错因（例如：同义替换未识别、忽略字数限制、定位偏移…）"
                                className="w-full rounded-lg p-2.5 text-xs"
                              />
                              <div className="flex gap-2">
                                <button
                                  type="button"
                                  onClick={() => void saveMistakeNote(m)}
                                  className="rounded-md bg-accent px-3 py-1 text-xs font-semibold text-accent-fg"
                                >
                                  保存笔记
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setEditingNoteId(null)}
                                  className="rounded-md border border-edge px-3 py-1 text-xs text-muted"
                                >
                                  取消
                                </button>
                              </div>
                            </div>
                          ) : m.note ? (
                            <p className="rounded-lg bg-panel px-3 py-2 text-xs text-fg">
                              <span className="font-semibold text-muted">错因笔记：</span>
                              {m.note}
                            </p>
                          ) : null}
                        </div>

                        <div className="mt-3.5 flex flex-wrap items-center gap-2 text-xs">
                          <button
                            type="button"
                            onClick={() => void handlePracticeMistake(m)}
                            className="rounded-lg bg-accent px-3 py-1.5 font-semibold text-accent-fg"
                          >
                            重新练习这题
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setEditingNoteId(m.id);
                              setEditingNoteText(m.note);
                            }}
                            className="rounded-lg border border-edge px-3 py-1.5 font-medium hover:border-accent"
                          >
                            {m.note ? "编辑笔记" : "+ 添加错因笔记"}
                          </button>
                          {(["new", "reviewing", "mastered"] as const).map((st) =>
                            st === m.status ? null : (
                              <button
                                key={st}
                                type="button"
                                onClick={() => void updateMistakeStatus(m, st)}
                                className="rounded-lg border border-edge px-2.5 py-1.5 text-muted hover:border-edge-strong hover:text-fg"
                              >
                                标为{STATUS_META[st].label}
                              </button>
                            ),
                          )}
                          <button
                            type="button"
                            onClick={() => void deleteMistake(m.id)}
                            className="ml-auto rounded-lg border border-edge px-2.5 py-1.5 text-muted hover:border-incorrect hover:text-incorrect"
                          >
                            移出
                          </button>
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </section>
          )}

          {tab === "backup" && (
            <section className="space-y-5 rounded-2xl border border-edge bg-bg p-5 shadow-sm sm:p-6">
              <div>
                <h2 className="text-lg font-bold">导出与恢复个人学习数据</h2>
                <p className="mt-1 text-sm text-muted">
                  所有未完成的考试进度、历史成绩、薄弱题型统计和错题本均保存在云端 Neon PostgreSQL 数据库中。
                  你可以随时导出 JSON 文件进行离线备份，或导入备份文件进行合并/覆盖恢复。
                </p>
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <div className="rounded-xl border border-edge bg-panel/50 p-4">
                  <h3 className="font-semibold">导出备份文件</h3>
                  <p className="mt-1 text-xs leading-relaxed text-muted">
                    包含：{attempts.length} 条历史记录、{mistakes.length} 道错题
                    {session && !session.endedBy ? "、以及当前未完成的考试进度" : ""}。
                  </p>
                  <button
                    type="button"
                    onClick={() => void handleExport()}
                    className="mt-4 rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-accent-fg"
                  >
                    导出 JSON 备份
                  </button>
                </div>

                <div className="rounded-xl border border-edge bg-panel/50 p-4">
                  <h3 className="font-semibold">从备份文件恢复</h3>
                  <div className="mt-2 space-y-1.5 text-xs">
                    <label className="flex cursor-pointer items-center gap-2">
                      <input
                        type="radio"
                        name="import-mode"
                        checked={importMode === "merge"}
                        onChange={() => setImportMode("merge")}
                      />
                      合并导入（保留现有数据，自动去重合并）
                    </label>
                    <label className="flex cursor-pointer items-center gap-2">
                      <input
                        type="radio"
                        name="import-mode"
                        checked={importMode === "replace"}
                        onChange={() => setImportMode("replace")}
                      />
                      覆盖恢复（清空本地现有记录后完全还原）
                    </label>
                  </div>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="application/json,.json"
                    className="hidden"
                    onChange={(e) => void handleImportFile(e)}
                  />
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="mt-4 rounded-lg border border-edge-strong bg-bg px-4 py-2 text-sm font-semibold hover:border-accent"
                  >
                    选择备份文件导入…
                  </button>
                </div>
              </div>
            </section>
          )}
        </>
      )}

      <div className="mt-8 flex justify-end">
        <Link href="/" className="text-sm font-medium text-muted hover:text-fg">
          ← 返回首页
        </Link>
      </div>
    </StartLayout>
  );
}

function StatCard({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-2xl border border-edge bg-bg px-4 py-4 shadow-sm">
      <p className="text-xs text-muted">{label}</p>
      <p className="mt-1.5 text-2xl font-bold tabular-nums">{value}</p>
    </div>
  );
}

function EmptyHint({ text }: { text: string }) {
  return <p className="mt-4 text-sm text-muted">{text}</p>;
}

function PartTimeCard({
  title,
  labelPrefix,
  items,
}: {
  title: string;
  labelPrefix: string;
  items: { part: number; avgSeconds: number; avgAccuracy: number; samples: number }[];
}) {
  return (
    <div className="rounded-2xl border border-edge bg-bg p-5 shadow-sm">
      <h3 className="font-semibold">{title}</h3>
      {items.length === 0 ? (
        <p className="mt-3 text-xs text-muted">暂无正式模考统计数据。</p>
      ) : (
        <ul className="mt-3 space-y-2.5 text-sm">
          {items.map((item) => (
            <li key={item.part} className="flex items-center justify-between gap-3">
              <span className="font-medium">
                {labelPrefix} {item.part}
              </span>
              <span className="text-xs tabular-nums text-muted">
                平均用时{" "}
                <strong className="text-fg">
                  {item.avgSeconds > 0 ? formatMinutesSeconds(item.avgSeconds) : "—"}
                </strong>
              </span>
              <span className="w-16 text-right font-semibold tabular-nums">
                {item.avgAccuracy}%
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function ScoreTrendChart({ points }: { points: ScorePoint[] }) {
  const width = 640;
  const height = 200;
  const padX = 38;
  const padY = 20;
  const minBand = 4;
  const maxBand = 9;

  const toX = (i: number) =>
    points.length === 1
      ? width / 2
      : padX + (i / (points.length - 1)) * (width - padX * 2);
  const toY = (band: number) => {
    const clamped = Math.max(minBand, Math.min(maxBand, band));
    return height - padY - ((clamped - minBand) / (maxBand - minBand)) * (height - padY * 2);
  };

  const polyline = points.map((p, i) => `${toX(i)},${toY(p.band)}`).join(" ");

  return (
    <div className="mt-4 overflow-x-auto">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label="Mock exam band score trend"
        className="h-52 w-full min-w-[20rem]"
      >
        {[4, 5, 6, 7, 8, 9].map((b) => {
          const y = toY(b);
          return (
            <g key={b}>
              <line
                x1={padX}
                y1={y}
                x2={width - padX}
                y2={y}
                stroke="var(--border)"
                strokeDasharray="3 3"
              />
              <text
                x={padX - 8}
                y={y + 4}
                textAnchor="end"
                fontSize="11"
                fill="var(--muted)"
              >
                {b}.0
              </text>
            </g>
          );
        })}

        {points.length > 1 && (
          <polyline
            fill="none"
            stroke="var(--accent)"
            strokeWidth="2.5"
            points={polyline}
          />
        )}

        {points.map((p, i) => {
          const x = toX(i);
          const y = toY(p.band);
          return (
            <g key={p.id}>
              <circle cx={x} cy={y} r="5" fill="var(--accent)" />
              <text
                x={x}
                y={y - 10}
                textAnchor="middle"
                fontSize="11"
                fontWeight="700"
                fill="var(--fg)"
              >
                {formatBand(p.band)}
              </text>
              <text
                x={x}
                y={height - 4}
                textAnchor="middle"
                fontSize="10"
                fill="var(--muted)"
              >
                {p.label}
              </text>
              <title>{`${p.title} (${p.type}) · Band ${formatBand(p.band)} (${p.raw}/${p.total})`}</title>
            </g>
          );
        })}
      </svg>
    </div>
  );
}
