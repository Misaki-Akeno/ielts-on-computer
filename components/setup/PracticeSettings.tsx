"use client";

import { partDisplayLabel } from "@/lib/exam";
import type { PartHistorySummary } from "@/lib/paperHistory";
import { groupQuestionNumbers, type Test } from "@/lib/schema";

export type PracticeMode = "exam" | "part";

export type PartProgressMap = Record<
  number,
  {
    completed: boolean;
    answered: number;
    total: number;
    score?: { raw: number; total: number };
  }
>;

export function PracticeSettings({
  test,
  mode,
  selectedPart,
  partProgress,
  partHistory,
  onMode,
  onPart,
}: {
  test: Test;
  mode: PracticeMode;
  selectedPart: number;
  partProgress?: PartProgressMap;
  partHistory?: Record<number, PartHistorySummary>;
  onMode: (mode: PracticeMode) => void;
  onPart: (partNumber: number) => void;
}) {
  const partLabel = test.type === "reading" ? "Passage" : "Part";

  return (
    <fieldset className="min-w-0">
      <legend className="mb-2 text-sm font-semibold">Practice mode</legend>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,9rem),1fr))] gap-2">
        <ModeButton active={mode === "exam"} onClick={() => onMode("exam")}>
          <span className="block">Full test</span>
          <span className="mt-0.5 block text-xs font-normal text-muted">完整模考</span>
        </ModeButton>
        <ModeButton active={mode === "part"} onClick={() => onMode("part")}>
          <span className="block">Single part</span>
          <span className="mt-0.5 block text-xs font-normal text-muted">
            逐 {partLabel} 完成 · 自动合成完整成绩
          </span>
        </ModeButton>
      </div>
      {mode === "part" && (
        <div className="mt-4 rounded-xl bg-panel p-4">
          <div
            role="group"
            aria-label={partLabel + " selection"}
            className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,10.5rem),1fr))] gap-2"
          >
            {test.parts.map((part) => {
              const numbers = part.groups.flatMap(groupQuestionNumbers);
              const range =
                numbers.length > 0 ? `Q${numbers[0]}–${numbers[numbers.length - 1]}` : "";
              const progress = partProgress?.[part.part];
              const history = partHistory?.[part.part];
              const isCompleted = Boolean(progress?.completed);
              const isSelected = !isCompleted && part.part === selectedPart;

              return (
                <button
                  key={part.part}
                  type="button"
                  disabled={isCompleted}
                  aria-pressed={isSelected}
                  onClick={() => onPart(part.part)}
                  className={
                    "flex flex-col items-start rounded-lg border px-3 py-2.5 text-left transition-colors " +
                    (isCompleted
                      ? "cursor-default border-correct/40 bg-[color-mix(in_srgb,var(--correct)_7%,var(--bg))] opacity-85"
                      : isSelected
                        ? "border-accent bg-accent text-accent-fg"
                        : history
                          ? "border-edge-strong bg-bg hover:border-accent"
                          : "border-edge bg-bg hover:border-accent")
                  }
                >
                  <div className="flex w-full items-center justify-between gap-2">
                    <span className="text-sm font-semibold">
                      {partDisplayLabel(part, test.type)}
                    </span>
                    <span
                      className={
                        "text-xs tabular-nums " +
                        (isSelected ? "text-accent-fg/85" : "text-muted")
                      }
                    >
                      {range}
                    </span>
                  </div>
                  <span
                    className={
                      "mt-1 text-xs " +
                      (isCompleted
                        ? "font-medium text-correct"
                        : isSelected
                          ? "text-accent-fg/90"
                          : history
                            ? "font-medium text-correct"
                            : "text-muted")
                    }
                  >
                    {isCompleted
                      ? progress?.score
                        ? `✓ 已完成 · ${progress.score.raw}/${progress.score.total}`
                        : "✓ 已完成"
                      : progress && progress.answered > 0
                        ? `进行中 · 已答 ${progress.answered}/${progress.total}`
                        : history
                          ? `曾刷过 · ${history.latestCorrect}/${history.latestTotal}`
                          : `${numbers.length} 题`}
                  </span>
                </button>
              );
            })}
          </div>
          <p className="mt-3 text-xs text-muted">
            每个 {partLabel} 可分开作答并随时暂停；做完全部 {test.parts.length} 个 {partLabel} 后将自动合并为 1 份完整测试成绩，也可随时中途放弃。
          </p>
        </div>
      )}
    </fieldset>
  );
}

function ModeButton({
  active,
  onClick,
  children,
}: {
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
