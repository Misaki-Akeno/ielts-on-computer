"use client";

import { useMemo, useState } from "react";
import { partDisplayLabel } from "@/lib/exam";
import { selectPracticePart } from "@/lib/practice";
import { answeredSet } from "@/lib/progress";
import { groupQuestionNumbers } from "@/lib/schema";
import type { Session } from "@/lib/store";
import { Modal } from "./Modal";

export function PartialReviewModal({
  session,
  onClose,
  onConfirm,
}: {
  session: Session;
  onClose: () => void;
  onConfirm: (selectedParts: number[]) => void;
}) {
  const { test, responses } = session;
  const partLabel = test.type === "reading" ? "Passage" : "Part";

  const partSummaries = useMemo(() => {
    return test.parts.map((part) => {
      const numbers = part.groups.flatMap(groupQuestionNumbers);
      const partTest = selectPracticePart(test, part.part);
      const answered = partTest ? answeredSet(partTest, responses).size : 0;
      const range =
        numbers.length > 0 ? `Q${numbers[0]}–${numbers[numbers.length - 1]}` : "";
      return {
        part: part.part,
        label: partDisplayLabel(part, test.type),
        range,
        answered,
        total: numbers.length,
      };
    });
  }, [test, responses]);

  const [selected, setSelected] = useState<number[]>(() => {
    const withAnswers = partSummaries.filter((p) => p.answered > 0).map((p) => p.part);
    if (withAnswers.length > 0) return withAnswers;
    return partSummaries[0] ? [partSummaries[0].part] : [];
  });

  const allSelected = selected.length === partSummaries.length && partSummaries.length > 0;

  function togglePart(partNumber: number) {
    setSelected((prev) =>
      prev.includes(partNumber)
        ? prev.filter((p) => p !== partNumber)
        : [...prev, partNumber].sort((a, b) => a - b),
    );
  }

  return (
    <Modal
      title={`选择要立即复盘的 ${partLabel}`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="exam-tool" onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            disabled={selected.length === 0}
            onClick={() => onConfirm(selected)}
            className="exam-action disabled:opacity-50"
          >
            {allSelected
              ? "锁定全部并交卷复盘"
              : `锁定已选 ${selected.length} 个并进入复盘`}
          </button>
        </>
      }
    >
      <div className="space-y-4">
        <p className="text-sm leading-relaxed text-muted">
          将当前未完成的考试切换为<strong>分 {partLabel} 模式</strong>
          ：勾选的部分会立即锁定并进入复盘模式（可看原题、答案、高亮笔记、听力原文，或复制给 AI 助手看解析）；
          未勾选的部分保持<strong>未剧透状态</strong>，改天可继续完成并合并为 1 份完整成绩。
        </p>

        <div className="space-y-2">
          {partSummaries.map((item) => {
            const checked = selected.includes(item.part);
            return (
              <label
                key={item.part}
                className={
                  "flex cursor-pointer items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-sm transition-colors " +
                  (checked
                    ? "border-accent bg-[color-mix(in_srgb,var(--accent)_7%,var(--bg))]"
                    : "border-edge bg-bg hover:border-edge-strong")
                }
              >
                <span className="flex items-center gap-2.5">
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => togglePart(item.part)}
                  />
                  <span className="font-semibold">{item.label}</span>
                  <span className="text-xs text-muted">{item.range}</span>
                </span>
                <span
                  className={
                    "text-xs tabular-nums " +
                    (item.answered > 0 ? "font-semibold text-accent" : "text-muted")
                  }
                >
                  已答 {item.answered}/{item.total} 题
                </span>
              </label>
            );
          })}
        </div>

        {allSelected && (
          <p className="text-xs text-muted">
            已勾选全部 {partSummaries.length} 个 {partLabel}，确认后将直接交卷并生成完整成绩单。
          </p>
        )}
      </div>
    </Modal>
  );
}
