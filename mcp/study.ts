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
import { dbGetAttempt, dbListAttempts, dbListMistakes, isDatabaseConfigured } from "../lib/db";
import { groupQuestionNumbers, type TestType } from "../lib/schema";
import { loadPaper, papers, RequestError } from "./library";

function requireDb(): void {
  if (!isDatabaseConfigured()) {
    throw new RequestError(
      "Study database (Neon PostgreSQL) is not configured in this environment. Set DATABASE_URL to query personal attempts and mistakes.",
    );
  }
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
