import type { ExamAttempt, PartAttemptSummary } from "./analytics";
import type { Course } from "./library";
import type { TestType } from "./schema";

export type AttemptSummary = {
  id: string;
  paperId?: string;
  title: string;
  type: TestType;
  finishedAt: number;
  isPractice: boolean;
  isRedo: boolean;
  raw: number;
  total: number;
  band: number;
  parts: PartAttemptSummary[];
};

export type PartHistorySummary = {
  attemptsCount: number;
  latestCorrect: number;
  latestTotal: number;
  bestCorrect: number;
  bestTotal: number;
  latestFinishedAt: number;
  hasFormal: boolean;
};

export type PaperHistorySummary = {
  paperId: string;
  /** All matching attempts sorted newest-first. */
  attempts: AttemptSummary[];
  /** Formal full-test attempts (non-practice, non-redo) sorted newest-first. */
  formalAttempts: AttemptSummary[];
  /** Practice or mistake-redo attempts sorted newest-first. */
  practiceAttempts: AttemptSummary[];
  /** Most recent attempt of any kind. */
  latestAttempt: AttemptSummary | null;
  /** Most recent formal attempt. */
  latestFormal: AttemptSummary | null;
  /** Highest-band (tie-break by raw, then newest) formal attempt. */
  bestFormal: AttemptSummary | null;
  hasFormal: boolean;
  /** Per-part historical performance across matching attempts. */
  partHistory: Record<number, PartHistorySummary>;
};

export type CourseHistorySummary = {
  courseId: string;
  totalTests: number;
  /** Number of tests with any historical record (formal, practice, or redo). */
  doneTests: number;
  /** Number of tests with at least one formal mock attempt. */
  doneFormalTests: number;
};

export type PaperHistoryIndex = {
  byPaperId: Record<string, PaperHistorySummary>;
  byCourseId: Record<string, CourseHistorySummary>;
  totalTests: number;
  totalDoneTests: number;
  totalUnattemptedTests: number;
};

export type UnattemptedPaperTarget = {
  courseId: string;
  testId: string;
  courseTitle: string;
  testLabel: string;
  paperId: string;
};

export function toAttemptSummary(attempt: ExamAttempt | AttemptSummary): AttemptSummary {
  return {
    id: attempt.id,
    paperId: attempt.paperId,
    title: attempt.title,
    type: attempt.type,
    finishedAt: attempt.finishedAt,
    isPractice: Boolean(attempt.isPractice),
    isRedo: Boolean(attempt.isRedo),
    raw: attempt.raw,
    total: attempt.total,
    band: attempt.band,
    parts: Array.isArray(attempt.parts) ? attempt.parts : [],
  };
}

export function mergePendingAttempt(
  attempts: AttemptSummary[],
  pending: ExamAttempt | null,
  type: TestType,
): AttemptSummary[] {
  const filtered = attempts.filter((a) => a.type === type);
  if (!pending || pending.type !== type) {
    return filtered;
  }
  if (filtered.some((a) => a.id === pending.id)) {
    return filtered;
  }
  return [toAttemptSummary(pending), ...filtered].sort((a, b) => b.finishedAt - a.finishedAt);
}

export function normalizeMatchText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[()[\]·•\-_:.,/\\]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function matchesPaperByFallbackTitle(
  attempt: AttemptSummary,
  courseTitle: string,
  testLabel: string,
  loadedTitle?: string,
): boolean {
  if (attempt.paperId) return false;
  const normAttempt = normalizeMatchText(attempt.title);
  if (!normAttempt) return false;
  if (loadedTitle && normAttempt === normalizeMatchText(loadedTitle)) {
    return true;
  }
  const normPrefix = normalizeMatchText(`${courseTitle} ${testLabel}`);
  if (!normPrefix) return false;
  return normAttempt === normPrefix || normAttempt.startsWith(normPrefix + " ");
}

function summarizePaperAttempts(paperId: string, matched: AttemptSummary[]): PaperHistorySummary {
  const attempts = matched.slice().sort((a, b) => b.finishedAt - a.finishedAt);
  const formalAttempts = attempts.filter((a) => !a.isPractice && !a.isRedo);
  const practiceAttempts = attempts.filter((a) => a.isPractice || a.isRedo);

  let bestFormal: AttemptSummary | null = null;
  for (const a of formalAttempts) {
    if (
      !bestFormal ||
      a.band > bestFormal.band ||
      (a.band === bestFormal.band && a.raw > bestFormal.raw) ||
      (a.band === bestFormal.band && a.raw === bestFormal.raw && a.finishedAt > bestFormal.finishedAt)
    ) {
      bestFormal = a;
    }
  }

  const partHistory: Record<number, PartHistorySummary> = {};
  for (const attempt of attempts) {
    const isFormal = !attempt.isPractice && !attempt.isRedo;
    for (const part of attempt.parts) {
      if (part.total <= 0) continue;
      const prev = partHistory[part.part];
      if (!prev) {
        partHistory[part.part] = {
          attemptsCount: 1,
          latestCorrect: part.correct,
          latestTotal: part.total,
          bestCorrect: part.correct,
          bestTotal: part.total,
          latestFinishedAt: attempt.finishedAt,
          hasFormal: isFormal,
        };
      } else {
        const prevBestRatio = prev.bestTotal > 0 ? prev.bestCorrect / prev.bestTotal : -1;
        const curRatio = part.total > 0 ? part.correct / part.total : -1;
        const betterBest =
          curRatio > prevBestRatio ||
          (curRatio === prevBestRatio && part.correct > prev.bestCorrect);
        partHistory[part.part] = {
          attemptsCount: prev.attemptsCount + 1,
          latestCorrect: prev.latestCorrect,
          latestTotal: prev.latestTotal,
          bestCorrect: betterBest ? part.correct : prev.bestCorrect,
          bestTotal: betterBest ? part.total : prev.bestTotal,
          latestFinishedAt: prev.latestFinishedAt,
          hasFormal: prev.hasFormal || isFormal,
        };
      }
    }
  }

  return {
    paperId,
    attempts,
    formalAttempts,
    practiceAttempts,
    latestAttempt: attempts[0] ?? null,
    latestFormal: formalAttempts[0] ?? null,
    bestFormal,
    hasFormal: formalAttempts.length > 0,
    partHistory,
  };
}

/**
 * Indexes historical attempts against all catalog papers for a given section (listening / reading).
 * Matches by exact `paperId` first, with a title-based fallback for legacy attempts missing `paperId`.
 */
export function buildPaperHistoryIndex(
  attempts: AttemptSummary[],
  courses: Course[],
  type: TestType,
  loadedTitles?: Record<string, string>,
): PaperHistoryIndex {
  const scopedAttempts = attempts.filter((a) => a.type === type);
  const byPaperIdBucket = new Map<string, AttemptSummary[]>();
  const legacyNoPaperId: AttemptSummary[] = [];

  for (const attempt of scopedAttempts) {
    if (attempt.paperId) {
      const list = byPaperIdBucket.get(attempt.paperId) ?? [];
      list.push(attempt);
      byPaperIdBucket.set(attempt.paperId, list);
    } else {
      legacyNoPaperId.push(attempt);
    }
  }

  const byPaperId: Record<string, PaperHistorySummary> = {};
  const byCourseId: Record<string, CourseHistorySummary> = {};
  let totalTests = 0;
  let totalDoneTests = 0;

  for (const course of courses) {
    const tests = course.tests.filter((t) => t.type === type);
    if (tests.length === 0) continue;

    let doneTests = 0;
    let doneFormalTests = 0;

    for (const entry of tests) {
      totalTests += 1;
      const paperId = `${course.id}/${entry.id}`;
      const direct = byPaperIdBucket.get(paperId) ?? [];
      const fallback = legacyNoPaperId.filter((a) =>
        matchesPaperByFallbackTitle(a, course.title, entry.label, loadedTitles?.[paperId]),
      );
      const matched = fallback.length > 0 ? [...direct, ...fallback] : direct;
      if (matched.length > 0) {
        const summary = summarizePaperAttempts(paperId, matched);
        byPaperId[paperId] = summary;
        doneTests += 1;
        totalDoneTests += 1;
        if (summary.hasFormal) doneFormalTests += 1;
      }
    }

    byCourseId[course.id] = {
      courseId: course.id,
      totalTests: tests.length,
      doneTests,
      doneFormalTests,
    };
  }

  return {
    byPaperId,
    byCourseId,
    totalTests,
    totalDoneTests,
    totalUnattemptedTests: Math.max(0, totalTests - totalDoneTests),
  };
}

/**
 * Finds the next test with NO historical attempts, preferring another test in the current course
 * before moving on to other courses in catalog order.
 */
export function findNextUnattemptedPaper(
  courses: Course[],
  type: TestType,
  byPaperId: Record<string, PaperHistorySummary>,
  currentCourseId?: string,
  currentTestId?: string,
): UnattemptedPaperTarget | null {
  const scopedCourses = courses
    .map((course) => ({
      course,
      tests: course.tests.filter((t) => t.type === type),
    }))
    .filter((item) => item.tests.length > 0);

  if (scopedCourses.length === 0) return null;

  const currentCourseIndex = Math.max(
    0,
    scopedCourses.findIndex((item) => item.course.id === currentCourseId),
  );

  for (let cOffset = 0; cOffset < scopedCourses.length; cOffset += 1) {
    const { course, tests } = scopedCourses[(currentCourseIndex + cOffset) % scopedCourses.length];
    const startTestIndex =
      cOffset === 0 && currentTestId
        ? (tests.findIndex((t) => t.id === currentTestId) + 1) % tests.length
        : 0;

    for (let tOffset = 0; tOffset < tests.length; tOffset += 1) {
      const entry = tests[(startTestIndex + tOffset) % tests.length];
      const paperId = `${course.id}/${entry.id}`;
      if (!byPaperId[paperId]) {
        return {
          courseId: course.id,
          testId: entry.id,
          courseTitle: course.title,
          testLabel: entry.label,
          paperId,
        };
      }
    }
  }

  return null;
}

export function formatAttemptTimestamp(timestamp: number): string {
  const d = new Date(timestamp);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const min = String(d.getMinutes()).padStart(2, "0");
  return `${yyyy}/${mm}/${dd} ${hh}:${min}`;
}

/**
 * Determines whether starting the chosen paper/part should trigger a retake confirmation modal.
 * - Full-test mode: warns whenever the paper has any historical attempt.
 * - Single-part mode: warns if the paper has a formal full-test attempt, if that specific part
 *   has prior history, or if a legacy attempt has no part breakdown.
 */
export function shouldWarnRetake(
  history: PaperHistorySummary | undefined,
  mode: "exam" | "part",
  selectedPart: number,
): boolean {
  if (!history || history.attempts.length === 0) return false;
  if (mode === "exam") return true;
  if (history.hasFormal) return true;
  if (history.partHistory[selectedPart]) return true;
  return Object.keys(history.partHistory).length === 0;
}
