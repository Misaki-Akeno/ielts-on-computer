"use client";

import { useState } from "react";
import { useTestStore } from "@/lib/store";
import { reviewPayload } from "@/lib/review";

export function ReviewCopy() {
  const session = useTestStore((s) => s.session);
  const [status, setStatus] = useState<"ready" | "copied" | "manual">("ready");
  if (!session?.paperId) return null;
  const payload = JSON.stringify(reviewPayload(session.paperId, session.test, session.responses));

  async function copy() {
    try {
      await navigator.clipboard.writeText(payload);
      setStatus("copied");
    } catch {
      setStatus("manual");
    }
  }

  return (
    <div>
      <button
        type="button"
        onClick={copy}
        aria-live="polite"
        title="Copy the paper ID and your answers for review_answers in your local agent"
        className="rounded border border-[var(--border-strong)] px-4 py-2 text-sm font-medium"
      >
        {status === "copied" ? "Copied for agent" : "Copy for agent"}
      </button>
      {status === "manual" && (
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
