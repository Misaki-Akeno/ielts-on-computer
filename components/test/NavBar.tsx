"use client";

import { useEffect, useMemo, useRef } from "react";
import type { Test } from "@/lib/schema";
import { useTestStore, NO_RESPONSES, NO_FLAGS } from "@/lib/store";
import { partNavLabel } from "@/lib/exam";
import { answeredSet, navEntries } from "@/lib/progress";

export function NavBar({ test, onGoTo }: { test: Test; onGoTo: (n: number, part: number) => void }) {
  const activeQuestion = useTestStore((s) => s.session?.activeQuestion ?? 1);
  const responses = useTestStore((s) => s.session?.responses ?? NO_RESPONSES);
  const flagged = useTestStore((s) => s.session?.flagged ?? NO_FLAGS);
  const toggle = useTestStore((s) => s.toggleFlag);
  const entries = useMemo(() => navEntries(test), [test]);
  const answers = useMemo(() => answeredSet(test, responses), [test, responses]);
  const index = entries.findIndex((q) => q.n === activeQuestion);
  const current = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    current.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeQuestion]);
  function step(delta: number) {
    const entry = entries[index + delta];
    if (entry) onGoTo(entry.n, entry.part);
  }
  return (
    <nav className="exam-nav" aria-label="Question navigation">
      <label className="review-check">
        <input
          type="checkbox"
          checked={flagged.includes(activeQuestion)}
          onChange={() => toggle(activeQuestion)}
        />
        Review
      </label>
      <div className="number-strip">
        {test.parts.map((part) => {
          const navLabel = partNavLabel(part);
          return (
            <div key={part.part} className="number-set" role="group" aria-label={part.heading ?? navLabel}>
              <strong>{navLabel}</strong>
              {entries
                .filter((e) => e.part === part.part)
                .map(({ n }) => {
                  const status =
                    (answers.has(n) ? "answered" : "unanswered") +
                    (flagged.includes(n) ? ", marked for review" : "");
                  return (
                    <button
                      type="button"
                      key={n}
                      onClick={() => onGoTo(n, part.part)}
                      title={`${part.heading ?? navLabel}, question ${n} · ${status}`}
                      ref={activeQuestion === n ? current : undefined}
                      aria-label={`Question ${n}, ${status}`}
                      aria-current={activeQuestion === n ? "step" : undefined}
                      data-answered={answers.has(n)}
                      data-review={flagged.includes(n)}
                    >
                      {n}
                    </button>
                  );
                })}
            </div>
          );
        })}
      </div>
      <div className="step-buttons">
        {[-1, 1].map((delta) => (
          <button
            key={delta}
            type="button"
            onClick={() => step(delta)}
            aria-label={delta < 0 ? "Previous question" : "Next question"}
            disabled={!entries[index + delta]}
          >
            <svg width="32" height="32" viewBox="0 0 24 24" aria-hidden>
              <path
                d={delta < 0 ? "M14 4 6 12l8 8M6 12h16" : "m10 4 8 8-8 8M2 12h16"}
                fill="none"
                stroke="currentColor"
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth="5"
              />
            </svg>
          </button>
        ))}
      </div>
    </nav>
  );
}
