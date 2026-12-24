"use client";

import { useState } from "react";
import type { TranscriptEntry } from "@/lib/schema";

export function TranscriptPane({
  part,
  heading,
  entries,
  embedded = false,
}: {
  part: number;
  heading?: string;
  entries: TranscriptEntry[];
  /** True when rendered inside the ResultsScreen drawer instead of ExamReviewPane. */
  embedded?: boolean;
}) {
  const [masked, setMasked] = useState(false);
  const [revealed, setRevealed] = useState<Set<number>>(new Set());

  function toggleMask() {
    setMasked((prev) => {
      if (prev) setRevealed(new Set());
      return !prev;
    });
  }

  function toggleReveal(index: number) {
    if (!masked) return;
    setRevealed((prev) => {
      const next = new Set(prev);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  }

  return (
    <article className={embedded ? "transcript-body transcript-embedded" : "passage-body transcript-body"}>
      <header className="transcript-header">
        <div>
          <h2>{heading ? `${heading} · 听力原文` : `Part ${part} · 听力原文`}</h2>
          <p className="transcript-hint">
            {masked
              ? "盲听遮罩已开启：点击任意段落可单独显示/隐藏"
              : embedded
                ? "可配合上方播放器倍速 / A-B 区间循环精听"
                : "可配合上方倍速 / A-B 区间循环精听，选中文本右键可高亮或记笔记"}
          </p>
        </div>
        <button
          type="button"
          onClick={toggleMask}
          className={
            embedded
              ? "rounded border border-edge bg-bg px-2.5 py-1 text-xs font-medium hover:border-accent"
              : "exam-tool"
          }
          style={
            masked
              ? { background: "var(--selected)", color: "var(--selected-ink)", borderColor: "var(--selected)" }
              : undefined
          }
        >
          {masked ? "显示全部原文" : "盲听遮罩"}
        </button>
      </header>

      <div className="transcript-list">
        {entries.map((entry, idx) => {
          const isBlurred = masked && !revealed.has(idx);
          return (
            <div
              key={idx}
              className={`transcript-turn${isBlurred ? " transcript-blurred" : ""}`}
              onClick={masked ? () => toggleReveal(idx) : undefined}
              title={isBlurred ? "点击显示本段原文" : masked ? "点击重新遮罩" : undefined}
            >
              {entry.speaker && <span className="transcript-speaker">{entry.speaker}</span>}
              <p className="transcript-text">{entry.text}</p>
            </div>
          );
        })}
      </div>
    </article>
  );
}
