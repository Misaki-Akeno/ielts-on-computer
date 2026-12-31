"use client";

import { useState } from "react";
import type { Test } from "@/lib/schema";
import { useTestStore } from "@/lib/store";
import { reviewPayload } from "@/lib/review";

export function ReviewCopy({
  test,
  label = "Copy for agent",
  copiedLabel = "Copied for agent",
  className,
  compact = false,
}: {
  /** Optional subset test (e.g. only completed parts in single-part mode). Defaults to full session.test. */
  test?: Test;
  label?: string;
  copiedLabel?: string;
  className?: string;
  compact?: boolean;
}) {
  const session = useTestStore((s) => s.session);
  const [status, setStatus] = useState<"ready" | "copied" | "manual">("ready");
  if (!session?.paperId) return null;
  const targetTest = test ?? session.test;
  const payload = JSON.stringify(reviewPayload(session.paperId, targetTest, session.responses));

  async function copy() {
    try {
      await navigator.clipboard.writeText(payload);
      setStatus("copied");
      window.setTimeout(() => setStatus((cur) => (cur === "copied" ? "ready" : cur)), 2500);
    } catch {
      if (compact) {
        window.prompt("复制以下 JSON 给 AI 助手进行解析（review_answers）：", payload);
      } else {
        setStatus("manual");
      }
    }
  }

  return (
    <div className={compact ? "inline-flex items-center" : undefined}>
      <button
        type="button"
        onClick={copy}
        aria-live="polite"
        title="复制试卷 ID 与已完成题目的作答 JSON，粘贴给 AI 助手即可立即逐题解析（未完成 Part 不会被包含）"
        className={
          className ??
          (compact
            ? "exam-tool"
            : "rounded border border-[var(--border-strong)] px-4 py-2 text-sm font-medium")
        }
      >
        {status === "copied" ? copiedLabel : label}
      </button>
      {!compact && status === "manual" && (
        <label className="mt-2 block text-sm">
          Copy these answers into your agent
          <textarea
            className="mt-1 block w-full"
            readOnly
            rows={3}
            value={payload}
            onFocus={(e) => e.target.select()}
          />
        </label>
      )}
    </div>
  );
}
