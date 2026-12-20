import { toBand } from "./bandTables";
import { classifyGroup, type QuestionCategory } from "./analytics";
import { groupQuestionNumbers, type AnswerKey, type Group, type Test } from "./schema";

export type ResponseMap = Record<number, string | string[] | undefined>;

export type QuestionResult = {
  n: number;
  part: number;
  groupType: Group["type"];
  questionType?: QuestionCategory;
  /** What the candidate entered, display-ready. */
  given: string;
  /** All accepted answers, display-ready. */
  expected: string;
  correct: boolean;
  /** True when the answer only matched after normalisation (case, spacing…). */
  lenient: boolean;
  /** True when the candidate left it blank. */
  blank: boolean;
};

export type PartResult = { part: number; correct: number; total: number };

export type ScoreReport = {
  raw: number;
  total: number;
  band: number;
  questions: QuestionResult[];
  parts: PartResult[];
};

/* ---------------------------------------------------------------------------
 * Normalisation
 * ------------------------------------------------------------------------- */

/** Loose comparison form: case, whitespace, quotes, dashes, trailing period. */
function normalise(value: string): string {
  return value
    .normalize("NFKC")
    .replace(/[‘’ʼ]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[‐-―]/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[.,;:!?]+$/, "")
    .toLowerCase();
}

/** Strict form: exactly what the key says, only whitespace-normalised. */
function strict(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

/**
 * Answer keys are commonly written `verandas / verandahs`, so a spaced slash
 * separates alternatives. The space is required: `km/h` stays one answer.
 */
function accepted(key: string | string[] | undefined): string[] {
  if (key === undefined) return [];
  return (Array.isArray(key) ? key : [key])
    .flatMap((entry) => entry.split(/\s+\/\s*|\s*\/\s+/))
    .map(strict)
    .filter((s) => s.length > 0);
}

function matches(given: string, candidates: string[]): { hit: boolean; lenient: boolean } {
  const g = strict(given);
  if (g.length === 0) return { hit: false, lenient: false };

  if (candidates.some((c) => c === g)) return { hit: true, lenient: false };

  const gn = normalise(g);
  for (const c of candidates) {
    const cn = normalise(c);
    if (cn === gn) return { hit: true, lenient: true };
  }
  return { hit: false, lenient: false };
}

/** Treat hyphenated words as one. A written-out number explicitly
 * listed in the key is an alternative spelling of a single number. */
export function withinLimit(value: string, limit?: string): boolean {
  const rule = limit?.toUpperCase() ?? "";
  const match = rule.match(/\b(ONE|TWO|THREE|FOUR|FIVE|\d+)\s+WORDS?\b/);
  const numberAllowed = /\b(?:A|ONE|1)\s+NUMBER\b/.test(rule);
  if (!match && !numberAllowed) return true;
  const max = match ? Number(match[1]) || ["", "ONE", "TWO", "THREE", "FOUR", "FIVE"].indexOf(match[1]) : 0;
  const tokens = normalise(value).split(" ").filter(Boolean);
  const numbers = tokens.filter((t) => /^[£$€+-]?\d+(?:[.,:/-]\d+)*(?:st|nd|rd|th|%)?$/.test(t)).length;
  if (!numberAllowed) return tokens.length <= max;
  if (numbers > 1) return false;
  if (numbers && /\bOR\b/.test(rule) && !/AND\s*\/\s*OR/.test(rule)) return tokens.length === 1;
  return tokens.length - numbers <= max;
}

// Assign each selection to at most one answer slot, including overlapping
// alternative keys. An incorrect selection fills an unmatched row for review.
function assignChoices(selected: string[], keys: string[][]) {
  const choices = [...new Set(selected.map(normalise).filter(Boolean))];
  const assigned = new Map<number, string>();
  function place(choice: string, seen: Set<number>): boolean {
    for (let i = 0; i < keys.length; i++) {
      if (seen.has(i) || !keys[i].some((k) => normalise(k) === choice)) continue;
      seen.add(i);
      const previous = assigned.get(i);
      if (!previous || place(previous, seen)) {
        assigned.set(i, choice);
        return true;
      }
    }
    return false;
  }
  const unused = choices.filter((choice) => !place(choice, new Set()));
  return keys.map((_, i) => {
    const choice = assigned.get(i) ?? unused.shift();
    return { correct: assigned.has(i), given: selected.find((v) => normalise(v) === choice) ?? "" };
  });
}

/* ---------------------------------------------------------------------------
 * Marking
 * ------------------------------------------------------------------------- */

function displayGiven(value: string | string[] | undefined): string {
  if (value === undefined) return "";
  return Array.isArray(value) ? value.join(", ") : value;
}

function displayExpected(key: string | string[] | undefined): string {
  if (key === undefined) return "—";
  return Array.isArray(key) ? key.join(" / ") : key;
}

export function score(test: Test, key: AnswerKey, responses: ResponseMap): ScoreReport {
  const questions: QuestionResult[] = [];

  for (const part of test.parts) {
    for (const group of part.groups) {
      const numbers = groupQuestionNumbers(group);
      const questionType = classifyGroup(group);

      if (group.type === "mcq-multi") {
        // The whole group is one selection graded across its question numbers.
        const given = responses[numbers[0]];
        const selected = Array.isArray(given) ? given : given ? [given] : [];
        const rows = assignChoices(
          selected,
          numbers.map((n) => accepted(key.answers[n])),
        );
        numbers.forEach((n, i) => {
          questions.push({
            n,
            part: part.part,
            groupType: group.type,
            questionType,
            ...rows[i],
            expected: displayExpected(key.answers[n]),
            lenient: false,
            blank: !rows[i].given,
          });
        });
        continue;
      }

      for (const n of numbers) {
        const raw = responses[n];
        const given = displayGiven(raw);
        const candidates = accepted(key.answers[String(n)]);
        const { hit, lenient } = matches(given, candidates);
        const limit = group.type === "gap" ? group.limit : undefined;
        const numberWordRe =
          /\b(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand)(?:[- ](?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|and))*\b/gi;
        const numberSpelling =
          /NUMBER/i.test(limit ?? "") &&
          candidates.some((c) => /\b\d+(?:[.,:]\d+)*\b/.test(c)) &&
          numberWordRe.test(normalise(given)) &&
          withinLimit(normalise(given).replace(numberWordRe, "1"), limit);
        const formattedCode =
          /NUMBER/i.test(limit ?? "") &&
          (/^(?:\d[\d\s-]{5,}\d)$/.test(normalise(given)) ||
            /^[a-z]{1,2}\d[a-z\d]?\s+\d[a-z]{2}$/.test(normalise(given)));
        const correct = hit && (withinLimit(given, limit) || numberSpelling || formattedCode);

        questions.push({
          n,
          part: part.part,
          groupType: group.type,
          questionType,
          given,
          expected: displayExpected(key.answers[String(n)]),
          correct,
          lenient: correct && lenient,
          blank: strict(given).length === 0,
        });
      }
    }
  }

  questions.sort((a, b) => a.n - b.n);

  const raw = questions.filter((q) => q.correct).length;
  const total = questions.length;

  const byPart = new Map<number, PartResult>();
  for (const q of questions) {
    const entry = byPart.get(q.part) ?? { part: q.part, correct: 0, total: 0 };
    entry.total += 1;
    if (q.correct) entry.correct += 1;
    byPart.set(q.part, entry);
  }

  return {
    raw,
    total,
    band: toBand(raw, total, test.type, test.module),
    questions,
    parts: [...byPart.values()].sort((a, b) => a.part - b.part),
  };
}
