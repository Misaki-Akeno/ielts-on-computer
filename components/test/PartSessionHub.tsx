"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { formatMinutesSeconds } from "@/lib/analytics";
import {
  getAudioCacheEntry,
  getCachedAudioSrc,
  preloadAudioTrack,
  subscribeAudioCache,
  type TrackCacheEntry,
} from "@/lib/audioCache";
import { partDisplayLabel } from "@/lib/exam";
import { practiceAnswerKey, selectPracticePart, tracksForPart } from "@/lib/practice";
import { answeredSet } from "@/lib/progress";
import { groupQuestionNumbers, type Part } from "@/lib/schema";
import { score } from "@/lib/scoring";
import { useTestStore, type Session } from "@/lib/store";
import { TranscriptPane } from "@/components/results/TranscriptPane";
import { Modal } from "./Modal";

export function PartSessionHub({ session }: { session: Session }) {
  const router = useRouter();
  const selectPartToWork = useTestStore((s) => s.selectPartToWork);
  const reset = useTestStore((s) => s.reset);
  const partSession = session.partSession;
  const completedSet = useMemo(
    () => new Set(partSession?.completedParts ?? []),
    [partSession?.completedParts],
  );
  const [expandedReviewPart, setExpandedReviewPart] = useState<number | null>(
    partSession?.lastCompletedPart ?? null,
  );
  const [expandedTranscriptPart, setExpandedTranscriptPart] = useState<number | null>(null);
  const [confirmAbandon, setConfirmAbandon] = useState(false);

  const { test } = session;
  const totalParts = test.parts.length;
  const completedCount = completedSet.size;
  const remainingParts = useMemo(
    () => test.parts.filter((p) => !completedSet.has(p.part)),
    [test.parts, completedSet],
  );
  const nextPart = remainingParts[0];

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
              当前进度已自动保存至本机与云端，你可以随时离开并在首页继续剩余 Part，也可以随时中途放弃。
            </p>
          </div>
        </section>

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
              onToggleReview={() =>
                setExpandedReviewPart((cur) => (cur === part.part ? null : part.part))
              }
              onToggleTranscript={() =>
                setExpandedTranscriptPart((cur) => (cur === part.part ? null : part.part))
              }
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
  onToggleReview,
  onToggleTranscript,
  onStart,
}: {
  session: Session;
  part: Part;
  completed: boolean;
  isNext: boolean;
  isLastCompleted: boolean;
  reviewOpen: boolean;
  transcriptOpen: boolean;
  onToggleReview: () => void;
  onToggleTranscript: () => void;
  onStart: () => void;
}) {
  const { test, key, responses, partTimeMs } = session;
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

  const timeSec = Math.round((partTimeMs?.[part.part] ?? 0) / 1000);
  const partTracks = test.type === "listening" ? (tracksForPart(test, part.part) ?? []) : [];
  const trackUrl = partTracks[0]?.url;
  const cacheEntry = useSyncExternalStore<TrackCacheEntry | null>(
    subscribeAudioCache,
    () => (trackUrl ? getAudioCacheEntry(trackUrl) : null),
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
              {timeSec > 0 && ` · 用时 ${formatMinutesSeconds(timeSec)}`}
            </p>
          ) : (
            <p className="text-xs text-muted">
              共 {numbers.length} 题
              {test.type === "listening" && trackUrl && (
                <>
                  {" · "}
                  {cacheEntry?.status === "ready"
                    ? "音频已缓存就绪"
                    : cacheEntry?.status === "failed"
                      ? "音频预加载失败（进入后仍可播放）"
                      : "音频准备中…"}
                </>
              )}
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {completed ? (
            <button
              type="button"
              onClick={onToggleReview}
              className="rounded-lg border border-edge-strong bg-bg px-3.5 py-2 text-sm font-medium hover:border-accent"
            >
              {reviewOpen ? "收起本 Part 核对" : "查看本 Part 核对"}
            </button>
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
            <div className="space-y-2 rounded-xl border border-edge bg-panel/50 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-muted">本 Part 录音回放</span>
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
              {partTracks.map((track) => (
                <audio
                  key={track.url}
                  controls
                  preload="metadata"
                  src={getCachedAudioSrc(track.url)}
                  className="w-full"
                />
              ))}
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

          <div className="overflow-x-auto rounded-xl border border-edge">
            <table className="w-full border-collapse text-left text-sm">
              <thead className="border-b border-edge bg-panel text-xs uppercase text-muted">
                <tr>
                  <th className="px-3 py-2">#</th>
                  <th className="px-3 py-2">你的答案</th>
                  <th className="px-3 py-2">正确答案</th>
                  <th className="px-3 py-2 text-right">结果</th>
                </tr>
              </thead>
              <tbody>
                {partReport.questions.map((q) => (
                  <tr key={q.n} className="border-b border-edge last:border-b-0">
                    <td className="px-3 py-2 font-mono text-xs">{q.n}</td>
                    <td className="px-3 py-2">
                      {q.blank ? <span className="text-muted">（未作答）</span> : q.given}
                    </td>
                    <td className="px-3 py-2 font-medium">{q.expected}</td>
                    <td
                      className={
                        "px-3 py-2 text-right font-semibold " +
                        (q.correct ? "text-correct" : "text-incorrect")
                      }
                    >
                      {q.correct ? "✓" : "✗"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
