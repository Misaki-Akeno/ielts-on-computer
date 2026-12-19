import { groupQuestionNumbers, type Test } from "./schema";
import type { ResponseMap } from "./scoring";

// Export only the fields accepted by review_answers, including explicit blanks.
// Linked choices occupy one entry, keyed by the first number in the group.
export function reviewPayload(paperId: string, test: Test, responses: ResponseMap) {
  const answers = test.parts.flatMap((part) =>
    part.groups.flatMap((group) => {
      const numbers = group.type === "mcq-multi" ? [group.range[0]] : groupQuestionNumbers(group);
      return numbers.map((n) => {
        const value = responses[n];
        return { n, answer: Array.isArray(value) ? value.join(",") : (value ?? "") };
      });
    }),
  );
  return { paperId, answers };
}
