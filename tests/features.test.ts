import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  classifyGroup,
  computeCategoryComparison,
  computeCategoryStats,
  computePartTimeStats,
  computeScoreTrend,
  computeStudyQualityMetrics,
  questionPreview,
  type ExamAttempt,
  type MistakeItem,
} from "../lib/analytics";
import {
  exportLearningData,
  loadAttemptSummaries,
  toCloudActiveSession,
  validateBackupPayload,
} from "../lib/persistence";
import {
  buildPaperHistoryIndex,
  findNextUnattemptedPaper,
  mergePendingAttempt,
  shouldWarnRetake,
  type AttemptSummary,
} from "../lib/paperHistory";
import type { Course } from "../lib/library";
import { buildMistakeItem } from "../components/results/ResultsScreen";
import { practiceAnswerKey, selectPracticeParts, selectSubsetTest } from "../lib/practice";
import { reviewPayload } from "../lib/review";
import { AnswerKeySchema, TestSchema, testQuestionNumbers, type Test } from "../lib/schema";
import { score } from "../lib/scoring";
import { isQuestionLocked, useTestStore } from "../lib/store";

const json = (path: string) => JSON.parse(readFileSync(path, "utf8"));
const demoReading = TestSchema.parse(json("public/samples/demo-reading.questions.json"));
const demoReadingKey = AnswerKeySchema.parse(json("public/samples/demo-reading.answers.json"));
const demoListening = TestSchema.parse(json("public/samples/demo-listening.questions.json"));

test("selectSubsetTest builds a multi-group redo paper with matching keys", () => {
  const subset = selectSubsetTest(demoReading, [1, 5, 8]);
  assert.ok(subset);
  assert.deepEqual(testQuestionNumbers(subset), [1, 5, 8]);

  const subKey = practiceAnswerKey(demoReadingKey, subset);
  assert.deepEqual(
    Object.keys(subKey.answers)
      .map(Number)
      .sort((a, b) => a - b),
    [1, 5, 8],
  );

  // Non-target gap placeholders are masked with ___ while target gap {{8}} remains intact.
  const gapGroup = subset.parts[0].groups.find((g) => g.type === "gap");
  assert.ok(gapGroup?.body);
  const bodyJson = JSON.stringify(gapGroup.body);
  assert.ok(bodyJson.includes("{{8}}"));
  assert.ok(!bodyJson.includes("{{7}}"));
});

test("question classification and weak-type / part-time / score-trend analytics", () => {
  const report = score(demoReading, demoReadingKey, { 1: "iv", 4: "TRUE" });
  assert.ok(report.questions.every((q) => q.questionType !== undefined));

  const headingGroup = demoReading.parts[0].groups.find((g) => g.type === "matching");
  assert.ok(headingGroup);
  assert.equal(classifyGroup(headingGroup), "heading_matching");

  const preview = questionPreview(demoReading, 4);
  assert.ok(preview.length > 0);

  const attempt1: ExamAttempt = {
    id: "a1",
    title: "Test 1",
    type: "reading",
    startedAt: 1000,
    finishedAt: 2000,
    endedBy: "manual",
    isPractice: false,
    isRedo: false,
    raw: report.raw,
    total: report.total,
    band: report.band,
    totalTimeSeconds: 900,
    parts: [{ part: 1, correct: report.raw, total: report.total, timeSeconds: 900 }],
    questions: report.questions,
  };
  const attempt2: ExamAttempt = {
    ...attempt1,
    id: "a2",
    title: "Test 2",
    finishedAt: 5000,
    band: 7.5,
    parts: [{ part: 1, correct: 10, total: report.total, timeSeconds: 700 }],
  };

  const stats = computeCategoryStats([attempt1], "reading");
  assert.ok(stats.length >= 3);
  // Sorted ascending by accuracy so weakest types appear first
  for (let i = 1; i < stats.length; i++) {
    assert.ok(stats[i].accuracy >= stats[i - 1].accuracy);
  }

  const partTimes = computePartTimeStats([attempt1, attempt2], "reading");
  assert.equal(partTimes.length, 1);
  assert.equal(partTimes[0].avgSeconds, 800);

  const trend = computeScoreTrend([attempt2, attempt1], "reading");
  assert.deepEqual(
    trend.map((p) => p.id),
    ["a1", "a2"],
  );

  // Redo/practice attempts must not inflate formal first-attempt accuracy in computeCategoryComparison.
  const perfectRedo: ExamAttempt = {
    ...attempt1,
    id: "a-redo",
    isRedo: true,
    questions: report.questions.map((q) => ({ ...q, correct: true })),
  };
  const comparison = computeCategoryComparison([attempt1, perfectRedo], "reading");
  const judgmentRow = comparison.find((r) => r.category === "judgment");
  const formalStats = computeCategoryStats([attempt1, perfectRedo], "reading", "formal");
  const formalJudgment = formalStats.find((r) => r.category === "judgment");
  assert.ok(judgmentRow && formalJudgment);
  assert.equal(judgmentRow.formalAccuracy, formalJudgment.accuracy);
  assert.equal(judgmentRow.redoAccuracy, 100);
  assert.ok(judgmentRow.formalAccuracy !== null && judgmentRow.formalAccuracy < 100);
});

test("validateBackupPayload validates schemaVersion and required arrays", () => {
  const valid = validateBackupPayload({
    schemaVersion: 1,
    exportedAt: 123456,
    activeSession: null,
    history: [],
    mistakes: [],
  });
  assert.equal(valid.schemaVersion, 1);
  assert.deepEqual(valid.history, []);

  assert.throws(() => validateBackupPayload({ schemaVersion: 2, history: [], mistakes: [] }));
  assert.throws(() => validateBackupPayload({ schemaVersion: 1, history: "bad", mistakes: [] }));
});

test("resumeSavedSession restores remainingMs after tab pause and tracks partTimeMs", () => {
  const api = useTestStore.getState();
  const now = Date.now;
  try {
    Date.now = () => 1_000_000;
    api.start(demoReading, demoReadingKey);
    api.recordPartTime(1, 12_500);
    api.syncRemainingTime(false);

    // Simulate closing the tab for 3 hours (past original endsAt)
    Date.now = () => 1_000_000 + 3 * 3600 * 1000;
    const resumed = api.resumeSavedSession();
    assert.equal(resumed, true);
    const s = useTestStore.getState().session!;
    assert.equal(s.partTimeMs?.[1], 12_500);
    assert.ok(s.endsAt !== null && s.endsAt > Date.now());

    // Open historical attempt review preserves annotations and responses
    api.answer(1, "iv");
    api.addHighlightRange("passage", 0, 5);
    api.submit("manual");
    const finished = useTestStore.getState().session!;
    const report = useTestStore.getState().report!;
    api.reset();
    assert.equal(useTestStore.getState().phase, "idle");

    const ok = api.openAttemptReview({
      id: "hist-1",
      title: demoListening.title,
      type: demoReading.type,
      startedAt: 1_000_000,
      finishedAt: 1_020_000,
      endedBy: "manual",
      isPractice: false,
      isRedo: false,
      raw: report.raw,
      total: report.total,
      band: report.band,
      totalTimeSeconds: 20,
      parts: [{ part: 1, correct: report.raw, total: report.total, timeSeconds: 20 }],
      questions: report.questions,
      snapshot: {
        test: finished.test,
        key: finished.key,
        responses: finished.responses,
        highlights: finished.highlights,
        notes: finished.notes,
        flagged: finished.flagged,
      },
    });
    assert.equal(ok, true);
    assert.equal(useTestStore.getState().phase, "finished");
    assert.equal(useTestStore.getState().session?.highlights.length, 1);
  } finally {
    api.reset();
    Date.now = now;
  }
});

test("same-paper formal retake counts only earliest formal attempt as first-attempt accuracy", () => {
  const wrongReport = score(demoReading, demoReadingKey, {});
  const perfectQuestions = wrongReport.questions.map((q) => ({ ...q, correct: true, blank: false }));

  const firstFormal: ExamAttempt = {
    id: "formal-1",
    paperId: "cambridge-20/test-1-reading",
    title: "Cambridge 20 · Test 1",
    type: "reading",
    startedAt: 1000,
    finishedAt: 2000,
    endedBy: "manual",
    isPractice: false,
    isRedo: false,
    raw: wrongReport.raw,
    total: wrongReport.total,
    band: wrongReport.band,
    totalTimeSeconds: 600,
    parts: [],
    questions: wrongReport.questions,
  };
  const secondFormalRetake: ExamAttempt = {
    ...firstFormal,
    id: "formal-2",
    startedAt: 5000,
    finishedAt: 6000,
    raw: perfectQuestions.length,
    band: 9,
    questions: perfectQuestions,
  };

  // Pass out of chronological order to ensure sorting works properly.
  const comparison = computeCategoryComparison([secondFormalRetake, firstFormal], "reading");
  for (const row of comparison) {
    assert.equal(row.formalAccuracy, 0, `${row.category} first attempt should remain 0%`);
    assert.equal(row.redoAccuracy, 100, `${row.category} retake should count in redoAccuracy`);
  }

  const mistakes: MistakeItem[] = [
    {
      id: "cambridge-20/test-1-reading::q1",
      paperId: "cambridge-20/test-1-reading",
      testTitle: "Test 1",
      type: "reading",
      part: 1,
      questionNumber: 1,
      groupType: "matching",
      questionType: "heading_matching",
      promptPreview: "Q1",
      expected: "iv",
      lastGiven: "i",
      wrongCount: 2,
      reviewCount: 1,
      status: "mastered",
      note: "",
      addedAt: 1000,
      lastWrongAt: 2000,
    },
    {
      id: "cambridge-20/test-1-reading::q2",
      paperId: "cambridge-20/test-1-reading",
      testTitle: "Test 1",
      type: "reading",
      part: 1,
      questionNumber: 2,
      groupType: "tf-ng",
      questionType: "judgment",
      promptPreview: "Q2",
      expected: "TRUE",
      lastGiven: "FALSE",
      wrongCount: 1,
      reviewCount: 0,
      status: "new",
      note: "",
      addedAt: 1000,
      lastWrongAt: 2000,
    },
  ];
  const quality = computeStudyQualityMetrics([secondFormalRetake, firstFormal], mistakes, "reading");
  assert.equal(quality.firstAttemptAccuracy, 0);
  assert.equal(quality.redoAccuracy, 100);
  assert.equal(quality.repeatErrorRate, 50);
  assert.equal(quality.mistakeMasteryRate, 50);
});

test("buildMistakeItem deduplicates wrongCount per attemptId while incrementing on new attempts", () => {
  const api = useTestStore.getState();
  try {
    api.start(demoReading, demoReadingKey, undefined, [], 0.8, "cambridge-20/test-1-reading");
    const sessionA = useTestStore.getState().session!;
    const q = score(demoReading, demoReadingKey, {}).questions[0];

    const first = buildMistakeItem(sessionA, q, null);
    assert.equal(first.wrongCount, 1);
    assert.deepEqual(first.recordedAttemptIds, [sessionA.attemptId]);

    // Clicking "add all wrong" a second time for the SAME attempt must NOT inflate wrongCount.
    const dupSameAttempt = buildMistakeItem(sessionA, q, first);
    assert.equal(dupSameAttempt.wrongCount, 1);
    assert.deepEqual(dupSameAttempt.recordedAttemptIds, [sessionA.attemptId]);

    // Getting it wrong again in a NEW attempt MUST increment wrongCount to 2.
    const sessionB = { ...sessionA, attemptId: "attempt-second-run" };
    const secondAttempt = buildMistakeItem(sessionB, q, dupSameAttempt);
    assert.equal(secondAttempt.wrongCount, 2);
    assert.deepEqual(secondAttempt.recordedAttemptIds, [sessionA.attemptId, "attempt-second-run"]);
  } finally {
    api.reset();
  }
});

test("toCloudActiveSession strips heavy test/key for R2 papers and retains them for custom papers", () => {
  const api = useTestStore.getState();
  try {
    api.start(demoReading, demoReadingKey, undefined, [], 0.8, "cambridge-20/test-1-reading");
    const r2Session = useTestStore.getState().session!;
    const cloudR2 = toCloudActiveSession(r2Session);
    assert.equal(cloudR2.paperId, "cambridge-20/test-1-reading");
    assert.equal(cloudR2.test, undefined);
    assert.equal(cloudR2.key, undefined);
    assert.ok(cloudR2.attemptId);
    assert.ok(cloudR2.version >= 1);

    api.start(demoReading, demoReadingKey);
    const customSession = useTestStore.getState().session!;
    const cloudCustom = toCloudActiveSession(customSession);
    assert.ok(cloudCustom.test);
    assert.ok(cloudCustom.key);
  } finally {
    api.reset();
  }
});

test("exportLearningData rejects on network failure and submit() retries idempotently without losing attempt", async () => {
  const origWindow = (globalThis as { window?: unknown }).window;
  const origFetch = globalThis.fetch;

  const storage = new Map<string, string>();
  const mockStorage = {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => void storage.set(k, v),
    removeItem: (k: string) => void storage.delete(k),
  };

  const calls: { url: string; method: string; body?: string }[] = [];
  let failSubmit = true;

  (globalThis as { window?: unknown }).window = {
    location: { protocol: "https:" },
    localStorage: mockStorage,
    sessionStorage: mockStorage,
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
  };

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? init.body : undefined;
    calls.push({ url, method, body });

    if (url === "/api/study/backup") {
      return new Response(JSON.stringify({ error: "Network offline" }), { status: 502 });
    }
    if (url === "/api/study/session" && method === "PUT") {
      return new Response(JSON.stringify({ configured: true, saved: true }), { status: 200 });
    }
    if (url === "/api/study/submit" && method === "POST") {
      if (failSubmit) {
        return new Response(JSON.stringify({ error: "DB timeout" }), { status: 502 });
      }
      return new Response(JSON.stringify({ configured: true, submitted: true }), { status: 200 });
    }
    return new Response(JSON.stringify({ configured: true }), { status: 200 });
  }) as typeof fetch;

  const api = useTestStore.getState();
  try {
    // 1. Export must reject loudly rather than returning an empty backup on failure.
    await assert.rejects(() => exportLearningData(), /Network offline/);

    // 2. Submit failure keeps pendingSubmission and submitError; does NOT call DELETE /api/study/session!
    api.start(demoReading, demoReadingKey, undefined, [], 0.8, "cambridge-20/test-1-reading");
    const fixedAttemptId = useTestStore.getState().session!.attemptId!;
    assert.ok(fixedAttemptId);

    api.submit("manual");
    // Wait a microtask for async submit fetch to resolve.
    await new Promise((r) => setTimeout(r, 20));

    assert.ok(useTestStore.getState().submitError, "submitError must be set on 502");
    assert.equal(useTestStore.getState().pendingSubmission?.id, fixedAttemptId);
    assert.equal(
      calls.filter((c) => c.url.startsWith("/api/study/session") && c.method === "DELETE").length,
      0,
      "submit must NOT issue a separate DELETE /api/study/session",
    );

    // 3. Retry submits the exact same attemptId to /api/study/submit and clears pendingSubmission on 200.
    failSubmit = false;
    const ok = await useTestStore.getState().retrySubmit();
    assert.equal(ok, true);
    assert.equal(useTestStore.getState().submitError, null);
    assert.equal(useTestStore.getState().pendingSubmission, null);

    const submitCalls = calls.filter((c) => c.url === "/api/study/submit");
    assert.equal(submitCalls.length, 2);
    const id1 = JSON.parse(submitCalls[0].body!).attempt.id;
    const id2 = JSON.parse(submitCalls[1].body!).attempt.id;
    assert.equal(id1, fixedAttemptId);
    assert.equal(id2, fixedAttemptId);
  } finally {
    api.reset();
    globalThis.fetch = origFetch;
    if (origWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = origWindow;
  }
});

test("paperHistory indexes formal/practice attempts, matches legacy titles, finds unattempted papers, and guards retakes", () => {
  const courses: Course[] = [
    {
      id: "cambridge-20",
      title: "Cambridge IELTS 20 Academic",
      tests: [
        { id: "test-1-reading", label: "Test 1", type: "reading" },
        { id: "test-2-reading", label: "Test 2", type: "reading" },
        { id: "test-10-reading", label: "Test 10", type: "reading" },
        { id: "test-1-listening", label: "Test 1", type: "listening" },
      ],
    },
    {
      id: "cambridge-19",
      title: "Cambridge IELTS 19 Academic",
      tests: [
        { id: "test-1-reading", label: "Test 1", type: "reading" },
        { id: "test-2-reading", label: "Test 2", type: "reading" },
      ],
    },
  ];

  const attempts: AttemptSummary[] = [
    {
      id: "att-1",
      paperId: "cambridge-20/test-1-reading",
      title: "Cambridge IELTS 20 Academic · Test 1 · Reading",
      type: "reading",
      finishedAt: 1000,
      isPractice: false,
      isRedo: false,
      raw: 30,
      total: 40,
      band: 7.0,
      parts: [
        { part: 1, correct: 11, total: 13, timeSeconds: 900 },
        { part: 2, correct: 10, total: 13, timeSeconds: 1000 },
        { part: 3, correct: 9, total: 14, timeSeconds: 1100 },
      ],
    },
    {
      id: "att-2",
      paperId: "cambridge-20/test-1-reading",
      title: "Cambridge IELTS 20 Academic · Test 1 · Reading",
      type: "reading",
      finishedAt: 2000,
      isPractice: false,
      isRedo: false,
      raw: 34,
      total: 40,
      band: 7.5,
      parts: [
        { part: 1, correct: 12, total: 13, timeSeconds: 850 },
        { part: 2, correct: 11, total: 13, timeSeconds: 950 },
        { part: 3, correct: 11, total: 14, timeSeconds: 1050 },
      ],
    },
    {
      id: "att-3",
      paperId: "cambridge-20/test-2-reading",
      title: "Cambridge IELTS 20 Academic · Test 2 · Reading",
      type: "reading",
      finishedAt: 3000,
      isPractice: true,
      isRedo: false,
      raw: 10,
      total: 13,
      band: 6.5,
      parts: [{ part: 1, correct: 10, total: 13, timeSeconds: 600 }],
    },
    // Legacy attempt without paperId — should match cambridge-19/test-1-reading, NOT test-10-reading.
    {
      id: "att-legacy",
      title: "Cambridge IELTS 19 Academic · Test 1 · Reading",
      type: "reading",
      finishedAt: 2500,
      isPractice: false,
      isRedo: false,
      raw: 35,
      total: 40,
      band: 8.0,
      parts: [],
    },
    // Different section — must be ignored for reading index.
    {
      id: "att-listening",
      paperId: "cambridge-20/test-1-listening",
      title: "Cambridge IELTS 20 Academic · Test 1 · Listening",
      type: "listening",
      finishedAt: 4000,
      isPractice: false,
      isRedo: false,
      raw: 32,
      total: 40,
      band: 7.5,
      parts: [],
    },
  ];

  const index = buildPaperHistoryIndex(attempts, courses, "reading");
  assert.equal(index.totalTests, 5);
  assert.equal(index.totalDoneTests, 3);
  assert.equal(index.totalUnattemptedTests, 2);

  // Test 1 in C20 has 2 formal attempts, latest & best is 7.5, and per-part stats are populated.
  const c20t1 = index.byPaperId["cambridge-20/test-1-reading"];
  assert.ok(c20t1);
  assert.equal(c20t1.formalAttempts.length, 2);
  assert.equal(c20t1.latestFormal?.band, 7.5);
  assert.equal(c20t1.bestFormal?.band, 7.5);
  assert.equal(c20t1.partHistory[1]?.attemptsCount, 2);
  assert.equal(c20t1.partHistory[1]?.latestCorrect, 12);

  // Test 2 in C20 has only a practice attempt on Part 1.
  const c20t2 = index.byPaperId["cambridge-20/test-2-reading"];
  assert.ok(c20t2);
  assert.equal(c20t2.hasFormal, false);
  assert.equal(c20t2.practiceAttempts.length, 1);

  // Test 10 in C20 must NOT falsely match Test 1.
  assert.equal(index.byPaperId["cambridge-20/test-10-reading"], undefined);

  // Legacy attempt without paperId matched C19 Test 1 by normalized title prefix.
  const c19t1 = index.byPaperId["cambridge-19/test-1-reading"];
  assert.ok(c19t1);
  assert.equal(c19t1.bestFormal?.band, 8.0);

  // Course stats
  assert.deepEqual(index.byCourseId["cambridge-20"], {
    courseId: "cambridge-20",
    totalTests: 3,
    doneTests: 2,
    doneFormalTests: 1,
  });

  // Retake guard rules
  assert.equal(shouldWarnRetake(undefined, "exam", 1), false);
  assert.equal(shouldWarnRetake(c20t1, "exam", 1), true);
  assert.equal(shouldWarnRetake(c20t1, "part", 3), true);
  // Only Part 1 was practiced on Test 2: warn on Part 1 or full exam, allow untouched Part 2.
  assert.equal(shouldWarnRetake(c20t2, "exam", 1), true);
  assert.equal(shouldWarnRetake(c20t2, "part", 1), true);
  assert.equal(shouldWarnRetake(c20t2, "part", 2), false);
  // Legacy attempt with empty parts warns conservatively on any part.
  assert.equal(shouldWarnRetake(c19t1, "part", 2), true);

  // Next unattempted prefers remaining test in current course first, then other courses.
  const nextInC20 = findNextUnattemptedPaper(
    courses,
    "reading",
    index.byPaperId,
    "cambridge-20",
    "test-1-reading",
  );
  assert.equal(nextInC20?.paperId, "cambridge-20/test-10-reading");

  // When all remaining tests in C20 are marked done, jumps to C19 Test 2.
  const nextAcrossCourses = findNextUnattemptedPaper(
    courses,
    "reading",
    {
      ...index.byPaperId,
      "cambridge-20/test-10-reading": c20t1,
    },
    "cambridge-20",
    "test-1-reading",
  );
  assert.equal(nextAcrossCourses?.paperId, "cambridge-19/test-2-reading");

  // When all tests are done, returns null.
  const noneLeft = findNextUnattemptedPaper(
    courses,
    "reading",
    {
      ...index.byPaperId,
      "cambridge-20/test-10-reading": c20t1,
      "cambridge-19/test-2-reading": c19t1,
    },
    "cambridge-20",
    "test-1-reading",
  );
  assert.equal(noneLeft, null);

  // Pending unsynced submission is merged and deduplicated cleanly.
  const pending: ExamAttempt = {
    id: "pending-1",
    paperId: "cambridge-19/test-2-reading",
    title: "Cambridge IELTS 19 Academic · Test 2 · Reading",
    type: "reading",
    startedAt: 4900,
    finishedAt: 5000,
    endedBy: "manual",
    isPractice: false,
    isRedo: false,
    raw: 33,
    total: 40,
    band: 7.5,
    totalTimeSeconds: 100,
    parts: [],
    questions: [],
  };
  const merged = mergePendingAttempt(attempts, pending, "reading");
  assert.equal(merged[0]?.id, "pending-1");
  assert.equal(merged.filter((a) => a.id === "pending-1").length, 1);
  // Deduplicates when already present.
  const mergedAgain = mergePendingAttempt(merged, pending, "reading");
  assert.equal(mergedAgain.filter((a) => a.id === "pending-1").length, 1);
});

test("loadAttemptSummaries queries /api/study/attempts with section filter", async () => {
  const origWindow = (globalThis as { window?: unknown }).window;
  const origFetch = globalThis.fetch;
  const urls: string[] = [];

  (globalThis as { window?: unknown }).window = {
    location: { protocol: "https:" },
  };
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    urls.push(url);
    return new Response(
      JSON.stringify({
        configured: true,
        attempts: [
          {
            id: "a1",
            paperId: "cambridge-20/test-1-reading",
            title: "Test 1",
            type: "reading",
            finishedAt: 1000,
            isPractice: false,
            isRedo: false,
            raw: 30,
            total: 40,
            band: 7.0,
            parts: [],
          },
        ],
      }),
      { status: 200 },
    );
  }) as typeof fetch;

  try {
    const res = await loadAttemptSummaries("reading");
    assert.equal(res.configured, true);
    assert.equal(res.attempts.length, 1);
    assert.deepEqual(urls, ["/api/study/attempts?type=reading"]);
  } finally {
    globalThis.fetch = origFetch;
    if (origWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = origWindow;
  }
});

test("unfinished full exam can lock parts 1 & 3 for immediate review, isolate audio/copy payload, and combine with 2 & 4 later", () => {
  const fourPartTest: Test = {
    formatVersion: 1,
    type: "listening",
    title: "4-Part Split Study Listening",
    durationSeconds: 1800,
    audio: [1, 2, 3, 4].map((p) => ({ part: p, url: `/audio/p${p}.mp3` })),
    parts: [1, 2, 3, 4].map((p) => ({
      part: p,
      heading: `Part ${p}`,
      groups: [
        {
          type: "gap" as const,
          questions: [
            { n: (p - 1) * 2 + 1, prompt: `Q${(p - 1) * 2 + 1}` },
            { n: (p - 1) * 2 + 2, prompt: `Q${(p - 1) * 2 + 2}` },
          ],
        },
      ],
    })),
  };
  const fourPartKey = AnswerKeySchema.parse({
    formatVersion: 1,
    answers: {
      "1": "a1",
      "2": "a2",
      "3": "a3",
      "4": "a4",
      "5": "a5",
      "6": "a6",
      "7": "a7",
      "8": "a8",
    },
  });

  const api = useTestStore.getState();
  try {
    // Start a regular full exam, answer Parts 1 & 3, then convert to partial review mode.
    api.start(fourPartTest, fourPartKey, undefined, [100, 100, 100, 100], 0.8, "cambridge-20/test-1-listening");
    const originalAttemptId = useTestStore.getState().session!.attemptId;
    api.answer(1, "a1");
    api.answer(2, "wrong");
    api.answer(5, "a5");
    api.answer(6, "a6");
    api.addHighlightRange("questions", 0, 4);

    const outcome = useTestStore.getState().convertToPartSession([3, 1], "/setup/listening");
    assert.equal(outcome, "checkpoint");

    let st = useTestStore.getState();
    assert.equal(st.phase, "running");
    assert.equal(st.session?.attemptId, originalAttemptId);
    assert.equal(st.session?.endsAt, null);
    assert.equal(st.session?.audioPart, -1);
    assert.deepEqual(st.session?.partSession?.completedParts, [1, 3]);
    assert.equal(st.session?.partSession?.stage, "hub");
    assert.equal(st.session?.highlights.length, 1);

    // Locked status: Parts 1 & 3 are read-only; Parts 2 & 4 remain unlocked.
    assert.equal(isQuestionLocked(st, 1), true);
    assert.equal(isQuestionLocked(st, 5), true);
    assert.equal(isQuestionLocked(st, 3), false);
    assert.equal(isQuestionLocked(st, 7), false);

    // Partial review subset test isolates ONLY Parts 1 & 3 and their audio tracks & AI copy payload.
    const completedSubset = selectPracticeParts(st.session!.test, st.session!.partSession!.completedParts)!;
    assert.deepEqual(
      completedSubset.parts.map((p) => p.part),
      [1, 3],
    );
    assert.deepEqual(
      completedSubset.audio?.map((t) => t.part),
      [1, 3],
    );
    assert.deepEqual(testQuestionNumbers(completedSubset), [1, 2, 5, 6]);
    const copied = reviewPayload(st.session!.paperId!, completedSubset, st.session!.responses);
    assert.deepEqual(
      copied.answers.map((a) => a.n),
      [1, 2, 5, 6],
    );

    // Adding a mistake on Day 1 uses the same attemptId, so finishing on Day 2 won't double-count wrongCount.
    const day1Report = score(completedSubset, practiceAnswerKey(fourPartKey, completedSubset), st.session!.responses);
    const wrongQ2 = day1Report.questions.find((q) => q.n === 2)!;
    const mistakeDay1 = buildMistakeItem(st.session!, wrongQ2, null);
    assert.equal(mistakeDay1.wrongCount, 1);

    // Day 2: complete Parts 2 & 4 -> auto-combines into 1 full attempt with the exact same attemptId.
    assert.equal(useTestStore.getState().selectPartToWork(2), true);
    useTestStore.getState().answer(3, "a3");
    useTestStore.getState().answer(4, "a4");
    assert.equal(useTestStore.getState().completeCurrentPart(), "checkpoint");

    assert.equal(useTestStore.getState().selectPartToWork(4), true);
    useTestStore.getState().answer(7, "a7");
    useTestStore.getState().answer(8, "a8");
    assert.equal(useTestStore.getState().completeCurrentPart(), "combined");

    st = useTestStore.getState();
    assert.equal(st.phase, "finished");
    assert.equal(st.session?.attemptId, originalAttemptId);
    assert.equal(st.report?.raw, 7);
    assert.equal(st.report?.total, 8);

    // Re-adding Q2 on Day 2 deduplicates by attemptId.
    const mistakeDay2 = buildMistakeItem(st.session!, st.report!.questions.find((q) => q.n === 2)!, mistakeDay1);
    assert.equal(mistakeDay2.wrongCount, 1);

    // Converting with ALL parts selected submits immediately.
    api.start(fourPartTest, fourPartKey, undefined, [], 0.8, "cambridge-20/test-2-listening");
    api.answer(1, "a1");
    assert.equal(useTestStore.getState().convertToPartSession([1, 2, 3, 4]), "combined");
    assert.equal(useTestStore.getState().phase, "finished");
  } finally {
    api.reset();
  }
});
