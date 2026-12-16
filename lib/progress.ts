import { groupQuestionNumbers, type Test } from "./schema";
import type { ResponseMap } from "./scoring";

export type NavEntry = { n: number; part: number };

/** Every question number in the test, with the part it belongs to. */
export function navEntries(test: Test): NavEntry[] {
  return test.parts
    .flatMap((part) =>
      part.groups.flatMap((group) =>
        groupQuestionNumbers(group).map((n) => ({ n, part: part.part })),
      ),
    )
    .sort((a, b) => a.n - b.n);
}

/** Each chosen option fills one numbered slot. */
export function answeredSet(test: Test, responses: ResponseMap): Set<number> {
  const answered = new Set<number>();

  for (const part of test.parts) {
    for (const group of part.groups) {
      const numbers = groupQuestionNumbers(group);

      if (group.type === "mcq-multi") {
        const value = responses[numbers[0]];
        const chosen = Array.isArray(value) ? value.length : 0;
        for (const n of numbers.slice(0, chosen)) answered.add(n);
        continue;
      }

      for (const n of numbers) {
        const value = responses[n];
        const filled = Array.isArray(value)
          ? value.length > 0
          : typeof value === "string" && value.trim().length > 0;
        if (filled) answered.add(n);
      }
    }
  }

  return answered;
}
