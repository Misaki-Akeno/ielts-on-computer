"use client";

import { partDisplayLabel } from "@/lib/exam";
import { groupQuestionNumbers, type Test } from "@/lib/schema";

export type PracticeMode = "exam" | "question";

export function PracticeSettings({
  test, mode, partNumber, selected, onMode, onQuestion,
}: {
  test: Test;
  mode: PracticeMode;
  partNumber?: number;
  selected: number[];
  onMode: (mode: PracticeMode) => void;
  onQuestion: (n: number) => void;
}) {
  const partLabel = test.type === "reading" ? "Passage" : "Part";
  const activePart = test.parts.find((part) => part.part === partNumber) ?? test.parts[0];

  return (
    <fieldset className="min-w-0">
      <legend className="mb-2 text-sm font-semibold">Practice mode</legend>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,9rem),1fr))] gap-2">
        <ModeButton active={mode === "exam"} onClick={() => onMode("exam")}>Full test</ModeButton>
        <ModeButton active={mode === "question"} onClick={() => onMode("question")}>Single question</ModeButton>
      </div>
      {mode === "question" && (
        <div className="mt-5 rounded-xl bg-panel p-4">
          {test.parts.length > 1 && (
            <div role="group" aria-label={partLabel} className="mb-3 flex flex-wrap gap-1.5 border-b border-edge pb-3">
              {test.parts.map((part) => (
                <button
                  key={part.part}
                  type="button"
                  aria-pressed={part.part === activePart.part}
                  onClick={() => {
                    if (part.part !== activePart.part) onQuestion(groupQuestionNumbers(part.groups[0])[0]);
                  }}
                  className="rounded-md px-2.5 py-1.5 text-sm font-medium text-muted hover:text-fg aria-pressed:bg-bg aria-pressed:text-fg aria-pressed:shadow-sm"
                >
                  {partDisplayLabel(part, test.type)}
                </button>
              ))}
            </div>
          )}
          <div role="group" aria-label={partDisplayLabel(activePart, test.type) + " questions"} className="flex flex-wrap gap-1.5">
            {activePart.groups.flatMap(groupQuestionNumbers).map((n) => (
              <button
                type="button"
                key={n}
                aria-label={"Question " + n}
                aria-pressed={selected.includes(n)}
                onClick={() => onQuestion(n)}
                className="h-10 min-w-10 rounded-lg border border-edge bg-bg px-1 text-sm font-medium tabular-nums hover:border-accent aria-pressed:border-accent aria-pressed:bg-accent aria-pressed:text-accent-fg"
              >
                {n}
              </button>
            ))}
          </div>
          {selected.length > 1 && <p className="mt-3 text-xs text-muted">Answer these numbers together.</p>}
        </div>
      )}
    </fieldset>
  );
}

function ModeButton({ active, onClick, children }: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className="rounded-lg border border-edge px-3 py-2.5 text-left text-sm font-medium hover:border-accent aria-pressed:border-accent aria-pressed:bg-[color-mix(in_srgb,var(--accent)_6%,var(--bg))] aria-pressed:font-semibold aria-pressed:text-accent"
    >
      {children}
    </button>
  );
}
