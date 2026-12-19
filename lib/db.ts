import { neon } from "@neondatabase/serverless";
import type {
  AttemptReviewState,
  ExamAttempt,
  MistakeItem,
  MistakeStatus,
  PartAttemptSummary,
  QuestionCategory,
} from "./analytics";
import type { TestType } from "./schema";
import type { QuestionResult } from "./scoring";

type SqlClient = ReturnType<typeof neon>;

let cachedSql: SqlClient | null = null;
let cachedUrl: string | null = null;
let schemaReadyPromise: Promise<void> | null = null;

function getDatabaseUrl(): string | null {
  const url = process.env.DATABASE_URL?.trim() || process.env.POSTGRES_URL?.trim() || "";
  return url || null;
}

export function isDatabaseConfigured(): boolean {
  return getDatabaseUrl() !== null;
}

/** Lazy Neon client initializer — never throws at build time when env vars are absent. */
export function getSql(): SqlClient {
  const url = getDatabaseUrl();
  if (!url) {
    throw new Error("DATABASE_URL is not configured.");
  }
  if (!cachedSql || cachedUrl !== url) {
    cachedSql = neon(url);
    cachedUrl = url;
    schemaReadyPromise = null;
  }
  return cachedSql;
}

export async function ensureStudySchema(): Promise<void> {
  if (!schemaReadyPromise) {
    const sql = getSql();
    schemaReadyPromise = (async () => {
      await sql`
        CREATE TABLE IF NOT EXISTS active_sessions (
          id TEXT PRIMARY KEY,
          payload JSONB NOT NULL,
          updated_at BIGINT NOT NULL
        )
      `;
      await sql`
        CREATE TABLE IF NOT EXISTS exam_attempts (
          id TEXT PRIMARY KEY,
          paper_id TEXT,
          title TEXT NOT NULL,
          type TEXT NOT NULL,
          started_at BIGINT NOT NULL,
          finished_at BIGINT NOT NULL,
          ended_by TEXT NOT NULL,
          is_practice BOOLEAN NOT NULL DEFAULT FALSE,
          is_redo BOOLEAN NOT NULL DEFAULT FALSE,
          raw_score INTEGER NOT NULL,
          total_questions INTEGER NOT NULL,
          band REAL NOT NULL,
          total_time_seconds INTEGER NOT NULL,
          parts JSONB NOT NULL,
          questions JSONB NOT NULL,
          review_state JSONB,
          updated_at BIGINT NOT NULL
        )
      `;
      await sql`
        CREATE INDEX IF NOT EXISTS idx_exam_attempts_finished_at
          ON exam_attempts (finished_at DESC)
      `;
      await sql`
        CREATE INDEX IF NOT EXISTS idx_exam_attempts_type_finished
          ON exam_attempts (type, finished_at DESC)
      `;
      await sql`
        CREATE TABLE IF NOT EXISTS mistakes (
          id TEXT PRIMARY KEY,
          paper_id TEXT,
          test_title TEXT NOT NULL,
          type TEXT NOT NULL,
          part INTEGER NOT NULL,
          question_number INTEGER NOT NULL,
          group_type TEXT NOT NULL,
          question_type TEXT NOT NULL,
          prompt_preview TEXT NOT NULL,
          expected TEXT NOT NULL,
          last_given TEXT NOT NULL,
          wrong_count INTEGER NOT NULL DEFAULT 1,
          review_count INTEGER NOT NULL DEFAULT 0,
          status TEXT NOT NULL DEFAULT 'new',
          note TEXT NOT NULL DEFAULT '',
          attempt_id TEXT,
          added_at BIGINT NOT NULL,
          last_wrong_at BIGINT NOT NULL,
          last_reviewed_at BIGINT,
          updated_at BIGINT NOT NULL
        )
      `;
      await sql`
        CREATE INDEX IF NOT EXISTS idx_mistakes_last_wrong
          ON mistakes (last_wrong_at DESC)
      `;
      await sql`
        CREATE INDEX IF NOT EXISTS idx_mistakes_status_type
          ON mistakes (status, type)
      `;
    })().catch((err) => {
      schemaReadyPromise = null;
      throw err;
    });
  }
  return schemaReadyPromise;
}

/** Strips heavy embedded test/key snapshots while preserving lightweight review state. */
export function stripHeavySnapshot(attempt: ExamAttempt): Omit<ExamAttempt, "snapshot"> {
  const reviewState: AttemptReviewState | undefined =
    attempt.reviewState ??
    (attempt.snapshot
      ? {
          responses: attempt.snapshot.responses,
          highlights: attempt.snapshot.highlights,
          notes: attempt.snapshot.notes,
          flagged: attempt.snapshot.flagged,
          partTimeMs: attempt.snapshot.partTimeMs,
        }
      : undefined);

  return {
    id: attempt.id,
    paperId: attempt.paperId,
    title: attempt.title,
    type: attempt.type,
    startedAt: attempt.startedAt,
    finishedAt: attempt.finishedAt,
    endedBy: attempt.endedBy,
    isPractice: attempt.isPractice,
    isRedo: attempt.isRedo,
    raw: attempt.raw,
    total: attempt.total,
    band: attempt.band,
    totalTimeSeconds: attempt.totalTimeSeconds,
    parts: attempt.parts,
    questions: attempt.questions,
    reviewState,
  };
}

type AttemptRow = {
  id: string;
  paper_id: string | null;
  title: string;
  type: TestType;
  started_at: string | number;
  finished_at: string | number;
  ended_by: "manual" | "time";
  is_practice: boolean;
  is_redo: boolean;
  raw_score: number;
  total_questions: number;
  band: number;
  total_time_seconds: number;
  parts: PartAttemptSummary[];
  questions: QuestionResult[];
  review_state: AttemptReviewState | null;
};

function rowToAttempt(row: AttemptRow): ExamAttempt {
  return {
    id: row.id,
    paperId: row.paper_id ?? undefined,
    title: row.title,
    type: row.type,
    startedAt: Number(row.started_at),
    finishedAt: Number(row.finished_at),
    endedBy: row.ended_by,
    isPractice: Boolean(row.is_practice),
    isRedo: Boolean(row.is_redo),
    raw: Number(row.raw_score),
    total: Number(row.total_questions),
    band: Number(row.band),
    totalTimeSeconds: Number(row.total_time_seconds),
    parts: Array.isArray(row.parts) ? row.parts : [],
    questions: Array.isArray(row.questions) ? row.questions : [],
    reviewState: row.review_state ?? undefined,
  };
}

type MistakeRow = {
  id: string;
  paper_id: string | null;
  test_title: string;
  type: TestType;
  part: number;
  question_number: number;
  group_type: MistakeItem["groupType"];
  question_type: QuestionCategory;
  prompt_preview: string;
  expected: string;
  last_given: string;
  wrong_count: number;
  review_count: number;
  status: MistakeStatus;
  note: string;
  attempt_id: string | null;
  added_at: string | number;
  last_wrong_at: string | number;
  last_reviewed_at: string | number | null;
};

function rowToMistake(row: MistakeRow): MistakeItem {
  return {
    id: row.id,
    paperId: row.paper_id ?? undefined,
    testTitle: row.test_title,
    type: row.type,
    part: Number(row.part),
    questionNumber: Number(row.question_number),
    groupType: row.group_type,
    questionType: row.question_type,
    promptPreview: row.prompt_preview,
    expected: row.expected,
    lastGiven: row.last_given,
    wrongCount: Number(row.wrong_count),
    reviewCount: Number(row.review_count),
    status: row.status,
    note: row.note ?? "",
    attemptId: row.attempt_id ?? undefined,
    addedAt: Number(row.added_at),
    lastWrongAt: Number(row.last_wrong_at),
    lastReviewedAt: row.last_reviewed_at != null ? Number(row.last_reviewed_at) : undefined,
  };
}

export async function dbListAttempts(options?: {
  type?: TestType;
  paperId?: string;
  includePractice?: boolean;
  includeRedo?: boolean;
  limit?: number;
}): Promise<ExamAttempt[]> {
  await ensureStudySchema();
  const sql = getSql();
  const limit = Math.min(Math.max(options?.limit ?? 200, 1), 500);
  const typeFilter = options?.type ?? null;
  const paperFilter = options?.paperId ?? null;
  const includePractice = options?.includePractice ?? true;
  const includeRedo = options?.includeRedo ?? true;

  const rows = (await sql`
    SELECT
      id, paper_id, title, type, started_at, finished_at, ended_by,
      is_practice, is_redo, raw_score, total_questions, band,
      total_time_seconds, parts, questions, review_state
    FROM exam_attempts
    WHERE (${typeFilter}::text IS NULL OR type = ${typeFilter})
      AND (${paperFilter}::text IS NULL OR paper_id = ${paperFilter})
      AND (${includePractice}::boolean OR is_practice = FALSE)
      AND (${includeRedo}::boolean OR is_redo = FALSE)
    ORDER BY finished_at DESC
    LIMIT ${limit}
  `) as AttemptRow[];

  return rows.map(rowToAttempt);
}

export async function dbGetAttempt(id: string): Promise<ExamAttempt | null> {
  await ensureStudySchema();
  const sql = getSql();
  const rows = (await sql`
    SELECT
      id, paper_id, title, type, started_at, finished_at, ended_by,
      is_practice, is_redo, raw_score, total_questions, band,
      total_time_seconds, parts, questions, review_state
    FROM exam_attempts
    WHERE id = ${id}
    LIMIT 1
  `) as AttemptRow[];
  return rows[0] ? rowToAttempt(rows[0]) : null;
}

export async function dbUpsertAttempts(attempts: ExamAttempt[]): Promise<number> {
  if (attempts.length === 0) return 0;
  await ensureStudySchema();
  const sql = getSql();
  const now = Date.now();

  for (const rawAttempt of attempts) {
    const a = stripHeavySnapshot(rawAttempt);
    await sql`
      INSERT INTO exam_attempts (
        id, paper_id, title, type, started_at, finished_at, ended_by,
        is_practice, is_redo, raw_score, total_questions, band,
        total_time_seconds, parts, questions, review_state, updated_at
      ) VALUES (
        ${a.id},
        ${a.paperId ?? null},
        ${a.title},
        ${a.type},
        ${Math.round(a.startedAt)},
        ${Math.round(a.finishedAt)},
        ${a.endedBy},
        ${Boolean(a.isPractice)},
        ${Boolean(a.isRedo)},
        ${Math.round(a.raw)},
        ${Math.round(a.total)},
        ${a.band},
        ${Math.round(a.totalTimeSeconds)},
        ${JSON.stringify(a.parts)}::jsonb,
        ${JSON.stringify(a.questions)}::jsonb,
        ${a.reviewState ? JSON.stringify(a.reviewState) : null}::jsonb,
        ${now}
      )
      ON CONFLICT (id) DO UPDATE SET
        paper_id = COALESCE(EXCLUDED.paper_id, exam_attempts.paper_id),
        title = EXCLUDED.title,
        raw_score = EXCLUDED.raw_score,
        total_questions = EXCLUDED.total_questions,
        band = EXCLUDED.band,
        total_time_seconds = EXCLUDED.total_time_seconds,
        parts = EXCLUDED.parts,
        questions = EXCLUDED.questions,
        review_state = COALESCE(EXCLUDED.review_state, exam_attempts.review_state),
        updated_at = EXCLUDED.updated_at
    `;
  }
  return attempts.length;
}

export async function dbDeleteAttempt(id: string): Promise<boolean> {
  await ensureStudySchema();
  const sql = getSql();
  const deleted = (await sql`DELETE FROM exam_attempts WHERE id = ${id} RETURNING id`) as { id: string }[];
  return deleted.length > 0;
}

export async function dbListMistakes(options?: {
  type?: TestType;
  status?: MistakeStatus;
  questionType?: QuestionCategory;
  paperId?: string;
  onlyRepeated?: boolean;
  limit?: number;
}): Promise<MistakeItem[]> {
  await ensureStudySchema();
  const sql = getSql();
  const limit = Math.min(Math.max(options?.limit ?? 500, 1), 1000);
  const typeFilter = options?.type ?? null;
  const statusFilter = options?.status ?? null;
  const qTypeFilter = options?.questionType ?? null;
  const paperFilter = options?.paperId ?? null;
  const minWrong = options?.onlyRepeated ? 2 : 1;

  const rows = (await sql`
    SELECT
      id, paper_id, test_title, type, part, question_number,
      group_type, question_type, prompt_preview, expected, last_given,
      wrong_count, review_count, status, note, attempt_id,
      added_at, last_wrong_at, last_reviewed_at
    FROM mistakes
    WHERE (${typeFilter}::text IS NULL OR type = ${typeFilter})
      AND (${statusFilter}::text IS NULL OR status = ${statusFilter})
      AND (${qTypeFilter}::text IS NULL OR question_type = ${qTypeFilter})
      AND (${paperFilter}::text IS NULL OR paper_id = ${paperFilter})
      AND wrong_count >= ${minWrong}
    ORDER BY last_wrong_at DESC
    LIMIT ${limit}
  `) as MistakeRow[];

  return rows.map(rowToMistake);
}

export async function dbUpsertMistakes(
  items: MistakeItem[],
  mode: "merge" | "exact" = "merge",
): Promise<number> {
  if (items.length === 0) return 0;
  await ensureStudySchema();
  const sql = getSql();
  const now = Date.now();

  for (const m of items) {
    if (mode === "exact") {
      await sql`
        INSERT INTO mistakes (
          id, paper_id, test_title, type, part, question_number,
          group_type, question_type, prompt_preview, expected, last_given,
          wrong_count, review_count, status, note, attempt_id,
          added_at, last_wrong_at, last_reviewed_at, updated_at
        ) VALUES (
          ${m.id},
          ${m.paperId ?? null},
          ${m.testTitle},
          ${m.type},
          ${Math.round(m.part)},
          ${Math.round(m.questionNumber)},
          ${m.groupType},
          ${m.questionType},
          ${m.promptPreview},
          ${m.expected},
          ${m.lastGiven},
          ${Math.max(1, Math.round(m.wrongCount))},
          ${Math.max(0, Math.round(m.reviewCount))},
          ${m.status},
          ${m.note ?? ""},
          ${m.attemptId ?? null},
          ${Math.round(m.addedAt)},
          ${Math.round(m.lastWrongAt)},
          ${m.lastReviewedAt != null ? Math.round(m.lastReviewedAt) : null},
          ${now}
        )
        ON CONFLICT (id) DO UPDATE SET
          paper_id = COALESCE(EXCLUDED.paper_id, mistakes.paper_id),
          test_title = EXCLUDED.test_title,
          prompt_preview = EXCLUDED.prompt_preview,
          expected = EXCLUDED.expected,
          last_given = EXCLUDED.last_given,
          wrong_count = EXCLUDED.wrong_count,
          review_count = EXCLUDED.review_count,
          status = EXCLUDED.status,
          note = EXCLUDED.note,
          attempt_id = COALESCE(EXCLUDED.attempt_id, mistakes.attempt_id),
          added_at = LEAST(mistakes.added_at, EXCLUDED.added_at),
          last_wrong_at = GREATEST(mistakes.last_wrong_at, EXCLUDED.last_wrong_at),
          last_reviewed_at = EXCLUDED.last_reviewed_at,
          updated_at = EXCLUDED.updated_at
      `;
    } else {
      await sql`
        INSERT INTO mistakes (
          id, paper_id, test_title, type, part, question_number,
          group_type, question_type, prompt_preview, expected, last_given,
          wrong_count, review_count, status, note, attempt_id,
          added_at, last_wrong_at, last_reviewed_at, updated_at
        ) VALUES (
          ${m.id},
          ${m.paperId ?? null},
          ${m.testTitle},
          ${m.type},
          ${Math.round(m.part)},
          ${Math.round(m.questionNumber)},
          ${m.groupType},
          ${m.questionType},
          ${m.promptPreview},
          ${m.expected},
          ${m.lastGiven},
          ${Math.max(1, Math.round(m.wrongCount))},
          ${Math.max(0, Math.round(m.reviewCount))},
          ${m.status},
          ${m.note ?? ""},
          ${m.attemptId ?? null},
          ${Math.round(m.addedAt)},
          ${Math.round(m.lastWrongAt)},
          ${m.lastReviewedAt != null ? Math.round(m.lastReviewedAt) : null},
          ${now}
        )
        ON CONFLICT (id) DO UPDATE SET
          paper_id = COALESCE(EXCLUDED.paper_id, mistakes.paper_id),
          test_title = EXCLUDED.test_title,
          prompt_preview = EXCLUDED.prompt_preview,
          expected = EXCLUDED.expected,
          last_given = CASE WHEN EXCLUDED.last_wrong_at >= mistakes.last_wrong_at THEN EXCLUDED.last_given ELSE mistakes.last_given END,
          wrong_count = GREATEST(mistakes.wrong_count, EXCLUDED.wrong_count),
          review_count = GREATEST(mistakes.review_count, EXCLUDED.review_count),
          status = CASE WHEN COALESCE(EXCLUDED.last_reviewed_at, EXCLUDED.last_wrong_at) >= COALESCE(mistakes.last_reviewed_at, mistakes.last_wrong_at) THEN EXCLUDED.status ELSE mistakes.status END,
          note = CASE WHEN EXCLUDED.note <> '' THEN EXCLUDED.note ELSE mistakes.note END,
          attempt_id = COALESCE(EXCLUDED.attempt_id, mistakes.attempt_id),
          added_at = LEAST(mistakes.added_at, EXCLUDED.added_at),
          last_wrong_at = GREATEST(mistakes.last_wrong_at, EXCLUDED.last_wrong_at),
          last_reviewed_at = CASE
            WHEN mistakes.last_reviewed_at IS NULL THEN EXCLUDED.last_reviewed_at
            WHEN EXCLUDED.last_reviewed_at IS NULL THEN mistakes.last_reviewed_at
            ELSE GREATEST(mistakes.last_reviewed_at, EXCLUDED.last_reviewed_at)
          END,
          updated_at = EXCLUDED.updated_at
      `;
    }
  }
  return items.length;
}

export async function dbDeleteMistake(id: string): Promise<boolean> {
  await ensureStudySchema();
  const sql = getSql();
  const deleted = (await sql`DELETE FROM mistakes WHERE id = ${id} RETURNING id`) as { id: string }[];
  return deleted.length > 0;
}

const ACTIVE_SESSION_ID = "current";

export async function dbGetActiveSession(): Promise<unknown | null> {
  await ensureStudySchema();
  const sql = getSql();
  const rows = (await sql`
    SELECT payload FROM active_sessions WHERE id = ${ACTIVE_SESSION_ID} LIMIT 1
  `) as { payload: unknown }[];
  return rows[0]?.payload ?? null;
}

export async function dbSaveActiveSession(payload: unknown | null): Promise<void> {
  await ensureStudySchema();
  const sql = getSql();
  if (payload === null) {
    await sql`DELETE FROM active_sessions WHERE id = ${ACTIVE_SESSION_ID}`;
    return;
  }
  const now = Date.now();
  await sql`
    INSERT INTO active_sessions (id, payload, updated_at)
    VALUES (${ACTIVE_SESSION_ID}, ${JSON.stringify(payload)}::jsonb, ${now})
    ON CONFLICT (id) DO UPDATE SET
      payload = EXCLUDED.payload,
      updated_at = EXCLUDED.updated_at
  `;
}

export async function dbClearAllStudyData(): Promise<void> {
  await ensureStudySchema();
  const sql = getSql();
  await sql`DELETE FROM exam_attempts`;
  await sql`DELETE FROM mistakes`;
  await sql`DELETE FROM active_sessions`;
}
