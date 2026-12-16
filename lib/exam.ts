import { groupQuestionNumbers, testQuestionNumbers, type Test } from "./schema";

export function instructions(test: Test) {
  const count = testQuestionNumbers(test).length;
  const section =
    test.type === "listening"
      ? "You will hear each recording once. You will have two minutes to check your answers after the last recording."
      : "Read the passages and answer the questions. Check your answers before the time runs out.";
  return (
    test.instructions ||
    [
      section,
      `There are ${count} questions. Each correct answer is worth one mark.`,
      "Answer every question. Follow each word limit carefully. Your answers are submitted automatically when time runs out.",
    ].join("\n\n")
  );
}

export const candidate = "XXXX XXXXXXX - 123456";

export function questionRange(numbers: number[]) {
  return numbers.length === 1 ? String(numbers[0]) : numbers[0] + " – " + numbers.at(-1);
}

export function partInstructions(test: Test, part: Test["parts"][number]) {
  const numbers = part.groups.flatMap(groupQuestionNumbers);
  const action = test.type === "listening" ? "Listen" : "Read the text below";
  return {
    lead: action + " and answer " + (numbers.length === 1 ? "question" : "questions"),
    range: questionRange(numbers),
  };
}

export function clockLabel(seconds: number) {
  const value = seconds <= 60 ? seconds : Math.ceil(seconds / 60);
  const unit = seconds <= 60 ? "second" : "minute";
  return { value, unit: unit + (value === 1 ? "" : "s") };
}

export function listeningTime(durations: number[], index: number, position: number) {
  return Math.max(0, Math.ceil(durations.slice(index).reduce((a, b) => a + b, 0) - position)) + 120;
}

export function timeAlert(seconds: number) {
  return [600, 300].some((mark) => seconds <= mark && seconds > mark - 5);
}
