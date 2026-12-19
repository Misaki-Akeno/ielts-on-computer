import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  classifyGroup,
  computeCategoryComparison,
  computeCategoryStats,
  computePartTimeStats,
  computeScoreTrend,
  questionPreview,
  type ExamAttempt,
} from "../lib/analytics";
import { validateBackupPayload } from "../lib/persistence";
import { practiceAnswerKey, selectSubsetTest } from "../lib/practice";
import { AnswerKeySchema, TestSchema, testQuestionNumbers } from "../lib/schema";
import { score } from "../lib/scoring";
import { useTestStore } from "../lib/store";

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
