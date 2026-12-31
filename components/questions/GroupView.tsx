"use client";

import { useState } from "react";
import Image from "next/image";
import { groupQuestionNumbers, placeholdersIn, type Group } from "@/lib/schema";
import { isQuestionLocked, NO_RESPONSES, NO_SELECTION, useTestStore } from "@/lib/store";
import { BodyBlock } from "./BodyBlock";
import { ChoiceList, GapInput, Instructions, Judgment, LETTERS, QuestionShell } from "./parts";

const TF_NG = ["TRUE", "FALSE", "NOT GIVEN"];
const YN_NG = ["YES", "NO", "NOT GIVEN"];

export function GroupView({ group }: { group: Group }) {
  const numbers = groupQuestionNumbers(group);
  return (
    <section className="question-group">
      <Instructions group={group} numbers={numbers} />
      {group.intro && <p className="mb-4 font-semibold leading-relaxed">{group.intro}</p>}
      <div className={group.image ? "diagram-layout" : undefined}>
        {group.image && (
          <Image
            src={group.image.src}
            alt={group.image.alt}
            width={group.image.width}
            height={group.image.height}
            unoptimized
            className="h-auto max-w-full"
          />
        )}
        <GroupBody group={group} />
      </div>
    </section>
  );
}

function GroupBody({ group }: { group: Group }) {
  switch (group.type) {
    case "mcq":
      return (
        <>
          {group.body && (
            <div className="mb-5">
              <BodyBlock body={group.body} />
            </div>
          )}
          {group.questions.map((q) => (
            <QuestionShell key={q.n} n={q.n} prompt={q.prompt}>
              <ChoiceList n={q.n} options={q.options} lettered />
            </QuestionShell>
          ))}
        </>
      );

    case "tf-ng":
    case "yn-ng":
      return (
        <>
          {group.questions.map((q) => (
            <Judgment
              key={q.n}
              n={q.n}
              prompt={q.prompt}
              first={group.questions[0].n}
              options={group.type === "tf-ng" ? TF_NG : YN_NG}
            />
          ))}
        </>
      );

    case "gap":
      return (
        <>
          {group.body && (
            <div className="mb-5">
              <BodyBlock body={group.body} />
            </div>
          )}
          {group.questions.map((q) =>
            q.prompt && (!group.body || !placeholdersIn(group.body).includes(q.n)) ? (
              <QuestionShell key={q.n} n={q.n}>
                <p className="leading-relaxed">{q.prompt}</p>
                <div className="mt-2">
                  <GapInput n={q.n} />
                </div>
              </QuestionShell>
            ) : null,
          )}
        </>
      );

    case "mcq-multi":
      return <MultiSelect group={group} />;

    case "matching":
      return <Matching key={group.questions[0].n} group={group} />;
  }
}

type MatchingGroup = Extract<Group, { type: "matching" }>;

function Matching({ group }: { group: MatchingGroup }) {
  const firstQ = group.questions[0].n;
  const locked = useTestStore((s) => isQuestionLocked(s, firstQ));
  const responses = useTestStore((s) => s.session?.responses ?? NO_RESPONSES);
  const answer = useTestStore((s) => s.answer);
  const [chosen, choose] = useState("");
  const [over, setOver] = useState<number | null>(null);
  const id = "match-" + firstQ;
  const grid = group.layout
    ? group.layout === "grid"
    : group.optionsTitle === "Paragraphs" || group.optionsTitle === "Map labels";
  const reusable =
    group.reusable ??
    (group.options.length < group.questions.length ||
      /more than once|may use .* again/i.test(group.instructions ?? ""));
  const inline = new Set(
    group.body?.kind === "notes"
      ? group.body.items.flatMap((item) =>
          Array.from(item.text.matchAll(/\[(\d+)\]\s*_+|\{\{(\d+)\}\}/g), (match) =>
            Number(match[1] ?? match[2]),
          ),
        )
      : [],
  );

  function assign(n: number, key: string) {
    if (locked) return;
    if (!group.options.some((option) => option.key === key)) return;
    if (!reusable) {
      const previous = group.questions.find((q) => q.n !== n && responses[q.n] === key);
      if (previous) answer(previous.n, undefined);
    }
    const session = useTestStore.getState().session;
    if (session && session.activeQuestion !== n) useTestStore.getState().navigate(session.activePart, n);
    answer(n, key);
    choose("");
  }

  function slot(n: number) {
    const selected = group.options.find((item) => item.key === responses[n]);
    return (
      <span
        id={"q-" + n}
        data-question={n}
        className="match-slot"
        data-over={over === n}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(n);
        }}
        onDragLeave={() => setOver(null)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(null);
          assign(n, e.dataTransfer.getData("application/x-" + id));
        }}
      >
        <button
          type="button"
          aria-label={"Answer for question " + n + (selected ? ", " + selected.text : "")}
          onClick={() => {
            if (locked) return;
            if (chosen) assign(n, chosen);
            else if (selected) answer(n, undefined);
          }}
        >
          <strong>{n}</strong>
          {selected && (
            <>
              {" "}
              {selected.text} <span aria-hidden>×</span>
            </>
          )}
        </button>
      </span>
    );
  }

  if (grid)
    return (
      <div className="overflow-x-auto">
        <table className="matching-grid">
          <thead>
            <tr>
              <th>{group.optionsTitle}</th>
              {group.options.map((o) => (
                <th key={o.key}>{o.key}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {group.questions.map((q) => (
              <tr key={q.n} id={"q-" + q.n} data-question={q.n}>
                <th scope="row">
                  <strong>{q.n}</strong> {q.prompt}
                </th>
                {group.options.map((o) => (
                  <td key={o.key}>
                    <label>
                      <input
                        type="radio"
                        name={"q-" + q.n}
                        aria-label={q.n + " " + o.key}
                        checked={responses[q.n] === o.key}
                        onChange={() => assign(q.n, o.key)}
                      />
                    </label>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );

  return (
    <>
      <p className="mb-3 italic text-sm">
        Drag an option to a box, or select an option and then a box. Select a filled box to clear it.
      </p>
      {group.examples?.map((ex) => (
        <p key={ex.prompt}>
          Example &nbsp; {ex.prompt} &nbsp; {ex.key}
        </p>
      ))}
      <div className="matching-layout">
        <div>
          {group.body && <BodyBlock body={group.body} slot={slot} />}
          {group.questions
            .filter((q) => !inline.has(q.n))
            .map((q) => (
              <div className="matching-row" key={q.n}>
                <span>{q.prompt}</span> {slot(q.n)}
              </div>
            ))}
        </div>
        <div className="option-bank">
          <h3>{group.optionsTitle ?? "Options"}</h3>
          {group.options.map((o) => (
            <button
              className="bank-choice"
              key={o.key}
              type="button"
              draggable
              aria-pressed={chosen === o.key}
              data-used={!reusable && group.questions.some((q) => responses[q.n] === o.key)}
              onClick={() => choose(chosen === o.key ? "" : o.key)}
              onDragStart={(e) => {
                e.dataTransfer.effectAllowed = "move";
                e.dataTransfer.setData("application/x-" + id, o.key);
              }}
            >
              {o.key !== o.text && <strong>{o.key} </strong>}
              {o.text}
            </button>
          ))}
        </div>
      </div>
    </>
  );
}

/**
 * "Choose TWO letters" — one selection shared across a range of question
 * numbers, stored against the first number in that range.
 */
function MultiSelect({ group }: { group: Extract<Group, { type: "mcq-multi" }> }) {
  const [from, to] = group.range;
  const numbers = Array.from({ length: to - from + 1 }, (_, i) => from + i);

  const locked = useTestStore((s) => isQuestionLocked(s, from));
  const selected = useTestStore((s) => {
    const v = s.session?.responses[from];
    return Array.isArray(v) ? v : NO_SELECTION;
  });
  const answer = useTestStore((s) => s.answer);

  function toggle(letter: string) {
    if (locked) return;
    const next = selected.includes(letter) ? selected.filter((l) => l !== letter) : [...selected, letter];
    // Ignore a click that would exceed the limit rather than silently
    // dropping an earlier choice.
    if (next.length > group.pick) return;
    answer(from, next.length > 0 ? next.sort() : undefined);
  }

  const remaining = group.pick - selected.length;

  return (
    <div className="py-2" data-question={from}>
      {numbers.map((n) => (
        <span key={n} id={"q-" + n} className="block" />
      ))}
      <div className="flex items-start gap-2.5">
        <span className="mt-0.5 shrink-0 font-bold tabular-nums">
          {from}–{to}
        </span>
        <div className="min-w-0 flex-1">
          <p className="leading-relaxed">{group.prompt}</p>
          <p data-transient className="mt-1 text-sm text-[var(--muted)]">
            {remaining > 0
              ? `Choose ${remaining} more.`
              : `${group.pick} of ${group.pick} chosen — deselect one to change your answer.`}
          </p>
          <div className="mt-2 space-y-1">
            {group.options.map((option, i) => {
              const letter = LETTERS[i];
              const checked = selected.includes(letter);
              return (
                <label
                  key={letter}
                  onClick={(e) => {
                    if (!window.getSelection()?.isCollapsed) e.preventDefault();
                  }}
                  className={`flex cursor-pointer items-start gap-2.5 rounded px-2.5 py-1.5 ${
                    checked ? "bg-[var(--bg-panel)]" : ""
                  }`}
                >
                  <input type="checkbox" checked={checked} onChange={() => toggle(letter)} className="mt-1" />
                  <span className="font-semibold">{letter}</span>
                  <span>{option}</span>
                </label>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
