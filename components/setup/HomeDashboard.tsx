"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { listeningTime, partDisplayLabel } from "@/lib/exam";
import {
  buildEmergencyDraftBackup,
  loadStudyOverview,
  triggerBackupDownload,
} from "@/lib/persistence";
import { answeredSet, navEntries } from "@/lib/progress";
import { useTestStore } from "@/lib/store";
import { formatClock } from "@/lib/useTimer";
import { PartialReviewModal } from "@/components/test/PartialReviewModal";

export function HomeDashboard() {
  const router = useRouter();
  const hydrated = useTestStore((s) => s.hydrated);
  const phase = useTestStore((s) => s.phase);
  const session = useTestStore((s) => s.session);
  const storageError = useTestStore((s) => s.storageError);
  const submitError = useTestStore((s) => s.submitError);
  const submitting = useTestStore((s) => s.submitting);
  const pendingSubmission = useTestStore((s) => s.pendingSubmission);
  const retrySubmit = useTestStore((s) => s.retrySubmit);
  const resumeSavedSession = useTestStore((s) => s.resumeSavedSession);
  const openPartHub = useTestStore((s) => s.openPartHub);
  const convertToPartSession = useTestStore((s) => s.convertToPartSession);
  const reset = useTestStore((s) => s.reset);
  const retrySaveSession = useTestStore((s) => s.retrySaveSession);

  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [showPartialReviewModal, setShowPartialReviewModal] = useState(false);
  const [summary, setSummary] = useState<{ exams: number; mistakes: number; pendingMistakes: number } | null>(
    null,
  );
  const [now] = useState(() => Date.now());

  useEffect(() => {
    let active = true;
    loadStudyOverview()
      .then(({ attempts, mistakes }) => {
        if (!active) return;
        const formal = attempts.filter((a) => !a.isPractice && !a.isRedo);
        setSummary({
          exams: formal.length,
          mistakes: mistakes.length,
          pendingMistakes: mistakes.filter((m) => m.status !== "mastered").length,
        });
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [phase]);

  const hasUnfinished = hydrated && phase === "running" && session !== null && !session.endedBy;

  const answeredCount = hasUnfinished ? answeredSet(session.test, session.responses).size : 0;
  const totalCount = hasUnfinished ? navEntries(session.test).length : 0;

  let remainingLabel = "不限时练习";
  if (hasUnfinished && session.partSession) {
    const doneParts = session.partSession.completedParts;
    const total = session.test.parts.length;
    const partNames = doneParts
      .map((num) => {
        const def = session.test.parts.find((p) => p.part === num);
        return def ? partDisplayLabel(def, session.test.type) : `Part ${num}`;
      })
      .join("、");
    remainingLabel =
      doneParts.length > 0
        ? `已完成 ${partNames}（${doneParts.length}/${total}）· 可立即复盘已完成部分`
        : `已完成 0/${total} 个 ${session.test.type === "reading" ? "Passage" : "Part"} · 全部完成后合成完整成绩`;
  } else if (hasUnfinished && !session.practice) {
    if (session.test.type === "listening" && session.audioPart > 0) {
      const idx = session.test.audio?.findIndex((t) => t.part === session.audioPart) ?? 0;
      const secs = listeningTime(session.durations, Math.max(0, idx), session.position);
      remainingLabel = `Part ${session.audioPart} · 剩余约 ${formatClock(secs)}`;
    } else {
      const ms =
        session.remainingMs != null && session.remainingMs > 0
          ? session.remainingMs
          : session.endsAt != null
            ? Math.max(0, session.endsAt - now)
            : 0;
      remainingLabel = `剩余 ${formatClock(Math.ceil(ms / 1000))}`;
    }
  }

  const savedAtLabel =
    hasUnfinished && session.updatedAt
      ? new Date(session.updatedAt).toLocaleString("zh-CN", {
          month: "2-digit",
          day: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
        })
      : null;

  function handleExportDraftBackup() {
    triggerBackupDownload(
      buildEmergencyDraftBackup(session, pendingSubmission),
      pendingSubmission ? "ielts-unsynced-result" : "ielts-exam-draft",
    );
  }

  return (
    <div className="space-y-4">
      {pendingSubmission && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border-2 border-incorrect/60 bg-panel px-4 py-3 text-sm"
        >
          <div className="space-y-0.5">
            <p className="font-semibold text-incorrect">
              有 1 份未成功上传云端的交卷成绩：{pendingSubmission.title}（{pendingSubmission.raw}/{pendingSubmission.total}）
            </p>
            <p className="text-xs text-muted">
              {submitError ?? "上次交卷时网络异常，成绩已安全保留在本机容灾缓存中，可一键重试提交。"}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={submitting}
              onClick={() => void retrySubmit()}
              className="rounded-md bg-accent px-3.5 py-1.5 text-xs font-semibold text-accent-fg disabled:opacity-60"
            >
              {submitting ? "正在重试…" : "立即重试交卷"}
            </button>
            <button
              type="button"
              onClick={handleExportDraftBackup}
              className="rounded-md border border-edge-strong bg-bg px-3 py-1.5 text-xs font-medium hover:border-accent"
            >
              导出该成绩
            </button>
          </div>
        </div>
      )}

      {storageError && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-incorrect/50 bg-panel px-4 py-3 text-sm"
        >
          <p className="text-incorrect">{storageError}</p>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void retrySaveSession()}
              className="rounded-md border border-edge-strong bg-bg px-3 py-1 text-xs font-medium hover:border-accent"
            >
              重试保存
            </button>
            <button
              type="button"
              onClick={handleExportDraftBackup}
              className="rounded-md bg-accent px-3 py-1 text-xs font-semibold text-accent-fg"
            >
              导出本地草稿
            </button>
          </div>
        </div>
      )}

      {hasUnfinished && (
        <section
          aria-label="继续上次考试"
          className="rounded-2xl border-2 border-accent/60 bg-bg p-5 shadow-sm sm:p-6"
        >
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="min-w-0 space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded-full bg-accent/10 px-2.5 py-0.5 text-xs font-semibold text-accent">
                  {session.partSession
                    ? `分 Part 进行中 (${session.partSession.completedParts.length}/${session.test.parts.length})`
                    : session.practice?.mode === "redo"
                      ? "未完成的错题重做"
                      : session.practice
                        ? "未完成的练习"
                        : "未完成的模考"}
                </span>
                <span className="text-xs uppercase tracking-wide text-muted">
                  {session.test.type === "reading" ? "Reading" : "Listening"}
                </span>
                {savedAtLabel && <span className="text-xs text-muted">上次保存 {savedAtLabel}</span>}
              </div>
              <h2 className="truncate font-serif text-xl font-semibold tracking-tight sm:text-2xl">
                {session.test.title}
              </h2>
              <p className="text-sm text-muted">
                已作答 <strong className="text-fg">{answeredCount}</strong> / {totalCount} 题 · {remainingLabel}
                {session.highlights.length > 0 && ` · ${session.highlights.length} 处高亮`}
                {session.notes.length > 0 && ` · ${session.notes.length} 条笔记`}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {confirmDiscard ? (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      reset();
                      setConfirmDiscard(false);
                    }}
                    className="rounded-lg border border-incorrect px-3.5 py-2 text-sm font-semibold text-incorrect hover:bg-panel"
                  >
                    确认放弃
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDiscard(false)}
                    className="rounded-lg border border-edge px-3 py-2 text-sm text-muted hover:text-fg"
                  >
                    取消
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmDiscard(true)}
                  className="rounded-lg border border-edge px-3.5 py-2 text-sm font-medium text-muted hover:border-edge-strong hover:text-fg"
                >
                  放弃记录
                </button>
              )}
              {session.partSession && session.partSession.completedParts.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    resumeSavedSession();
                    openPartHub();
                    router.push("/test?review=1");
                  }}
                  className="rounded-lg border border-accent bg-bg px-4 py-2 text-sm font-semibold text-accent hover:bg-panel"
                >
                  复盘已完成部分
                </button>
              )}
              {!session.partSession && !session.practice && session.test.parts.length > 1 && (
                <button
                  type="button"
                  onClick={() => setShowPartialReviewModal(true)}
                  className="rounded-lg border border-accent bg-bg px-4 py-2 text-sm font-semibold text-accent hover:bg-panel"
                >
                  阶段复盘
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  resumeSavedSession();
                  router.push("/test");
                }}
                className="rounded-lg bg-accent px-5 py-2 text-sm font-semibold text-accent-fg transition-opacity hover:opacity-90"
              >
                {session.partSession ? "继续分 Part 测试 →" : "继续上次考试 →"}
              </button>
            </div>
          </div>
        </section>
      )}

      <section className="grid gap-3 pt-2 sm:grid-cols-2 sm:gap-5">
        <Link
          href="/history"
          className="group flex items-center justify-between gap-4 rounded-2xl border border-edge bg-bg px-5 py-4 transition-colors hover:border-accent"
        >
          <div>
            <p className="font-semibold">学习记录与薄弱题型统计</p>
            <p className="mt-0.5 text-sm text-muted">
              {summary
                ? `已完成 ${summary.exams} 次模考 · 错题本 ${summary.pendingMistakes} 题待复习`
                : "查看分数趋势、各题型正确率与错题本"}
            </p>
          </div>
          <span
            aria-hidden
            className="rounded-full bg-panel px-2.5 py-1 text-sm text-accent transition-colors group-hover:bg-accent group-hover:text-accent-fg"
          >
            →
          </span>
        </Link>

        <Link
          href="/history?tab=backup"
          className="group flex items-center justify-between gap-4 rounded-2xl border border-edge bg-bg px-5 py-4 transition-colors hover:border-accent"
        >
          <div>
            <p className="font-semibold">导出 / 恢复学习数据</p>
            <p className="mt-0.5 text-sm text-muted">
              云端 Neon PostgreSQL 自动持久化，支持跨设备继续与 JSON 备份恢复
            </p>
          </div>
          <span
            aria-hidden
            className="rounded-full bg-panel px-2.5 py-1 text-sm text-accent transition-colors group-hover:bg-accent group-hover:text-accent-fg"
          >
            →
          </span>
        </Link>
      </section>
      {showPartialReviewModal && hasUnfinished && session && (
        <PartialReviewModal
          session={session}
          onClose={() => setShowPartialReviewModal(false)}
          onConfirm={(selectedParts) => {
            setShowPartialReviewModal(false);
            resumeSavedSession();
            const outcome = convertToPartSession(selectedParts, `/setup/${session.test.type}`);
            if (outcome === "combined") {
              router.push("/results");
            } else if (outcome === "checkpoint") {
              router.push("/test?review=1");
            }
          }}
        />
      )}
    </div>
  );
}
