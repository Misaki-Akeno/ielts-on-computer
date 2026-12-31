"use client";

import { useEffect, useState } from "react";
import { categoryLabel } from "@/lib/analytics";
import { partDisplayLabel } from "@/lib/exam";
import type { Test } from "@/lib/schema";
import type { QuestionResult, ScoreReport } from "@/lib/scoring";
import { useTestStore, type Session } from "@/lib/store";
import { GroupView } from "@/components/questions/GroupView";
import { AnnotationPane } from "@/components/test/AnnotationPane";
import { NotesButton, NotesPanel } from "@/components/test/NotesPanel";
import { OptionsMenu } from "@/components/test/OptionsMenu";
import { Passage } from "@/components/test/Passage";
import { SplitPane } from "@/components/test/SplitPane";
import { ReviewAudioPlayer } from "./ReviewAudioPlayer";
import { ReviewCopy } from "./ReviewCopy";
import { TranscriptPane } from "./TranscriptPane";

export function ExamReviewPane({
  session,
  report,
  reviewTest,
  selectedQuestion,
  mistakeNumbers,
  backLabel = "← 返回成绩单",
  modeLabel = "复盘模式",
  onSelectQuestion,
  onToggleMistake,
  onClose,
}: {
  session: Session;
  report: ScoreReport;
  /** Optional subset test (e.g. only completed parts of an unfinished exam) so uncompleted parts stay hidden. */
  reviewTest?: Test;
  selectedQuestion: number;
  mistakeNumbers: Set<number>;
  backLabel?: string;
  modeLabel?: string;
  onSelectQuestion: (n: number) => void;
  onToggleMistake: (q: QuestionResult) => void;
  onClose: () => void;
}) {
  const navigate = useTestStore((s) => s.navigate);
  const [note, setNote] = useState<string | null>(null);
  const [showTranscript, setShowTranscript] = useState(true);

  const test = reviewTest ?? session.test;
  const { activePart } = session;
  const reading = test.type === "reading";
  const part = test.parts.find((p) => p.part === activePart) ?? test.parts[0];
  const hasTranscript = !reading && Boolean(part.transcript && part.transcript.length > 0);
  const currentResult = report.questions.find((q) => q.n === selectedQuestion) ?? report.questions[0];
  const wrongQuestions = report.questions.filter((q) => !q.correct);

  // Sync activePart / activeQuestion in store and scroll to the clicked question.
  useEffect(() => {
    const target = report.questions.find((q) => q.n === selectedQuestion);
    if (!target) return;
    if (session.activePart !== target.part || session.activeQuestion !== target.n) {
      navigate(target.part, target.n);
    }
    const raf = requestAnimationFrame(() => {
      const el = document.getElementById("q-" + target.n);
      if (!el) return;
      const wrapper = el.closest<HTMLElement>("[data-question]") ?? el;
      wrapper.scrollIntoView({ block: "center", inline: "nearest" });
    });
    return () => cancelAnimationFrame(raf);
  }, [selectedQuestion, report.questions, navigate, session.activePart, session.activeQuestion]);

  function jumpWrong(delta: -1 | 1) {
    if (wrongQuestions.length === 0) return;
    const idx = wrongQuestions.findIndex((q) => q.n === selectedQuestion);
    if (idx === -1) {
      onSelectQuestion(delta > 0 ? wrongQuestions[0].n : wrongQuestions[wrongQuestions.length - 1].n);
      return;
    }
    const next = (idx + delta + wrongQuestions.length) % wrongQuestions.length;
    onSelectQuestion(wrongQuestions[next].n);
  }

  function handlePartSwitch(partNum: number) {
    const firstInPart = report.questions.find((q) => q.part === partNum);
    if (firstInPart) onSelectQuestion(firstInPart.n);
    else navigate(partNum);
  }

  const currentNote = session.notes.find((item) => item.part === part.part && item.id === note);
  const inMistakeBook = currentResult ? mistakeNumbers.has(currentResult.n) : false;

  const questionsNode = (
    <AnnotationPane key={part.part} area="questions" part={part.part} onNote={setNote}>
      <div className="question-list">
        {part.groups.map((group, i) => (
          <GroupView key={i} group={group} />
        ))}
      </div>
    </AnnotationPane>
  );

  return (
    <div className="exam fixed inset-0 z-40">
      <style>{`::highlight(passage),::highlight(questions) { background-color:var(--highlight-bg); color:var(--highlight-fg) }
::highlight(passage-note),::highlight(questions-note) { text-decoration:underline 2px var(--note-underline) }
[data-question="${selectedQuestion}"] { outline: 2px solid var(--accent); outline-offset: 3px; border-radius: 4px; }`}</style>

      <header className="exam-header">
        <div className="exam-identity flex items-center gap-2">
          <button type="button" className="exam-tool" onClick={onClose}>
            {backLabel}
          </button>
          <span className="hidden text-xs sm:inline" title={test.title}>
            {modeLabel} · {test.title}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1">
          {test.parts.map((p) => (
            <button
              key={p.part}
              type="button"
              onClick={() => handlePartSwitch(p.part)}
              className="exam-tool"
              style={
                p.part === part.part
                  ? { background: "var(--selected)", color: "var(--selected-ink)", borderColor: "var(--selected)" }
                  : undefined
              }
            >
              {partDisplayLabel(p, test.type)}
            </button>
          ))}
        </div>

        <div className="exam-tools">
          {hasTranscript && (
            <button
              type="button"
              className="exam-tool"
              onClick={() => setShowTranscript((v) => !v)}
              style={
                showTranscript
                  ? { background: "var(--selected)", color: "var(--selected-ink)", borderColor: "var(--selected)" }
                  : undefined
              }
            >
              {showTranscript ? "隐藏原文" : "显示原文"}
            </button>
          )}
          <ReviewCopy
            test={test}
            label="复制给 AI 解析"
            copiedLabel="已复制 ✓"
            compact
          />
          <NotesButton
            onClick={() =>
              setNote(
                currentNote ? null : (session.notes.find((item) => item.part === part.part)?.id ?? null),
              )
            }
          />
          <OptionsMenu />
        </div>
      </header>

      {currentResult && (
        <div
          className="flex flex-wrap items-center justify-between gap-2 border-b border-edge bg-panel px-4 py-2 text-sm"
          style={{ flex: "none" }}
        >
          <div className="flex flex-wrap items-center gap-3">
            <span className="font-bold tabular-nums">第 {currentResult.n} 题</span>
            <span
              className="rounded px-2 py-0.5 text-xs font-bold"
              style={{
                color: currentResult.correct ? "var(--correct)" : "var(--incorrect)",
                border: `1px solid ${currentResult.correct ? "var(--correct)" : "var(--incorrect)"}`,
              }}
            >
              {currentResult.correct ? "✓ 正确" : "✕ 错误"}
            </span>
            <span className="rounded bg-bg px-2 py-0.5 text-xs text-muted">
              {categoryLabel(currentResult.questionType, currentResult.groupType)}
            </span>
            <span>
              <span className="text-muted">你的答案：</span>
              <strong>{currentResult.blank ? "（未作答）" : currentResult.given}</strong>
            </span>
            <span>
              <span className="text-muted">标准答案：</span>
              <strong style={{ color: "var(--correct)" }}>{currentResult.expected}</strong>
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {wrongQuestions.length > 0 && (
              <>
                <button type="button" className="exam-tool" onClick={() => jumpWrong(-1)}>
                  ‹ 上一错题
                </button>
                <button type="button" className="exam-tool" onClick={() => jumpWrong(1)}>
                  下一错题 ›
                </button>
              </>
            )}
            <button
              type="button"
              className={inMistakeBook ? "exam-tool" : "exam-action"}
              onClick={() => onToggleMistake(currentResult)}
            >
              {inMistakeBook ? "已在错题本 ✓" : "+ 加入错题本"}
            </button>
          </div>
        </div>
      )}

      {!reading && test.audio && test.audio.length > 0 && (
        <ReviewAudioPlayer
          tracks={test.audio}
          activePart={part.part}
          onPartChange={handlePartSwitch}
          compact
        />
      )}

      <div className="exam-workspace">
        {reading && part.passage ? (
          <SplitPane
            left={
              <AnnotationPane key={part.part} area="passage" part={part.part} onNote={setNote}>
                <Passage passage={part.passage} />
              </AnnotationPane>
            }
            right={questionsNode}
          />
        ) : hasTranscript && showTranscript && part.transcript ? (
          <SplitPane
            left={
              <AnnotationPane key={part.part} area="passage" part={part.part} onNote={setNote}>
                <TranscriptPane
                  key={part.part}
                  part={part.part}
                  heading={partDisplayLabel(part, test.type)}
                  entries={part.transcript}
                />
              </AnnotationPane>
            }
            right={<div className="listening-pane">{questionsNode}</div>}
          />
        ) : (
          <div className="listening-pane">{questionsNode}</div>
        )}
        <NotesPanel openId={currentNote?.id ?? null} onClose={() => setNote(null)} onSelect={setNote} />
      </div>

      <footer className="exam-nav border-t border-edge bg-panel">
        <div className="number-strip">
          {report.questions.map((q) => (
            <button
              key={q.n}
              type="button"
              aria-current={q.n === selectedQuestion ? "true" : undefined}
              onClick={() => onSelectQuestion(q.n)}
              style={{
                width: 28,
                height: 28,
                border: "1px solid var(--border-strong)",
                fontWeight: q.n === selectedQuestion ? 700 : 500,
                background:
                  q.n === selectedQuestion
                    ? "var(--selected)"
                    : q.correct
                      ? "color-mix(in srgb, var(--correct) 16%, var(--bg))"
                      : "color-mix(in srgb, var(--incorrect) 18%, var(--bg))",
                color:
                  q.n === selectedQuestion
                    ? "var(--selected-ink)"
                    : q.correct
                      ? "var(--correct)"
                      : "var(--incorrect)",
              }}
              title={`Q${q.n} (${q.correct ? "正确" : "错误"})`}
            >
              {q.n}
            </button>
          ))}
        </div>
      </footer>
    </div>
  );
}
