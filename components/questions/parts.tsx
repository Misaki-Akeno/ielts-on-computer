"use client";

import { questionRange } from "@/lib/exam";
import type { Group } from "@/lib/schema";
import { isQuestionLocked, useTestStore } from "@/lib/store";

export const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("");

/** Number badge, wrapping a single question's controls. */
export function QuestionShell({
  n,
  prompt,
  children,
}: {
  n: number;
  prompt?: string;
  children?: React.ReactNode;
}) {
  return (
    <div data-question={n} id={`q-${n}`} className="scroll-mt-28 py-3">
      <div className="flex items-start gap-2.5">
        <span className="mt-0.5 min-w-[1.75rem] shrink-0 text-right font-bold tabular-nums">{n}</span>
        <div className="min-w-0 flex-1">
          {prompt && <p className="leading-relaxed">{prompt}</p>}
          {children}
        </div>
      </div>
    </div>
  );
}

export function Judgment({
  n,
  prompt,
  options,
  first,
}: {
  n: number;
  prompt: string;
  options: string[];
  first: number;
}) {
  const active = useTestStore((s) => (s.session?.activeQuestion ?? first) === n);
  const selected = useTestStore((s) => s.session?.responses[n]);
  const navigate = useTestStore((s) => s.navigate);
  const part = useTestStore((s) => s.session?.activePart);
  function expand(row: HTMLElement) {
    if (part == null || active) return;
    navigate(part, n);
    requestAnimationFrame(() => row.parentElement?.scrollIntoView({ block: "nearest" }));
  }
  return (
    <div className="judgment" data-question={n} data-judgment id={"q-" + n}>
      <div
        role="button"
        tabIndex={0}
        aria-expanded={active}
        aria-controls={"choices-" + n}
        className="statement"
        onClick={(e) => {
          if (window.getSelection()?.isCollapsed) expand(e.currentTarget);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            expand(e.currentTarget);
          }
        }}
      >
        <strong>{n}</strong>
        <span>{prompt}</span>
        {!active && typeof selected === "string" && <strong data-transient>{selected}</strong>}
      </div>
      {/* Keeping the text nodes mounted preserves annotation offsets across questions. */}
      <div hidden={!active} id={"choices-" + n}>
        <ChoiceList n={n} options={options} lettered={false} />
      </div>
    </div>
  );
}

export function Instructions({ group, numbers }: { group: Group; numbers: number[] }) {
  const reading = useTestStore((s) => s.session?.test.type === "reading");
  const body = group.instructions
    ?.replace(/^Questions?\s+\d+(?:\s*[-–]\s*\d+)?\s*/i, "")
    .replace(/In boxes [\d\s–-]+on your answer sheet, write/gi, "Select")
    .replace(/on your answer sheet/gi, "in the boxes below")
    .trim();
  let content: React.ReactNode = body;
  if (group.type === "tf-ng" || group.type === "yn-ng") {
    const fact = group.type === "tf-ng";
    const subject = fact ? "the information" : "the writer's claims";
    content = (
      <>
        Choose <strong>{fact ? "TRUE" : "YES"}</strong> if the statement agrees with {subject}
        {fact && " given in the text"}, choose <strong>{fact ? "FALSE" : "NO"}</strong> if the statement
        contradicts {subject}, or choose <strong>NOT GIVEN</strong> if{" "}
        {fact
          ? "there is no information on this."
          : "it is impossible to say what the writer thinks about this."}
      </>
    );
  } else if (group.type === "gap" && group.limit) {
    const limit = group.limit;
    const source = limit.match(/\s+from the (?:passage|text|recording)\.?$/i)?.[0];
    content = (
      <>
        {body?.replace(/ below\.$/i, ".")} Write{" "}
        <strong>{source ? limit.slice(0, -source.length) : limit}</strong>
        {source?.replace(/\.$/, "") ?? (reading ? " from the text" : "")}{" "}
        {group.body ? "in each gap." : "for each answer."}
      </>
    );
  }
  return (
    <div className="group-instructions">
      <h3>
        {numbers.length === 1 ? "Question " : "Questions "}
        {questionRange(numbers)}
      </h3>
      {content && <p className="whitespace-pre-line">{content}</p>}
    </div>
  );
}

/** A short-answer input. Shared by standalone gaps and `{{n}}` placeholders. */
export function GapInput({ n, inline }: { n: number; inline?: boolean }) {
  const active = useTestStore((s) => s.session?.activeQuestion === n);
  const locked = useTestStore((s) => isQuestionLocked(s, n));
  const value = useTestStore((s) => {
    const v = s.session?.responses[n];
    return typeof v === "string" ? v : "";
  });
  const answer = useTestStore((s) => s.answer);

  return (
    <span
      id={inline ? "q-" + n : undefined}
      data-question={n}
      className={inline ? "inline-flex max-w-full items-baseline" : "flex items-baseline gap-2"}
    >
      <input
        type="text"
        placeholder={inline ? String(n) : undefined}
        autoFocus={!locked && active && inline}
        readOnly={locked}
        data-active={active}
        aria-label={`Answer for question ${n}`}
        value={value}
        onChange={(e) => {
          if (!locked) answer(n, e.target.value);
        }}
        autoComplete="off"
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        className={inline ? "inline-answer" : "short-answer"}
      />
    </span>
  );
}

/** Radio group used by mcq, tf-ng and yn-ng. */
export function ChoiceList({ n, options, lettered }: { n: number; options: string[]; lettered: boolean }) {
  const locked = useTestStore((s) => isQuestionLocked(s, n));
  const selected = useTestStore((s) => {
    const v = s.session?.responses[n];
    return typeof v === "string" ? v : "";
  });
  const answer = useTestStore((s) => s.answer);

  return (
    <div className={lettered ? "mt-1" : "judgment-options"}>
      {options.map((option, i) => {
        const value = lettered ? LETTERS[i] : option;
        const checked = selected === value;
        return (
          <label
            key={value}
            onClick={(e) => {
              if (!window.getSelection()?.isCollapsed) e.preventDefault();
            }}
            className={`flex ${locked ? "cursor-default" : "cursor-pointer"} items-start gap-2.5 rounded px-2.5 py-1.5 ${
              checked ? "bg-[var(--bg-panel)]" : ""
            } `}
          >
            <input
              type="radio"
              name={`q-${n}`}
              value={value}
              checked={checked}
              onChange={() => {
                if (!locked) answer(n, value);
              }}
              className="mt-1"
            />
            {lettered && <span className="font-semibold">{value}</span>}
            <span>{option}</span>
          </label>
        );
      })}
    </div>
  );
}
