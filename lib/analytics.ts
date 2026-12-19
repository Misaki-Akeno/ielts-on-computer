import type { Group, Test, TestType } from "./schema";
import type { QuestionResult } from "./scoring";

export type QuestionCategory =
  | "judgment"
  | "paragraph_matching"
  | "heading_matching"
  | "map_matching"
  | "matching"
  | "gap"
  | "mcq"
  | "mcq_multi";

export const QUESTION_CATEGORY_LABELS: Record<QuestionCategory, string> = {
  judgment: "判断题",
  paragraph_matching: "段落匹配",
  heading_matching: "标题匹配",
  map_matching: "地图/图示匹配",
  matching: "信息匹配",
  gap: "填空题",
  mcq: "单选题",
  mcq_multi: "多选题",
};

/** Classifies an IELTS question group into a study-friendly Chinese category. */
export function classifyGroup(group: Group): QuestionCategory {
  switch (group.type) {
    case "tf-ng":
    case "yn-ng":
      return "judgment";
    case "gap":
      return "gap";
    case "mcq":
      return "mcq";
    case "mcq-multi":
      return "mcq_multi";
    case "matching": {
      const title = (group.optionsTitle ?? "").toLowerCase();
      const instr = (group.instructions ?? "").toLowerCase();
      if (title.includes("heading") || /\bheadings?\b/.test(instr)) {
        return "heading_matching";
      }
      if (title.includes("paragraph") || /which (?:section|paragraph) contains/.test(instr)) {
        return "paragraph_matching";
      }
      if (title.includes("map") || group.image || /\b(?:map|plan|diagram)\b/.test(instr)) {
        return "map_matching";
      }
      return "matching";
    }
  }
}

export function categoryLabel(category: QuestionCategory | undefined, fallbackGroupType?: Group["type"]): string {
  if (category && category in QUESTION_CATEGORY_LABELS) {
    return QUESTION_CATEGORY_LABELS[category];
  }
  switch (fallbackGroupType) {
    case "tf-ng":
    case "yn-ng":
      return QUESTION_CATEGORY_LABELS.judgment;
    case "matching":
      return QUESTION_CATEGORY_LABELS.matching;
    case "gap":
      return QUESTION_CATEGORY_LABELS.gap;
    case "mcq":
      return QUESTION_CATEGORY_LABELS.mcq;
    case "mcq-multi":
      return QUESTION_CATEGORY_LABELS.mcq_multi;
    default:
      return "其他题型";
  }
}

/** Extracts a short human-readable preview of a question for the mistake notebook. */
export function questionPreview(test: Test, n: number): string {
  for (const part of test.parts) {
    for (const group of part.groups) {
      if (group.type === "mcq-multi") {
        if (n >= group.range[0] && n <= group.range[1]) {
          return trimPreview(group.prompt);
        }
        continue;
      }
      const q = group.questions.find((item) => item.n === n);
      if (!q) continue;
      if (q.prompt?.trim()) return trimPreview(q.prompt);
      if (group.body) {
        const snippet = findGapContext(group.body, n);
        if (snippet) return trimPreview(snippet);
      }
      if (group.intro?.trim()) return trimPreview(group.intro);
      return `Part ${part.part} · Q${n}`;
    }
  }
  return `Q${n}`;
}

function findGapContext(body: NonNullable<Group["body"]>, n: number): string | null {
  const token = `{{${n}}}`;
  const lines =
    body.kind === "text"
      ? body.lines
      : body.kind === "list"
        ? body.items
        : body.kind === "notes"
          ? body.items.map((i) => i.text)
          : [...body.headers, ...body.rows.flat()];
  const match = lines.find((line) => line.includes(token));
  return match ? match.replace(/\{\{(\d+)\}\}/g, "[$1] ____") : null;
}

function trimPreview(text: string, max = 110): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > max ? clean.slice(0, max - 1) + "…" : clean;
}

export type PartAttemptSummary = {
  part: number;
  correct: number;
  total: number;
  timeSeconds: number;
};

export type AttemptReviewState = {
  responses: import("./scoring").ResponseMap;
  highlights: import("./words").Annotation[];
  notes: import("./words").Note[];
  flagged: number[];
  partTimeMs?: Record<number, number>;
};

export type ExamAttempt = {
  id: string;
  paperId?: string;
  title: string;
  type: TestType;
  startedAt: number;
  finishedAt: number;
  endedBy: "manual" | "time";
  isPractice: boolean;
  isRedo: boolean;
  raw: number;
  total: number;
  band: number;
  totalTimeSeconds: number;
  parts: PartAttemptSummary[];
  questions: QuestionResult[];
  /** Lightweight user-only state synced to Neon (omits heavy test & answer key JSON). */
  reviewState?: AttemptReviewState;
  /** Local snapshot so historical attempts can be reopened offline for full split-pane/audio review. */
  snapshot?: {
    test: Test;
    key: import("./schema").AnswerKey;
    responses: import("./scoring").ResponseMap;
    highlights: import("./words").Annotation[];
    notes: import("./words").Note[];
    flagged: number[];
    partTimeMs?: Record<number, number>;
  };
};

export type MistakeStatus = "new" | "reviewing" | "mastered";

export type MistakeItem = {
  id: string;
  paperId?: string;
  testTitle: string;
  type: TestType;
  part: number;
  questionNumber: number;
  groupType: Group["type"];
  questionType: QuestionCategory;
  promptPreview: string;
  expected: string;
  lastGiven: string;
  wrongCount: number;
  reviewCount: number;
  status: MistakeStatus;
  note: string;
  attemptId?: string;
  /** Distinct attempt IDs where this question was answered wrong, preventing duplicate wrongCount increments. */
  recordedAttemptIds?: string[];
  addedAt: number;
  lastWrongAt: number;
  lastReviewedAt?: number;
};

export function mistakeKey(paperId: string | undefined, testTitle: string, questionNumber: number): string {
  return `${paperId || testTitle}::q${questionNumber}`;
}

export type CategoryScope = "formal" | "redo" | "all";

export type CategoryStat = {
  category: QuestionCategory;
  label: string;
  total: number;
  correct: number;
  wrong: number;
  accuracy: number;
};

export type CategoryComparisonStat = CategoryStat & {
  formalTotal: number;
  formalCorrect: number;
  formalWrong: number;
  formalAccuracy: number | null;
  redoTotal: number;
  redoCorrect: number;
  redoWrong: number;
  redoAccuracy: number | null;
};

function questionCategoryOf(q: QuestionResult): QuestionCategory {
  return (
    q.questionType ??
    (q.groupType === "tf-ng" || q.groupType === "yn-ng"
      ? "judgment"
      : q.groupType === "mcq-multi"
        ? "mcq_multi"
        : q.groupType)
  );
}

function questionIdentityKey(attempt: ExamAttempt, questionNumber: number): string {
  return `${attempt.paperId || attempt.title}::q${questionNumber}`;
}

export type StudyQualityMetrics = {
  firstAttemptTotal: number;
  firstAttemptCorrect: number;
  firstAttemptAccuracy: number | null;
  redoTotal: number;
  redoCorrect: number;
  redoAccuracy: number | null;
  totalMistakes: number;
  repeatedMistakes: number;
  repeatErrorRate: number | null;
  masteredMistakes: number;
  mistakeMasteryRate: number | null;
};

/**
 * Classifies every answered question across attempts into:
 * - "formal": strictly the EARLIEST chronological formal mock attempt for each (paper, questionNumber)
 * - "redo": any subsequent formal retake of the same (paper, questionNumber), plus all practice/redo attempts
 */
function partitionQuestionObservations(
  attempts: ExamAttempt[],
  sectionFilter: "all" | TestType = "all",
): { category: QuestionCategory; correct: boolean; isFirstFormal: boolean }[] {
  const sorted = attempts
    .filter((a) => sectionFilter === "all" || a.type === sectionFilter)
    .slice()
    .sort((a, b) => a.finishedAt - b.finishedAt || a.startedAt - b.startedAt);

  const seenFirstFormal = new Set<string>();
  const observations: { category: QuestionCategory; correct: boolean; isFirstFormal: boolean }[] = [];

  for (const attempt of sorted) {
    const isFormalMock = !attempt.isPractice && !attempt.isRedo;
    for (const q of attempt.questions) {
      const category = questionCategoryOf(q);
      const qKey = questionIdentityKey(attempt, q.n);
      let isFirstFormal = false;
      if (isFormalMock && !seenFirstFormal.has(qKey)) {
        seenFirstFormal.add(qKey);
        isFirstFormal = true;
      }
      observations.push({ category, correct: q.correct, isFirstFormal });
    }
  }
  return observations;
}

export function computeCategoryStats(
  attempts: ExamAttempt[],
  sectionFilter: "all" | TestType = "all",
  scope: CategoryScope = "formal",
): CategoryStat[] {
  const map = new Map<QuestionCategory, { total: number; correct: number }>();

  for (const obs of partitionQuestionObservations(attempts, sectionFilter)) {
    if (scope === "formal" && !obs.isFirstFormal) continue;
    if (scope === "redo" && obs.isFirstFormal) continue;
    const entry = map.get(obs.category) ?? { total: 0, correct: 0 };
    entry.total += 1;
    if (obs.correct) entry.correct += 1;
    map.set(obs.category, entry);
  }

  return [...map.entries()]
    .map(([category, { total, correct }]) => ({
      category,
      label: QUESTION_CATEGORY_LABELS[category],
      total,
      correct,
      wrong: total - correct,
      accuracy: total > 0 ? Math.round((correct / total) * 100) : 0,
    }))
    .sort((a, b) => a.accuracy - b.accuracy || b.wrong - a.wrong);
}

/**
 * Separates true first-attempt (earliest formal mock per paper+question) accuracy
 * from retake/redo/practice accuracy so repeated mocks or drills never mask weak types.
 */
export function computeCategoryComparison(
  attempts: ExamAttempt[],
  sectionFilter: "all" | TestType = "all",
): CategoryComparisonStat[] {
  const map = new Map<
    QuestionCategory,
    { formalTotal: number; formalCorrect: number; redoTotal: number; redoCorrect: number }
  >();

  for (const obs of partitionQuestionObservations(attempts, sectionFilter)) {
    const entry = map.get(obs.category) ?? {
      formalTotal: 0,
      formalCorrect: 0,
      redoTotal: 0,
      redoCorrect: 0,
    };
    if (obs.isFirstFormal) {
      entry.formalTotal += 1;
      if (obs.correct) entry.formalCorrect += 1;
    } else {
      entry.redoTotal += 1;
      if (obs.correct) entry.redoCorrect += 1;
    }
    map.set(obs.category, entry);
  }

  return [...map.entries()]
    .map(([category, e]) => {
      const total = e.formalTotal + e.redoTotal;
      const correct = e.formalCorrect + e.redoCorrect;
      const formalAccuracy = e.formalTotal > 0 ? Math.round((e.formalCorrect / e.formalTotal) * 100) : null;
      const redoAccuracy = e.redoTotal > 0 ? Math.round((e.redoCorrect / e.redoTotal) * 100) : null;
      return {
        category,
        label: QUESTION_CATEGORY_LABELS[category],
        formalTotal: e.formalTotal,
        formalCorrect: e.formalCorrect,
        formalWrong: e.formalTotal - e.formalCorrect,
        formalAccuracy,
        redoTotal: e.redoTotal,
        redoCorrect: e.redoCorrect,
        redoWrong: e.redoTotal - e.redoCorrect,
        redoAccuracy,
        total,
        correct,
        wrong: total - correct,
        accuracy: total > 0 ? Math.round((correct / total) * 100) : 0,
      };
    })
    .sort((a, b) => {
      // Rank categories that have true first-attempt formal samples first, weakest first.
      const aHasFormal = a.formalAccuracy !== null;
      const bHasFormal = b.formalAccuracy !== null;
      if (aHasFormal !== bHasFormal) return aHasFormal ? -1 : 1;
      const aAcc = a.formalAccuracy ?? a.accuracy;
      const bAcc = b.formalAccuracy ?? b.accuracy;
      return aAcc - bAcc || b.formalWrong - a.formalWrong || b.wrong - a.wrong;
    });
}

export function computeStudyQualityMetrics(
  attempts: ExamAttempt[],
  mistakes: MistakeItem[],
  sectionFilter: "all" | TestType = "all",
): StudyQualityMetrics {
  let firstAttemptTotal = 0;
  let firstAttemptCorrect = 0;
  let redoTotal = 0;
  let redoCorrect = 0;

  for (const obs of partitionQuestionObservations(attempts, sectionFilter)) {
    if (obs.isFirstFormal) {
      firstAttemptTotal += 1;
      if (obs.correct) firstAttemptCorrect += 1;
    } else {
      redoTotal += 1;
      if (obs.correct) redoCorrect += 1;
    }
  }

  const scopedMistakes = mistakes.filter((m) => sectionFilter === "all" || m.type === sectionFilter);
  const totalMistakes = scopedMistakes.length;
  const repeatedMistakes = scopedMistakes.filter((m) => m.wrongCount >= 2).length;
  const masteredMistakes = scopedMistakes.filter((m) => m.status === "mastered").length;

  return {
    firstAttemptTotal,
    firstAttemptCorrect,
    firstAttemptAccuracy:
      firstAttemptTotal > 0 ? Math.round((firstAttemptCorrect / firstAttemptTotal) * 100) : null,
    redoTotal,
    redoCorrect,
    redoAccuracy: redoTotal > 0 ? Math.round((redoCorrect / redoTotal) * 100) : null,
    totalMistakes,
    repeatedMistakes,
    repeatErrorRate: totalMistakes > 0 ? Math.round((repeatedMistakes / totalMistakes) * 100) : null,
    masteredMistakes,
    mistakeMasteryRate: totalMistakes > 0 ? Math.round((masteredMistakes / totalMistakes) * 100) : null,
  };
}

export type PartTimeStat = {
  part: number;
  avgSeconds: number;
  avgAccuracy: number;
  samples: number;
};

export function computePartTimeStats(
  attempts: ExamAttempt[],
  type: TestType,
): PartTimeStat[] {
  const map = new Map<number, { timeSum: number; correctSum: number; totalSum: number; samples: number }>();
  for (const attempt of attempts) {
    if (attempt.type !== type || attempt.isPractice || attempt.isRedo) continue;
    for (const p of attempt.parts) {
      const entry = map.get(p.part) ?? { timeSum: 0, correctSum: 0, totalSum: 0, samples: 0 };
      entry.timeSum += p.timeSeconds;
      entry.correctSum += p.correct;
      entry.totalSum += p.total;
      entry.samples += 1;
      map.set(p.part, entry);
    }
  }
  return [...map.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([part, e]) => ({
      part,
      avgSeconds: e.samples > 0 ? Math.round(e.timeSum / e.samples) : 0,
      avgAccuracy: e.totalSum > 0 ? Math.round((e.correctSum / e.totalSum) * 100) : 0,
      samples: e.samples,
    }));
}

export type ScorePoint = {
  id: string;
  label: string;
  title: string;
  type: TestType;
  band: number;
  raw: number;
  total: number;
  finishedAt: number;
};

export function computeScoreTrend(
  attempts: ExamAttempt[],
  sectionFilter: "all" | TestType = "all",
): ScorePoint[] {
  return attempts
    .filter((a) => !a.isPractice && !a.isRedo && (sectionFilter === "all" || a.type === sectionFilter))
    .slice()
    .sort((a, b) => a.finishedAt - b.finishedAt)
    .map((a) => {
      const d = new Date(a.finishedAt);
      const label = `${d.getMonth() + 1}/${d.getDate()}`;
      return {
        id: a.id,
        label,
        title: a.title,
        type: a.type,
        band: a.band,
        raw: a.raw,
        total: a.total,
        finishedAt: a.finishedAt,
      };
    });
}

export function formatMinutesSeconds(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  if (m === 0) return `${rem}s`;
  return rem === 0 ? `${m}m` : `${m}m ${rem}s`;
}
