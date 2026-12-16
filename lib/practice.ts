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
function focusBody(body: Body, n: number): Body {
  const focus = (text: string) =>
    text.replace(/\{\{(\d+)\}\}/g, (placeholder, number: string) =>
      Number(number) === n ? placeholder : "___",
    ).replace(/\[(\d+)\]\s*_+/g, (all, number) => Number(number) === n ? all : "___");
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
  // Multiple-selection questions are answered and scored together.
  const selectedGroup: Group = group.type === "mcq-multi" ? group : {
    ...group,
    questions: group.questions.filter((question) => question.n === n),
    ...(group.body ? { body: focusBody(group.body, n) } : {}),
  } as typeof group;
  return {
    ...test,
    parts: [{ ...part, groups: [selectedGroup] }],
    audio: tracksForPart(test, part.part),
  };
}

export function tracksForPart(test: Test, part: number) {
  return test.audio?.length === 1 ? test.audio : test.audio?.filter((track) => track.part === part);
}

export function practiceAnswerKey(key: AnswerKey, practice: Test): AnswerKey {
  const numbers = new Set(practice.parts[0].groups.flatMap(groupQuestionNumbers));
  return {
    ...key,
    answers: Object.fromEntries(Object.entries(key.answers).filter(([n]) => numbers.has(Number(n)))),
  };
}
