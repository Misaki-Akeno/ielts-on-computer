import { groupQuestionNumbers, type AnswerKey, type Body, type Group, type Test } from "./schema";

export function findQuestion(test: Test, n: number) {
  for (const part of test.parts) {
    for (const group of part.groups) {
      const numbers = groupQuestionNumbers(group);
      if (numbers.includes(n)) return { part, group, numbers: group.type === "mcq-multi" ? numbers : [n] };
    }
  }
}

/** Keep the shared prompt, including the text around any other blanks. */
function focusBody(body: Body, keep: Set<number>): Body {
  const focus = (text: string) =>
    text
      .replace(/\{\{(\d+)\}\}/g, (placeholder, number: string) =>
        keep.has(Number(number)) ? placeholder : "___",
      )
      .replace(/\[(\d+)\]\s*_+/g, (all, number) => (keep.has(Number(number)) ? all : "___"));
  switch (body.kind) {
    case "text":
      return { ...body, lines: body.lines.map(focus) };
    case "list":
      return { ...body, items: body.items.map(focus) };
    case "notes":
      return { ...body, items: body.items.map((item) => ({ ...item, text: focus(item.text) })) };
    case "table":
      return { ...body, headers: body.headers.map(focus), rows: body.rows.map((row) => row.map(focus)) };
  }
}

export function selectPracticeQuestion(test: Test, n: number): Test | undefined {
  const found = findQuestion(test, n);
  if (!found) return undefined;
  const { part, group } = found;
  const keep = new Set([n]);
  // Multiple-selection questions are answered and scored together.
  const selectedGroup: Group =
    group.type === "mcq-multi"
      ? group
      : ({
          ...group,
          questions: group.questions.filter((question) => question.n === n),
          ...(group.body ? { body: focusBody(group.body, keep) } : {}),
        } as typeof group);
  return {
    ...test,
    parts: [{ ...part, groups: [selectedGroup] }],
    audio: tracksForPart(test, part.part),
  };
}

/**
 * Extracts a single Part / Passage view of a full test, preserving all its
 * question groups, passage, transcript, and matching audio track(s).
 */
export function selectPracticePart(test: Test, partNumber: number): Test | undefined {
  return selectPracticeParts(test, [partNumber]);
}

/**
 * Extracts one or more Parts / Passages from a full test in ascending part order,
 * preserving original passages, transcripts, question groups, and matching audio tracks.
 */
export function selectPracticeParts(test: Test, partNumbers: number[]): Test | undefined {
  const wanted = new Set(partNumbers);
  if (wanted.size === 0) return undefined;
  const parts = test.parts
    .filter((p) => wanted.has(p.part))
    .slice()
    .sort((a, b) => a.part - b.part);
  if (parts.length === 0) return undefined;
  const kept = new Set(parts.map((p) => p.part));
  const audio =
    test.audio?.length === 1
      ? test.audio
      : test.audio?.filter((track) => kept.has(track.part));
  return {
    ...test,
    parts,
    audio,
  };
}

/**
 * Builds an untimed subset test containing only the requested question numbers
 * (e.g. all wrong questions from a completed mock exam), preserving original
 * passages, groups, and part recordings.
 */
export function selectSubsetTest(test: Test, targetNumbers: number[]): Test | undefined {
  const targetSet = new Set(targetNumbers);
  if (targetSet.size === 0) return undefined;

  const parts = test.parts
    .map((part) => {
      const groups: Group[] = [];
      for (const group of part.groups) {
        const numbers = groupQuestionNumbers(group);
        if (!numbers.some((n) => targetSet.has(n))) continue;
        if (group.type === "mcq-multi") {
          groups.push(group);
        } else {
          const keptQuestions = group.questions.filter((q) => targetSet.has(q.n));
          if (keptQuestions.length === 0) continue;
          const keep = new Set(keptQuestions.map((q) => q.n));
          groups.push({
            ...group,
            questions: keptQuestions,
            ...(group.body ? { body: focusBody(group.body, keep) } : {}),
          } as Group);
        }
      }
      if (groups.length === 0) return null;
      return { ...part, groups };
    })
    .filter((p): p is Test["parts"][number] => p !== null);

  if (parts.length === 0) return undefined;

  const keptParts = new Set(parts.map((p) => p.part));
  const audio =
    test.audio?.length === 1
      ? test.audio
      : test.audio?.filter((track) => keptParts.has(track.part));

  return {
    ...test,
    parts,
    audio,
  };
}

export function tracksForPart(test: Test, part: number) {
  return test.audio?.length === 1 ? test.audio : test.audio?.filter((track) => track.part === part);
}

export function practiceAnswerKey(key: AnswerKey, practice: Test): AnswerKey {
  const numbers = new Set(practice.parts.flatMap((part) => part.groups.flatMap(groupQuestionNumbers)));
  return {
    ...key,
    answers: Object.fromEntries(Object.entries(key.answers).filter(([n]) => numbers.has(Number(n)))),
  };
}
