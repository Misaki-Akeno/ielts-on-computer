import {
  classifyGroup,
  computeCategoryComparison,
  computePartTimeStats,
  computeScoreTrend,
  computeStudyQualityMetrics,
  QUESTION_CATEGORY_LABELS,
  questionPreview,
  type MistakeStatus,
  type QuestionCategory,
} from "../lib/analytics";
import {
  dbGetActiveSessionRecord,
  dbGetAttempt,
  dbListAttempts,
  dbListMistakes,
  isDatabaseConfigured,
} from "../lib/db";
import {
  practiceAnswerKey,
  selectPracticePart,
  selectPracticeParts,
  selectSubsetTest,
} from "../lib/practice";
import { answeredSet } from "../lib/progress";
import {
  groupQuestionNumbers,
  parseAnswerKey,
  parseTest,
  type AnswerKey,
  type Test,
  type TestType,
} from "../lib/schema";
import { score, type ResponseMap } from "../lib/scoring";
import { loadPaper, papers, RequestError } from "./library";

function requireDb(): void {
  if (!isDatabaseConfigured()) {
    throw new RequestError(
      "Study database (Neon PostgreSQL) is not configured in this environment. Set DATABASE_URL to query personal attempts and mistakes.",
    );
  }
}

type ActiveSessionPayloadShape = {
  attemptId?: string;
  paperId?: string;
  paperTitle?: string;
  paperType?: TestType;
  startedAt?: number;
  updatedAt?: number;
  partTimeMs?: Record<string, number>;
  partSession?: {
    completedParts?: number[];
    stage?: "working" | "hub";
    lastCompletedPart?: number;
  };
  practice?: {
    mode?: "question" | "redo";
  };
  subsetQuestionNumbers?: number[];
  responses?: ResponseMap;
  flagged?: number[];
  highlights?: { part: number; area: string; start: number; end: number }[];
  notes?: { id: string; part: number; area: string; start: number; end: number; text: string }[];
  test?: unknown;
  key?: unknown;
};

/**
 * Pure helper that grades ONLY the completed (or answered) parts of an unfinished
 * active session so learners can get explanations on Day 1 without spoiling remaining parts.
 */
export async function analyzeActiveSessionPayload(
  rawPayload: unknown,
  args: {
    parts?: number[];
    onlyWrong?: boolean;
    includeNotes?: boolean;
  } = {},
  paperLoader: (paperId: string) => Promise<{ test: Test; key: () => Promise<AnswerKey> }> = loadPaper,
) {
  if (!rawPayload || typeof rawPayload !== "object") {
    return {
      hasActiveSession: false as const,
      message: "No active in-progress exam session found.",
    };
  }

  const payload = rawPayload as ActiveSessionPayloadShape;
  let test: Test | null = null;
  let key: AnswerKey | null = null;

  if (payload.test && payload.key) {
    const parsedTest = parseTest(payload.test);
    const parsedKey = parseAnswerKey(payload.key);
    if (parsedTest.ok && parsedKey.ok) {
      test = parsedTest.value;
      key = parsedKey.value;
    }
  }

  if ((!test || !key) && payload.paperId) {
    const loaded = await paperLoader(payload.paperId);
    test = loaded.test;
    key = await loaded.key();
    if (Array.isArray(payload.subsetQuestionNumbers) && payload.subsetQuestionNumbers.length > 0) {
      const subset = selectSubsetTest(test, payload.subsetQuestionNumbers);
      if (subset) {
        test = subset;
        key = practiceAnswerKey(key, subset);
      }
    }
  }

  if (!test || !key) {
    throw new RequestError(
      "Active session was found, but its paper files could not be loaded for grading.",
    );
  }

  const responses: ResponseMap = payload.responses ?? {};
  const allParts = test.parts.map((p) => p.part).sort((a, b) => a - b);
  const validPartSet = new Set(allParts);

  const completedParts = Array.from(
    new Set((payload.partSession?.completedParts ?? []).filter((p) => validPartSet.has(p))),
  ).sort((a, b) => a - b);

  const answeredParts = allParts.filter((partNum) => {
    const partTest = selectPracticePart(test!, partNum);
    return partTest ? answeredSet(partTest, responses).size > 0 : false;
  });

  let reviewedParts: number[];
  if (args.parts && args.parts.length > 0) {
    reviewedParts = Array.from(new Set(args.parts.filter((p) => validPartSet.has(p)))).sort(
      (a, b) => a - b,
    );
    if (reviewedParts.length === 0) {
      throw new RequestError(
        `None of the requested parts (${args.parts.join(", ")}) exist in this paper. Valid parts: ${allParts.join(", ")}.`,
      );
    }
  } else if (payload.partSession) {
    reviewedParts = completedParts;
  } else {
    reviewedParts = answeredParts;
  }

  const doneReference = new Set(payload.partSession ? completedParts : reviewedParts);
  const remainingParts = allParts.filter((p) => !doneReference.has(p));
  const mode = payload.partSession
    ? "single_part"
    : payload.practice?.mode === "redo"
      ? "redo"
      : payload.practice
        ? "practice"
        : "exam";

  const updatedAt = payload.updatedAt ?? payload.startedAt ?? Date.now();

  if (reviewedParts.length === 0) {
    return {
      hasActiveSession: true as const,
      status: "in_progress" as const,
      mode,
      attemptId: payload.attemptId ?? null,
      paperId: payload.paperId ?? null,
      title: test.title,
      type: test.type,
      startedAt: payload.startedAt ?? null,
      updatedAt,
      updatedAtIso: new Date(updatedAt).toISOString(),
      completedParts,
      answeredParts,
      remainingParts,
      reviewedParts: [] as number[],
      raw: 0,
      total: 0,
      wrongCount: 0,
      parts: [] as { part: number; correct: number; total: number; timeSeconds: number }[],
      byCategory: [] as {
        category: QuestionCategory;
        label: string;
        correct: number;
        total: number;
        wrong: number;
        accuracy: number;
      }[],
      questions: [] as (ReturnType<typeof score>["questions"][number] & {
        categoryLabel?: string;
      })[],
      ...(args.includeNotes !== false && {
        flagged: [] as number[],
        notes: [] as NonNullable<ActiveSessionPayloadShape["notes"]>,
        highlightCount: 0,
      }),
      message: payload.partSession
        ? "Active single-part session has no completed parts yet. Complete a part first (or specify `parts` explicitly) to review it."
        : "Active exam session has no answered parts yet.",
    };
  }

  const reviewedTest = selectPracticeParts(test, reviewedParts)!;
  const reviewedKey = practiceAnswerKey(key, reviewedTest);
  const report = score(reviewedTest, reviewedKey, responses);
  const reviewedPartSet = new Set(reviewedParts);
  const reviewedQuestionSet = new Set(report.questions.map((q) => q.n));

  const partTimeMs = payload.partTimeMs ?? {};
  const partsSummary = report.parts.map((p) => ({
    part: p.part,
    correct: p.correct,
    total: p.total,
    timeSeconds: Math.round((Number(partTimeMs[String(p.part)] ?? 0) || 0) / 1000),
  }));

  const categoryMap = new Map<QuestionCategory, { total: number; correct: number }>();
  for (const q of report.questions) {
    const cat: QuestionCategory =
      q.questionType ??
      (q.groupType === "tf-ng" || q.groupType === "yn-ng"
        ? "judgment"
        : q.groupType === "mcq-multi"
          ? "mcq_multi"
          : q.groupType);
    const entry = categoryMap.get(cat) ?? { total: 0, correct: 0 };
    entry.total += 1;
    if (q.correct) entry.correct += 1;
    categoryMap.set(cat, entry);
  }
  const byCategory = [...categoryMap.entries()]
    .map(([category, { total, correct }]) => ({
      category,
      label: QUESTION_CATEGORY_LABELS[category],
      correct,
      total,
      wrong: total - correct,
      accuracy: total > 0 ? Math.round((correct / total) * 100) : 0,
    }))
    .sort((a, b) => a.accuracy - b.accuracy || b.wrong - a.wrong);

  const questions = (args.onlyWrong ? report.questions.filter((q) => !q.correct) : report.questions).map(
    (q) => ({
      ...q,
      categoryLabel: q.questionType ? QUESTION_CATEGORY_LABELS[q.questionType] : undefined,
    }),
  );

  const includeNotes = args.includeNotes !== false;
  const notes = includeNotes
    ? (payload.notes ?? []).filter(
        (n) => reviewedPartSet.has(n.part) && typeof n.text === "string" && n.text.trim().length > 0,
      )
    : undefined;
  const flagged = includeNotes
    ? (payload.flagged ?? []).filter((n) => reviewedQuestionSet.has(n))
    : undefined;
  const highlightCount = includeNotes
    ? (payload.highlights ?? []).filter((h) => reviewedPartSet.has(h.part)).length
    : undefined;

  return {
    hasActiveSession: true as const,
    status: "in_progress" as const,
    mode,
    attemptId: payload.attemptId ?? null,
    paperId: payload.paperId ?? null,
    title: test.title,
    type: test.type,
    startedAt: payload.startedAt ?? null,
    updatedAt,
    updatedAtIso: new Date(updatedAt).toISOString(),
    completedParts,
    answeredParts,
    remainingParts,
    reviewedParts,
    raw: report.raw,
    total: report.total,
    wrongCount: report.total - report.raw,
    parts: partsSummary,
    byCategory,
    questions,
    ...(includeNotes && {
      flagged,
      notes,
      highlightCount,
    }),
  };
}

export async function getActiveSessionTool(args: {
  parts?: number[];
  onlyWrong?: boolean;
  includeNotes?: boolean;
}) {
  requireDb();
  const rec = await dbGetActiveSessionRecord();
  if (!rec?.payload) {
    return {
      hasActiveSession: false as const,
      message: "No active in-progress exam session found.",
    };
  }
  return analyzeActiveSessionPayload(rec.payload, args);
}

export async function listAttemptsTool(args: {
  type?: TestType;
  paperId?: string;
  includePractice?: boolean;
  includeRedo?: boolean;
  limit?: number;
}) {
  requireDb();
  const attempts = await dbListAttempts({
    type: args.type,
    paperId: args.paperId,
    includePractice: args.includePractice ?? false,
    includeRedo: args.includeRedo ?? false,
    limit: args.limit ?? 20,
  });

  return {
    count: attempts.length,
    attempts: attempts.map((a) => ({
      id: a.id,
      paperId: a.paperId ?? null,
      title: a.title,
      type: a.type,
      finishedAt: a.finishedAt,
      finishedAtIso: new Date(a.finishedAt).toISOString(),
      endedBy: a.endedBy,
      isPractice: a.isPractice,
      isRedo: a.isRedo,
      raw: a.raw,
      total: a.total,
      band: a.band,
      totalTimeSeconds: a.totalTimeSeconds,
      parts: a.parts,
      wrongCount: a.questions.filter((q) => !q.correct).length,
      wrongNumbers: a.questions.filter((q) => !q.correct).map((q) => q.n),
    })),
  };
}

export async function getAttemptTool(args: {
  attemptId?: string;
  type?: TestType;
  onlyWrong?: boolean;
  includeNotes?: boolean;
}) {
  requireDb();
  let attempt = args.attemptId ? await dbGetAttempt(args.attemptId) : null;
  if (!args.attemptId) {
    const recent = await dbListAttempts({
      type: args.type,
      includePractice: true,
      includeRedo: true,
      limit: 1,
    });
    attempt = recent[0] ?? null;
  }

  if (!attempt) {
    throw new RequestError(
      args.attemptId
        ? `Attempt not found: ${args.attemptId}`
        : "No exam attempts found in the study database yet.",
    );
  }

  const byCategory = computeCategoryComparison([attempt], attempt.type).map((c) => ({
    category: c.category,
    label: c.label,
    correct: c.correct,
    total: c.total,
    wrong: c.wrong,
    accuracy: c.accuracy,
  }));

  const questions = (args.onlyWrong ? attempt.questions.filter((q) => !q.correct) : attempt.questions).map(
    (q) => ({
      ...q,
      categoryLabel: q.questionType ? QUESTION_CATEGORY_LABELS[q.questionType] : undefined,
    }),
  );

  return {
    id: attempt.id,
    paperId: attempt.paperId ?? null,
    title: attempt.title,
    type: attempt.type,
    startedAt: attempt.startedAt,
    finishedAt: attempt.finishedAt,
    finishedAtIso: new Date(attempt.finishedAt).toISOString(),
    endedBy: attempt.endedBy,
    isPractice: attempt.isPractice,
    isRedo: attempt.isRedo,
    raw: attempt.raw,
    total: attempt.total,
    band: attempt.band,
    totalTimeSeconds: attempt.totalTimeSeconds,
    parts: attempt.parts,
    byCategory,
    questions,
    ...(args.includeNotes !== false &&
      attempt.reviewState && {
        flagged: attempt.reviewState.flagged,
        notes: attempt.reviewState.notes.filter((n) => n.text.trim().length > 0),
        highlightCount: attempt.reviewState.highlights.length,
      }),
  };
}

export async function getMistakesTool(args: {
  type?: TestType;
  status?: MistakeStatus;
  questionType?: QuestionCategory;
  paperId?: string;
  onlyRepeated?: boolean;
  limit?: number;
}) {
  requireDb();
  const mistakes = await dbListMistakes({
    type: args.type,
    status: args.status,
    questionType: args.questionType,
    paperId: args.paperId,
    onlyRepeated: args.onlyRepeated,
    limit: args.limit ?? 50,
  });

  const byStatus = { new: 0, reviewing: 0, mastered: 0 };
  const byCategoryMap = new Map<QuestionCategory, number>();
  for (const m of mistakes) {
    byStatus[m.status] += 1;
    byCategoryMap.set(m.questionType, (byCategoryMap.get(m.questionType) ?? 0) + 1);
  }

  return {
    count: mistakes.length,
    summary: {
      byStatus,
      repeatedCount: mistakes.filter((m) => m.wrongCount >= 2).length,
      byCategory: [...byCategoryMap.entries()]
        .map(([category, count]) => ({
          category,
          label: QUESTION_CATEGORY_LABELS[category],
          count,
        }))
        .sort((a, b) => b.count - a.count),
    },
    mistakes: mistakes.map((m) => ({
      ...m,
      categoryLabel: QUESTION_CATEGORY_LABELS[m.questionType],
      lastWrongAtIso: new Date(m.lastWrongAt).toISOString(),
      lastReviewedAtIso: m.lastReviewedAt ? new Date(m.lastReviewedAt).toISOString() : null,
    })),
  };
}

export async function getStatisticsTool(args: { type?: TestType }) {
  requireDb();
  const sectionFilter = args.type ?? "all";
  const [attempts, mistakes] = await Promise.all([
    dbListAttempts({ type: args.type, includePractice: true, includeRedo: true, limit: 500 }),
    dbListMistakes({ type: args.type, limit: 1000 }),
  ]);

  const formal = attempts.filter((a) => !a.isPractice && !a.isRedo);
  const redoOrPractice = attempts.filter((a) => a.isPractice || a.isRedo);
  const avgBand =
    formal.length > 0
      ? Math.round((formal.reduce((s, a) => s + a.band, 0) / formal.length) * 10) / 10
      : null;
  const bestBand = formal.length > 0 ? Math.max(...formal.map((a) => a.band)) : null;
  const latestBand = formal.length > 0 ? formal[0].band : null;

  const byCategory = computeCategoryComparison(attempts, sectionFilter);
  const qualityMetrics = computeStudyQualityMetrics(attempts, mistakes, sectionFilter);
  const scoreTrend = computeScoreTrend(attempts, sectionFilter);
  const readingPartTimes =
    sectionFilter === "all" || sectionFilter === "reading"
      ? computePartTimeStats(attempts, "reading")
      : [];
  const listeningPartTimes =
    sectionFilter === "all" || sectionFilter === "listening"
      ? computePartTimeStats(attempts, "listening")
      : [];

  const topRepeatedMistakes = mistakes
    .filter((m) => m.wrongCount >= 2)
    .sort((a, b) => b.wrongCount - a.wrongCount || b.lastWrongAt - a.lastWrongAt)
    .slice(0, 10)
    .map((m) => ({
      paperId: m.paperId ?? null,
      testTitle: m.testTitle,
      type: m.type,
      part: m.part,
      questionNumber: m.questionNumber,
      category: m.questionType,
      categoryLabel: QUESTION_CATEGORY_LABELS[m.questionType],
      wrongCount: m.wrongCount,
      status: m.status,
      promptPreview: m.promptPreview,
      note: m.note,
    }));

  return {
    sectionFilter,
    overview: {
      formalExamCount: formal.length,
      practiceAndRedoCount: redoOrPractice.length,
      averageBand: avgBand,
      bestBand,
      latestBand,
      totalMistakes: mistakes.length,
      pendingMistakes: mistakes.filter((m) => m.status !== "mastered").length,
      repeatedMistakes: mistakes.filter((m) => m.wrongCount >= 2).length,
    },
    accuracyNote:
      "byCategory strictly uses the earliest chronological formal mock attempt per (paperId, questionNumber) for formalAccuracy; any retake of the same paper or redo/practice drill is counted in redoAccuracy.",
    qualityMetrics,
    byCategory,
    scoreTrend,
    partTimeStats: {
      reading: readingPartTimes,
      listening: listeningPartTimes,
    },
    topRepeatedMistakes,
  };
}

export async function getPracticeSetTool(args: {
  type?: TestType;
  category?: QuestionCategory;
  count?: number;
  strategy?: "weakest_unseen_first" | "mistakes_first" | "unseen_only";
}) {
  const count = Math.min(Math.max(args.count ?? 10, 1), 30);
  const strategy = args.strategy ?? "weakest_unseen_first";

  // Pull study history when Neon is configured so we can auto-detect weak types and track seen/missed questions.
  const [attempts, mistakes] = isDatabaseConfigured()
    ? await Promise.all([
        dbListAttempts({ type: args.type, includePractice: true, includeRedo: true, limit: 500 }),
        dbListMistakes({ type: args.type, limit: 1000 }),
      ])
    : [[], []];

  let targetCategory = args.category;
  let selectionReason = args.category
    ? `Explicitly requested category: ${QUESTION_CATEGORY_LABELS[args.category]}.`
    : "";

  if (!targetCategory) {
    const comparison = computeCategoryComparison(attempts, args.type ?? "all");
    const weakestFormal = comparison.find((c) => c.formalTotal > 0);
    const weakestAny = comparison[0];
    if (weakestFormal) {
      targetCategory = weakestFormal.category;
      selectionReason = `Auto-selected weakest formal-mock category: ${weakestFormal.label} (${weakestFormal.formalAccuracy}% across ${weakestFormal.formalTotal} questions).`;
    } else if (weakestAny) {
      targetCategory = weakestAny.category;
      selectionReason = `Auto-selected weakest practiced category: ${weakestAny.label} (${weakestAny.accuracy}%).`;
    } else {
      targetCategory = args.type === "listening" ? "mcq" : "judgment";
      selectionReason = `No prior attempts recorded; defaulted to high-frequency category ${QUESTION_CATEGORY_LABELS[targetCategory]}.`;
    }
  }

  const seenSet = new Set<string>();
  const wrongCounts = new Map<string, number>();

  for (const a of attempts) {
    if (!a.paperId) continue;
    for (const q of a.questions) {
      const k = `${a.paperId}::${q.n}`;
      seenSet.add(k);
      if (!q.correct) {
        wrongCounts.set(k, (wrongCounts.get(k) ?? 0) + 1);
      }
    }
  }
  for (const m of mistakes) {
    if (!m.paperId) continue;
    const k = `${m.paperId}::${m.questionNumber}`;
    seenSet.add(k);
    wrongCounts.set(k, Math.max(wrongCounts.get(k) ?? 0, m.wrongCount));
  }

  const allPapers = (await papers()).filter((p) => !args.type || p.type === args.type);
  type Candidate = {
    paperId: string;
    paperTitle: string;
    type: TestType;
    part: number;
    numbers: number[];
    groupType: string;
    questionType: QuestionCategory;
    prompt: string;
    previouslyAttempted: boolean;
    previouslyWrong: boolean;
    wrongCount: number;
  };
  const candidates: Candidate[] = [];

  for (const entry of allPapers) {
    let loaded;
    try {
      loaded = await loadPaper(entry.paperId);
    } catch {
      continue;
    }
    for (const part of loaded.test.parts) {
      for (const group of part.groups) {
        const cat = classifyGroup(group);
        if (cat !== targetCategory) continue;
        const nums = groupQuestionNumbers(group);
        if (group.type === "mcq-multi") {
          const first = nums[0];
          const k = `${entry.paperId}::${first}`;
          const wc = wrongCounts.get(k) ?? 0;
          candidates.push({
            paperId: entry.paperId,
            paperTitle: entry.title,
            type: entry.type,
            part: part.part,
            numbers: nums,
            groupType: group.type,
            questionType: cat,
            prompt: questionPreview(loaded.test, first),
            previouslyAttempted: seenSet.has(k),
            previouslyWrong: wc > 0,
            wrongCount: wc,
          });
        } else {
          for (const n of nums) {
            const k = `${entry.paperId}::${n}`;
            const wc = wrongCounts.get(k) ?? 0;
            candidates.push({
              paperId: entry.paperId,
              paperTitle: entry.title,
              type: entry.type,
              part: part.part,
              numbers: [n],
              groupType: group.type,
              questionType: cat,
              prompt: questionPreview(loaded.test, n),
              previouslyAttempted: seenSet.has(k),
              previouslyWrong: wc > 0,
              wrongCount: wc,
            });
          }
        }
      }
    }
  }

  let filtered = candidates;
  if (strategy === "unseen_only") {
    filtered = candidates.filter((c) => !c.previouslyAttempted);
  }

  filtered.sort((a, b) => {
    if (strategy === "mistakes_first") {
      if (a.wrongCount !== b.wrongCount) return b.wrongCount - a.wrongCount;
      if (a.previouslyAttempted !== b.previouslyAttempted) return a.previouslyAttempted ? 1 : -1;
      return 0;
    }
    // weakest_unseen_first: unseen first, then previously wrong (highest wrongCount), then already correct
    const rank = (c: Candidate) => (!c.previouslyAttempted ? 0 : c.previouslyWrong ? 1 : 2);
    const diff = rank(a) - rank(b);
    if (diff !== 0) return diff;
    return b.wrongCount - a.wrongCount;
  });

  const items = filtered.slice(0, count);

  return {
    targetCategory,
    targetCategoryLabel: QUESTION_CATEGORY_LABELS[targetCategory],
    strategy,
    reason: selectionReason,
    totalCandidatesFound: filtered.length,
    count: items.length,
    items,
  };
}
