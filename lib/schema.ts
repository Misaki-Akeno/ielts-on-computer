import { z } from "zod";

/* ---------------------------------------------------------------------------
 * Test file format v1.
 *
 * Two files per test: `*.questions.json` and `*.answers.json`.
 * See docs/FORMAT.md for the prose spec and worked examples.
 * ------------------------------------------------------------------------- */

export const TEST_TYPES = ["listening", "reading"] as const;
export type TestType = (typeof TEST_TYPES)[number];

export const TEST_MODULES = ["academic", "general"] as const;
export type TestModule = (typeof TEST_MODULES)[number];

/** A block of rendered content that may contain `{{n}}` gap placeholders. */
const BodySchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("text"),
    /** Paragraphs. `{{7}}` anywhere becomes an inline input for question 7. */
    lines: z.array(z.string()).min(1),
  }),
  z.object({
    kind: z.literal("list"),
    ordered: z.boolean().optional(),
    items: z.array(z.string()).min(1),
  }),
  z.object({
    kind: z.literal("notes"),
    heading: z.string().optional(),
    /** `indent: 0` is top level; 1 and 2 nest under the previous entry. */
    items: z.array(z.object({ text: z.string(), indent: z.number().int().min(0).max(3).default(0) })),
  }),
  z.object({
    kind: z.literal("table"),
    headers: z.array(z.string()).min(1),
    rows: z.array(z.array(z.string())).min(1),
  }),
]);
export type Body = z.infer<typeof BodySchema>;

const QuestionRef = z.object({
  n: z.number().int().min(1).max(200),
  /** Optional prompt. Omit when the question is a `{{n}}` gap inside `body`. */
  prompt: z.string().optional(),
});

const OptionList = z.array(z.string().trim().min(1)).min(2).max(26);

const GroupBase = {
  instructions: z.string().optional(),
  /** Extra text shown above the questions (e.g. a scenario or heading). */
  intro: z.string().optional(),
  body: BodySchema.optional(),
  image: z
    .object({
      src: z.string().regex(/^\/(?!\/)[a-zA-Z0-9/_%.-]+$/),
      alt: z.string().min(1),
      width: z.number().int().positive(),
      height: z.number().int().positive(),
    })
    .optional(),
};

export const GroupSchema = z.discriminatedUnion("type", [
  /** Radio list, one letter per question. Options are labelled A, B, C… */
  z.object({
    ...GroupBase,
    type: z.literal("mcq"),
    questions: z.array(QuestionRef.extend({ prompt: z.string(), options: OptionList })).min(1),
  }),

  /** "Choose TWO letters, A–E" — one option bank, `pick` answers, `range` numbers. */
  z.object({
    ...GroupBase,
    type: z.literal("mcq-multi"),
    prompt: z.string(),
    options: OptionList,
    pick: z.number().int().min(2).max(5),
    /** Inclusive question-number range this group answers, e.g. [25, 26]. */
    range: z.tuple([z.number().int().min(1).max(200), z.number().int().min(1).max(200)]),
  }),

  /** Short text answers. Either standalone prompts or `{{n}}` gaps in `body`. */
  z.object({
    ...GroupBase,
    type: z.literal("gap"),
    /** Word limit shown beside each input, e.g. "NO MORE THAN THREE WORDS". */
    limit: z.string().optional(),
    questions: z.array(QuestionRef).min(1),
  }),

  z.object({
    ...GroupBase,
    type: z.literal("tf-ng"),
    questions: z.array(QuestionRef.extend({ prompt: z.string() })).min(1),
  }),

  z.object({
    ...GroupBase,
    type: z.literal("yn-ng"),
    questions: z.array(QuestionRef.extend({ prompt: z.string() })).min(1),
  }),

  /**
   * Shared bank for matching and drag-and-drop. Covers matching headings
   * (i–xi), matching sentence endings (A–G), and listening word banks.
   */
  z.object({
    ...GroupBase,
    type: z.literal("matching"),
    /** Bank entries. `key` is what goes in the answer file. */
    options: z.array(z.object({ key: z.string().min(1), text: z.string() })).min(2),
    optionsTitle: z.string().optional(),
    layout: z.enum(["grid", "drag"]).optional(),
    reusable: z.boolean().optional(),
    /** Worked examples shown but not answerable, e.g. "Paragraph F — vii". */
    examples: z.array(z.object({ prompt: z.string(), key: z.string() })).optional(),
    questions: z.array(QuestionRef.extend({ prompt: z.string() })).min(1),
  }),
]);
export type Group = z.infer<typeof GroupSchema>;
export type GroupType = Group["type"];

const PassageSchema = z.object({
  title: z.string(),
  subtitle: z.string().optional(),
  paragraphs: z
    .array(
      z.object({
        label: z.string().optional(),
        /** Optional bold subheading for General Training notices, reviews, or sections. */
        heading: z.string().optional(),
        text: z.string(),
      }),
    )
    .min(1),
});
export type Passage = z.infer<typeof PassageSchema>;

const TranscriptEntrySchema = z.object({
  /** Optional speaker label for dialogues (e.g. "OFFICER", "LOUISE"). */
  speaker: z.string().trim().min(1).optional(),
  text: z.string().min(1),
});
export type TranscriptEntry = z.infer<typeof TranscriptEntrySchema>;

const PartSchema = z.object({
  part: z.number().int().min(1),
  heading: z.string().optional(),
  instructions: z.string().optional(),
  /** Reading only. */
  passage: PassageSchema.optional(),
  /** Listening only — shown on the review page for intensive listening, never during the exam. */
  transcript: z.array(TranscriptEntrySchema).min(1).optional(),
  groups: z.array(GroupSchema).min(1),
});
export type Part = z.infer<typeof PartSchema>;

export const TestSchema = z.object({
  formatVersion: z.literal(1),
  type: z.enum(TEST_TYPES),
  /** Optional IELTS module ("academic" default, or "general" for General Training). */
  module: z.enum(TEST_MODULES).optional(),
  title: z.string().min(1),
  /** Reading deadline or fallback listening duration before metadata loads. */
  durationSeconds: z.number().int().min(10).max(14400),
  /** Shown before a timed test and in Help. */
  instructions: z.string().optional(),
  /**
   * Listening only. Played back to back in array order with no gap, and with
   * no pause or seek control — exactly like the real test.
   */
  audio: z
    .array(
      z.object({
        part: z.number().int().min(1),
        url: z.string().min(1),
        endSeconds: z.number().positive().optional(),
      }),
    )
    .optional(),
  parts: z.array(PartSchema).min(1),
});
export type Test = z.infer<typeof TestSchema>;

/** A single accepted answer, or a list of alternatives (any one is correct). */
const AnswerText = z.string().trim().min(1);
const AnswerValue = z.union([AnswerText, z.array(AnswerText).min(1)]);

export const AnswerKeySchema = z.object({
  formatVersion: z.literal(1),
  title: z.string().optional(),
  answers: z.record(z.string().regex(/^\d+$/), AnswerValue),
});
export type AnswerKey = z.infer<typeof AnswerKeySchema>;

/* ---------------------------------------------------------------------------
 * Validation helpers
 * ------------------------------------------------------------------------- */

export type ValidationIssue = { level: "error" | "warning"; message: string };

/** Every question number a group is responsible for, in ascending order. */
export function groupQuestionNumbers(group: Group): number[] {
  if (group.type === "mcq-multi") {
    const [from, to] = group.range;
    return Array.from({ length: to - from + 1 }, (_, i) => from + i);
  }
  return group.questions.map((q) => q.n);
}

export function testQuestionNumbers(test: Test): number[] {
  return test.parts.flatMap((p) => p.groups.flatMap(groupQuestionNumbers)).sort((a, b) => a - b);
}

/** Formats a Zod issue path as `parts[0] → groups[1] → questions[2].options`. */
function formatPath(path: PropertyKey[]): string {
  if (path.length === 0) return "(root)";
  return path
    .map((seg) => (typeof seg === "number" ? `[${seg}]` : String(seg)))
    .join(".")
    .replace(/\.\[/g, "[");
}

export function formatZodIssues(error: z.ZodError): ValidationIssue[] {
  return error.issues.map((issue) => ({
    level: "error" as const,
    message: `${formatPath(issue.path)}: ${issue.message}`,
  }));
}

export type ParseResult<T> = { ok: true; value: T } | { ok: false; issues: ValidationIssue[] };

function parseWith<T>(schema: z.ZodType<T>, raw: unknown): ParseResult<T> {
  const result = schema.safeParse(raw);
  if (result.success) return { ok: true, value: result.data };
  return { ok: false, issues: formatZodIssues(result.error) };
}

export function parseTest(raw: unknown): ParseResult<Test> {
  return parseWith(TestSchema, raw);
}

export function parseAnswerKey(raw: unknown): ParseResult<AnswerKey> {
  return parseWith(AnswerKeySchema, raw);
}

export function parseJson(text: string): ParseResult<unknown> {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch (e) {
    return {
      ok: false,
      issues: [{ level: "error", message: `Not valid JSON — ${(e as Error).message}` }],
    };
  }
}

/**
 * Checks a questions file on its own: number sequence, per-type shape rules,
 * and that every `{{n}}` placeholder in a body maps to a declared question.
 */
export function validateTestInternals(test: Test): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const seen = new Map<number, number>();
  if (new Set(test.parts.map((p) => p.part)).size !== test.parts.length) {
    issues.push({ level: "error", message: "Each part needs a unique number." });
  }

  for (const part of test.parts) {
    for (const group of part.groups) {
      const numbers = groupQuestionNumbers(group);

      for (const n of numbers) seen.set(n, (seen.get(n) ?? 0) + 1);

      if (group.type === "mcq-multi") {
        const [from, to] = group.range;
        if (to < from) {
          issues.push({
            level: "error",
            message: `Part ${part.part}: mcq-multi range [${from}, ${to}] is backwards.`,
          });
        } else if (to - from + 1 !== group.pick) {
          issues.push({
            level: "error",
            message:
              `Part ${part.part}: mcq-multi asks for ${group.pick} answers but its range ` +
              `${from}–${to} spans ${to - from + 1} question numbers. These must match.`,
          });
        }
        if (group.pick > group.options.length) {
          issues.push({
            level: "error",
            message: `Part ${part.part}: mcq-multi picks ${group.pick} of only ${group.options.length} options.`,
          });
        }
      }

      if (group.type === "matching") {
        const keys = new Set<string>();
        for (const opt of group.options) {
          if (keys.has(opt.key)) {
            issues.push({
              level: "error",
              message: `Part ${part.part}: matching option key "${opt.key}" is duplicated.`,
            });
          }
          keys.add(opt.key);
        }
      }

      // Placeholders in the body must resolve to questions this group owns.
      if (group.body) {
        const owned = new Set(numbers);
        const seenGaps = new Set<number>();
        for (const n of placeholdersIn(group.body)) {
          if (seenGaps.has(n))
            issues.push({ level: "error", message: `Question ${n} appears twice in the same body.` });
          seenGaps.add(n);
          if (!owned.has(n)) {
            issues.push({
              level: "error",
              message:
                `Part ${part.part}: body contains {{${n}}} but the group does not declare ` +
                `question ${n}. Add it to "questions".`,
            });
          }
        }
      }

      // A gap question needs either its own prompt or a placeholder in the body.
      if (group.type === "gap") {
        const inBody = group.body ? new Set(placeholdersIn(group.body)) : new Set<number>();
        for (const q of group.questions) {
          if (!q.prompt && !inBody.has(q.n)) {
            issues.push({
              level: "error",
              message:
                `Question ${q.n} is a gap with no "prompt" and no {{${q.n}}} placeholder ` +
                `in the group body — it would render nothing.`,
            });
          }
        }
      }
    }
  }

  const numbers = [...seen.keys()].sort((a, b) => a - b);
  for (const [n, count] of seen) {
    if (count > 1) {
      issues.push({
        level: "error",
        message: `Question ${n} is declared ${count} times.`,
      });
    }
  }

  // Gaps in the sequence are usually a transcription slip, not a design choice.
  for (let i = 1; i < numbers.length; i++) {
    const gap = numbers[i] - numbers[i - 1];
    if (gap > 1) {
      issues.push({
        level: "warning",
        message: `Question numbers jump from ${numbers[i - 1]} to ${numbers[i]}.`,
      });
    }
  }
  if (numbers.length > 0 && numbers[0] !== 1) {
    issues.push({
      level: "warning",
      message: `Questions start at ${numbers[0]} rather than 1.`,
    });
  }

  if (test.type === "listening") {
    if (
      test.audio &&
      test.audio.length > 1 &&
      (test.audio.length !== test.parts.length || test.parts.some((p, i) => p.part !== test.audio?.[i].part))
    ) {
      issues.push({
        level: "error",
        message: "Provide one full recording or one recording per part in order.",
      });
    }
    if (!test.audio || test.audio.length === 0) {
      issues.push({
        level: "error",
        message: `Listening tests need at least one entry in "audio".`,
      });
    }
  } else if (test.audio && test.audio.length > 0) {
    issues.push({
      level: "warning",
      message: `Reading tests ignore "audio" — this entry will not be played.`,
    });
  }

  for (const part of test.parts) {
    if (test.type === "reading" && !part.passage) {
      issues.push({
        level: "error",
        message: `Reading part ${part.part} has no "passage".`,
      });
    }
  }

  return issues;
}

/** Cross-checks the answer key against the questions file. */
export function validateAgainstAnswers(test: Test, key: AnswerKey): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const numbers = testQuestionNumbers(test);
  const answered = new Set(Object.keys(key.answers).map(Number));

  for (const n of numbers) {
    if (!answered.has(n)) {
      issues.push({
        level: "error",
        message: `Add the missing answer for question ${n}.`,
      });
    }
  }
  for (const n of answered) {
    if (!numbers.includes(n)) {
      issues.push({
        level: "warning",
        message: `Answer key has question ${n}, which the questions file does not define.`,
      });
    }
  }

  // Letter answers should match an option that actually exists.
  for (const part of test.parts) {
    for (const group of part.groups) {
      if (group.type === "gap") continue;
      for (const n of groupQuestionNumbers(group)) {
        const value = key.answers[n];
        if (!value) continue;
        const options =
          group.type === "matching"
            ? group.options.map((option) => option.key)
            : group.type === "tf-ng"
              ? ["TRUE", "FALSE", "NOT GIVEN"]
              : group.type === "yn-ng"
                ? ["YES", "NO", "NOT GIVEN"]
                : Array.from(
                    {
                      length:
                        group.type === "mcq-multi"
                          ? group.options.length
                          : group.questions.find((q) => q.n === n)!.options.length,
                    },
                    (_, i) => String.fromCharCode(65 + i),
                  );
        const valid = new Set(options.map((o) => o.trim().toUpperCase()));
        const candidates = [value].flat().flatMap((v) => v.split(/\s+\/\s*|\s*\/\s+/));
        if (!candidates.some((candidate) => valid.has(candidate.trim().toUpperCase()))) {
          issues.push({
            level: "error",
            message: `Question ${n} has no selectable correct answer. Check the key and options.`,
          });
        }
      }
    }
  }

  return issues;
}

/** All `{{n}}` placeholders appearing anywhere in a body block. */
export function placeholdersIn(body: Body): number[] {
  const strings: string[] =
    body.kind === "text"
      ? body.lines
      : body.kind === "list"
        ? body.items
        : body.kind === "notes"
          ? body.items.map((i) => i.text)
          : [...body.headers, ...body.rows.flat()];

  const found: number[] = [];
  for (const s of strings) {
    for (const m of s.matchAll(/\{\{(\d+)\}\}/g)) found.push(Number(m[1]));
  }
  return found;
}
