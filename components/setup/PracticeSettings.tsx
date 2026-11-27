"use client";

import { groupQuestionNumbers, type Test } from "@/lib/schema";
import { formatDuration } from "@/lib/useTimer";

export type PracticeMode = "exam" | "question";

export function PracticeSettings({
  test, mode, selected, onMode, onQuestion,
}: {
  test: Test;
  mode: PracticeMode;
  selected: number[];
  onMode: (mode: PracticeMode) => void;
  onQuestion: (n: number) => void;
}) {
  const partLabel = test.type === "reading" ? "Passage" : "Part";
  const count = test.parts.reduce(
    (total, part) => total + part.groups.flatMap(groupQuestionNumbers).length,
    0,
  );

  return (
    <fieldset>
      <legend className="mb-3 text-base font-bold">Practice mode</legend>
      <div className="grid grid-cols-2 gap-2">
        <ModeButton active={mode === "exam"} onClick={() => onMode("exam")} title="Full test">
          {count} questions · {formatDuration(test.durationSeconds)}
        </ModeButton>
        <ModeButton active={mode === "question"} onClick={() => onMode("question")} title="Single question">
          Untimed practice
        </ModeButton>
      </div>

      {mode === "question" && (
        <div className="mt-5 space-y-3">
          {test.parts.map((part) => (
            <div key={part.part} className="grid grid-cols-[4.5rem_minmax(0,1fr)] items-start gap-2">
              <h3 className="pt-1.5 text-sm font-medium text-muted">{partLabel} {part.part}</h3>
              <div role="group" aria-label={partLabel + " " + part.part} className="flex flex-wrap gap-1.5">
                {part.groups.flatMap(groupQuestionNumbers).map((n) => (
                  <button
                    type="button"
                    key={n}
                    aria-label={"Question " + n}
                    aria-pressed={selected.includes(n)}
                    onClick={() => onQuestion(n)}
                    className="min-h-9 min-w-9 rounded-md border border-edge bg-bg px-1 text-sm font-medium tabular-nums hover:border-accent aria-pressed:border-accent aria-pressed:bg-accent aria-pressed:text-accent-fg"
                  >
                    {n}
                  </button>
                ))}
              </div>
            </div>
          ))}
          {selected.length > 1 && (
            <p className="text-sm text-muted">This question requires multiple choices. Answer the selected numbers together.</p>
          )}
        </div>
      )}
    </fieldset>
  );
}

function ModeButton({ active, onClick, title, children }: {
  active: boolean;
  onClick: () => void;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className="rounded-lg border border-edge bg-bg p-3 text-left hover:border-accent aria-pressed:border-accent aria-pressed:ring-1 aria-pressed:ring-accent"
    >
      <span className="block font-semibold">{title}</span>
      <span className="mt-0.5 block text-xs leading-relaxed text-muted">{children}</span>
    </button>
  );
}
