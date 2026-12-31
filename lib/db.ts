import { neon, type NeonQueryFunctionInTransaction } from "@neondatabase/serverless";
import type {
  AttemptReviewState,
  ExamAttempt,
  MistakeItem,
  MistakeStatus,
  PartAttemptSummary,
  QuestionCategory,
} from "./analytics";
import type { AttemptSummary } from "./paperHistory";
import type { TestType } from "./schema";
import type { QuestionResult } from "./scoring";

type SqlClient = ReturnType<typeof neon>;
type TxnSql = NeonQueryFunctionInTransaction<boolean, boolean>;

let cachedSql: SqlClient | null = null;
let cachedUrl: string | null = null;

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
  }
  return cachedSql;
}

/**
 * Explicit idempotent schema migration. Run via `npm run db:init` (never inside read-only MCP queries),
 * so MCP can safely connect with a read-only PostgreSQL role.
 */
export async function initStudySchema(): Promise<void> {
  const sql = getSql();
  await sql`
    CREATE TABLE IF NOT EXISTS active_sessions (
      id TEXT PRIMARY KEY,
      attempt_id TEXT,
      version INTEGER NOT NULL DEFAULT 0,
      payload JSONB NOT NULL,
      updated_at BIGINT NOT NULL
    )
  `;
  await sql`ALTER TABLE active_sessions ADD COLUMN IF NOT EXISTS attempt_id TEXT`;
  await sql`ALTER TABLE active_sessions ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 0`;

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
      recorded_attempt_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
      added_at BIGINT NOT NULL,
      last_wrong_at BIGINT NOT NULL,
      last_reviewed_at BIGINT,
      updated_at BIGINT NOT NULL
    )
  `;
  await sql`
    ALTER TABLE mistakes
      ADD COLUMN IF NOT EXISTS recorded_attempt_ids JSONB NOT NULL DEFAULT '[]'::jsonb
  `;
  await sql`
    CREATE INDEX IF NOT EXISTS idx_mistakes_last_wrong
      ON mistakes (last_wrong_at DESC)
  `;
  await sql`
    CREATE INDEX IF NOT EXISTS idx_mistakes_status_type
      ON mistakes (status, type)
  `;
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
  recorded_attempt_ids: string[] | null;
  added_at: string | number;
  last_wrong_at: string | number;
  last_reviewed_at: string | number | null;
};

function rowToMistake(row: MistakeRow): MistakeItem {
  const recordedIds = Array.isArray(row.recorded_attempt_ids)
    ? row.recorded_attempt_ids.filter((x): x is string => typeof x === "string" && x.length > 0)
    : [];
  if (row.attempt_id && !recordedIds.includes(row.attempt_id)) {
    recordedIds.push(row.attempt_id);
  }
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
    recordedAttemptIds: recordedIds,
    addedAt: Number(row.added_at),
    lastWrongAt: Number(row.last_wrong_at),
    lastReviewedAt: row.last_reviewed_at != null ? Number(row.last_reviewed_at) : undefined,
  };
}

function buildUpsertAttemptQuery(q: TxnSql, rawAttempt: ExamAttempt, now: number) {
  const a = stripHeavySnapshot(rawAttempt);
  return q`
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

function normaliseRecordedAttemptIds(m: MistakeItem): string[] {
  const set = new Set<string>();
  for (const id of m.recordedAttemptIds ?? []) {
    if (typeof id === "string" && id.trim()) set.add(id.trim());
  }
  if (m.attemptId?.trim()) set.add(m.attemptId.trim());
  return [...set];
}

function buildUpsertMistakeQuery(q: TxnSql, m: MistakeItem, mode: "merge" | "exact", now: number) {
  const recordedIds = normaliseRecordedAttemptIds(m);
  const effectiveWrongCount = Math.max(1, Math.round(m.wrongCount), recordedIds.length);

  if (mode === "exact") {
    return q`
      INSERT INTO mistakes (
        id, paper_id, test_title, type, part, question_number,
        group_type, question_type, prompt_preview, expected, last_given,
        wrong_count, review_count, status, note, attempt_id, recorded_attempt_ids,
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
        ${effectiveWrongCount},
        ${Math.max(0, Math.round(m.reviewCount))},
        ${m.status},
        ${m.note ?? ""},
        ${m.attemptId ?? null},
        ${JSON.stringify(recordedIds)}::jsonb,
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
        recorded_attempt_ids = EXCLUDED.recorded_attempt_ids,
        added_at = LEAST(mistakes.added_at, EXCLUDED.added_at),
        last_wrong_at = GREATEST(mistakes.last_wrong_at, EXCLUDED.last_wrong_at),
        last_reviewed_at = EXCLUDED.last_reviewed_at,
        updated_at = EXCLUDED.updated_at
    `;
  }

  // Merge mode deduplicates recorded_attempt_ids in SQL so clicking "add all wrong" repeatedly
  // for the same attemptId never inflates wrong_count.
  return q`
    INSERT INTO mistakes (
      id, paper_id, test_title, type, part, question_number,
      group_type, question_type, prompt_preview, expected, last_given,
      wrong_count, review_count, status, note, attempt_id, recorded_attempt_ids,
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
      ${effectiveWrongCount},
      ${Math.max(0, Math.round(m.reviewCount))},
      ${m.status},
      ${m.note ?? ""},
      ${m.attemptId ?? null},
      ${JSON.stringify(recordedIds)}::jsonb,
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
      recorded_attempt_ids = (
        SELECT COALESCE(jsonb_agg(DISTINCT elem), '[]'::jsonb)
        FROM jsonb_array_elements_text(
          COALESCE(mistakes.recorded_attempt_ids, '[]'::jsonb) || COALESCE(EXCLUDED.recorded_attempt_ids, '[]'::jsonb)
        ) AS elem
      ),
      wrong_count = GREATEST(
        mistakes.wrong_count,
        EXCLUDED.wrong_count,
        (
          SELECT COUNT(DISTINCT elem)::int
          FROM jsonb_array_elements_text(
            COALESCE(mistakes.recorded_attempt_ids, '[]'::jsonb) || COALESCE(EXCLUDED.recorded_attempt_ids, '[]'::jsonb)
          ) AS elem
        )
      ),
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

/* ---------------------------------------------------------------------------
 * Read-only queries (zero DDL — safe for read-only DB roles / remote MCP)
 * ------------------------------------------------------------------------- */

export async function dbListAttempts(options?: {
  type?: TestType;
  paperId?: string;
  includePractice?: boolean;
  includeRedo?: boolean;
  limit?: number;
}): Promise<ExamAttempt[]> {
  const sql = getSql();
  const limit = Math.min(Math.max(options?.limit ?? 200, 1), 1000);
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

type AttemptSummaryRow = {
  id: string;
  paper_id: string | null;
  title: string;
  type: TestType;
  finished_at: string | number;
  is_practice: boolean;
  is_redo: boolean;
  raw_score: number;
  total_questions: number;
  band: number;
  parts: PartAttemptSummary[];
};

/**
 * Lightweight attempt summaries for paper-selection history checks.
 * Omits heavy `questions` and `review_state` JSONB columns.
 */
export async function dbListAttemptSummaries(options?: {
  type?: TestType;
  limit?: number;
}): Promise<AttemptSummary[]> {
  const sql = getSql();
  const limit = Math.min(Math.max(options?.limit ?? 2000, 1), 5000);
  const typeFilter = options?.type ?? null;

  const rows = (await sql`
    SELECT
      id, paper_id, title, type, finished_at,
      is_practice, is_redo, raw_score, total_questions, band, parts
    FROM exam_attempts
    WHERE (${typeFilter}::text IS NULL OR type = ${typeFilter})
    ORDER BY finished_at DESC
    LIMIT ${limit}
  `) as AttemptSummaryRow[];

  return rows.map((row) => ({
    id: row.id,
    paperId: row.paper_id ?? undefined,
    title: row.title,
    type: row.type,
    finishedAt: Number(row.finished_at),
    isPractice: Boolean(row.is_practice),
    isRedo: Boolean(row.is_redo),
    raw: Number(row.raw_score),
    total: Number(row.total_questions),
    band: Number(row.band),
    parts: Array.isArray(row.parts) ? row.parts : [],
  }));
}

export async function dbGetAttempt(id: string): Promise<ExamAttempt | null> {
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

export async function dbListMistakes(options?: {
  type?: TestType;
  status?: MistakeStatus;
  questionType?: QuestionCategory;
  paperId?: string;
  onlyRepeated?: boolean;
  limit?: number;
}): Promise<MistakeItem[]> {
  const sql = getSql();
  const limit = Math.min(Math.max(options?.limit ?? 500, 1), 2000);
  const typeFilter = options?.type ?? null;
  const statusFilter = options?.status ?? null;
  const qTypeFilter = options?.questionType ?? null;
  const paperFilter = options?.paperId ?? null;
  const minWrong = options?.onlyRepeated ? 2 : 1;

  const rows = (await sql`
    SELECT
      id, paper_id, test_title, type, part, question_number,
      group_type, question_type, prompt_preview, expected, last_given,
      wrong_count, review_count, status, note, attempt_id, recorded_attempt_ids,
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

const ACTIVE_SESSION_ID = "current";

export type ActiveSessionRecord = {
  attemptId: string | null;
  version: number;
  payload: unknown;
  updatedAt: number;
};

export async function dbGetActiveSessionRecord(): Promise<ActiveSessionRecord | null> {
  const sql = getSql();
  const rows = (await sql`
    SELECT attempt_id, version, payload, updated_at
    FROM active_sessions
    WHERE id = ${ACTIVE_SESSION_ID}
    LIMIT 1
  `) as { attempt_id: string | null; version: number; payload: unknown; updated_at: string | number }[];
  const row = rows[0];
  if (!row) return null;
  return {
    attemptId: row.attempt_id,
    version: Number(row.version ?? 0),
    payload: row.payload,
    updatedAt: Number(row.updated_at),
  };
}

export async function dbGetActiveSession(): Promise<unknown | null> {
  const rec = await dbGetActiveSessionRecord();
  return rec?.payload ?? null;
}

/** Full, unpaginated export of all learning records for lossless backups. */
export async function dbExportAll(): Promise<{
  activeSession: unknown | null;
  attempts: ExamAttempt[];
  mistakes: MistakeItem[];
}> {
  const sql = getSql();
  const [activeRec, attemptRows, mistakeRows] = await Promise.all([
    dbGetActiveSessionRecord(),
    sql`
      SELECT
        id, paper_id, title, type, started_at, finished_at, ended_by,
        is_practice, is_redo, raw_score, total_questions, band,
        total_time_seconds, parts, questions, review_state
      FROM exam_attempts
      ORDER BY finished_at DESC
    `,
    sql`
      SELECT
        id, paper_id, test_title, type, part, question_number,
        group_type, question_type, prompt_preview, expected, last_given,
        wrong_count, review_count, status, note, attempt_id, recorded_attempt_ids,
        added_at, last_wrong_at, last_reviewed_at
      FROM mistakes
      ORDER BY last_wrong_at DESC
    `,
  ]);

  return {
    activeSession: activeRec?.payload ?? null,
    attempts: (attemptRows as AttemptRow[]).map(rowToAttempt),
    mistakes: (mistakeRows as MistakeRow[]).map(rowToMistake),
  };
}

/* ---------------------------------------------------------------------------
 * Transactional & version-guarded writes
 * ------------------------------------------------------------------------- */

/**
 * Atomically persists a finished exam attempt and clears the active session
 * ONLY if the active session belongs to the same attemptId (or legacy null).
 * Fully idempotent when retried with the same attempt.id.
 */
export async function dbSubmitAttemptTransaction(attempt: ExamAttempt): Promise<void> {
  const sql = getSql();
  const now = Date.now();
  await sql.transaction((txn) => [
    buildUpsertAttemptQuery(txn, attempt, now),
    txn`
      DELETE FROM active_sessions
      WHERE id = ${ACTIVE_SESSION_ID}
        AND (attempt_id = ${attempt.id} OR attempt_id IS NULL)
    `,
  ]);
}

export type SaveActiveSessionResult = {
  saved: boolean;
  alreadySubmitted?: boolean;
  conflict?: boolean;
  stale?: boolean;
  currentAttemptId?: string | null;
  currentVersion?: number;
};

/**
 * Version-guarded active session upsert:
 * 1. Never resurrects an attempt that has already been submitted into exam_attempts.
 * 2. When `forceReplace=false` (normal autosave), updates ONLY when the row belongs to
 *    the same attemptId AND incoming version > stored version (or no row exists).
 * 3. When `forceReplace=true` (starting/resuming a new exam), allows switching attemptId
 *    while still rejecting out-of-order lower versions of the same attemptId.
 */
export async function dbSaveActiveSessionVersioned(input: {
  attemptId: string;
  version: number;
  payload: unknown;
  forceReplace?: boolean;
}): Promise<SaveActiveSessionResult> {
  const sql = getSql();
  const now = Date.now();
  const forceReplace = Boolean(input.forceReplace);

  // Atomically check exam_attempts & conditionally upsert active_sessions in one transaction.
  const [alreadyRows, updatedRows] = await sql.transaction((txn) => [
    txn`SELECT id FROM exam_attempts WHERE id = ${input.attemptId} LIMIT 1`,
    forceReplace
      ? txn`
          INSERT INTO active_sessions (id, attempt_id, version, payload, updated_at)
          SELECT ${ACTIVE_SESSION_ID}, ${input.attemptId}, ${input.version}, ${JSON.stringify(input.payload)}::jsonb, ${now}
          WHERE NOT EXISTS (SELECT 1 FROM exam_attempts WHERE id = ${input.attemptId})
          ON CONFLICT (id) DO UPDATE SET
            attempt_id = EXCLUDED.attempt_id,
            version = EXCLUDED.version,
            payload = EXCLUDED.payload,
            updated_at = EXCLUDED.updated_at
          WHERE active_sessions.attempt_id IS DISTINCT FROM EXCLUDED.attempt_id
             OR EXCLUDED.version >= active_sessions.version
          RETURNING attempt_id, version
        `
      : txn`
          INSERT INTO active_sessions (id, attempt_id, version, payload, updated_at)
          SELECT ${ACTIVE_SESSION_ID}, ${input.attemptId}, ${input.version}, ${JSON.stringify(input.payload)}::jsonb, ${now}
          WHERE NOT EXISTS (SELECT 1 FROM exam_attempts WHERE id = ${input.attemptId})
          ON CONFLICT (id) DO UPDATE SET
            attempt_id = EXCLUDED.attempt_id,
            version = EXCLUDED.version,
            payload = EXCLUDED.payload,
            updated_at = EXCLUDED.updated_at
          WHERE (active_sessions.attempt_id IS NULL OR active_sessions.attempt_id = EXCLUDED.attempt_id)
            AND EXCLUDED.version > active_sessions.version
          RETURNING attempt_id, version
        `,
  ]);

  if ((alreadyRows as { id: string }[]).length > 0) {
    return { saved: false, alreadySubmitted: true };
  }

  if ((updatedRows as { attempt_id: string; version: number }[]).length > 0) {
    return { saved: true, currentAttemptId: input.attemptId, currentVersion: input.version };
  }

  const current = await dbGetActiveSessionRecord();
  if (!current) {
    return { saved: false, stale: true };
  }
  if (current.attemptId && current.attemptId !== input.attemptId) {
    return {
      saved: false,
      conflict: true,
      currentAttemptId: current.attemptId,
      currentVersion: current.version,
    };
  }
  return {
    saved: false,
    stale: true,
    currentAttemptId: current.attemptId,
    currentVersion: current.version,
  };
}

export async function dbDeleteActiveSession(attemptId?: string): Promise<boolean> {
  const sql = getSql();
  const rows = attemptId
    ? ((await sql`
        DELETE FROM active_sessions
        WHERE id = ${ACTIVE_SESSION_ID}
          AND (attempt_id = ${attemptId} OR attempt_id IS NULL)
        RETURNING id
      `) as { id: string }[])
    : ((await sql`
        DELETE FROM active_sessions WHERE id = ${ACTIVE_SESSION_ID} RETURNING id
      `) as { id: string }[]);
  return rows.length > 0;
}

export async function dbUpsertAttempts(attempts: ExamAttempt[]): Promise<number> {
  if (attempts.length === 0) return 0;
  const sql = getSql();
  const now = Date.now();
  await sql.transaction((txn) => attempts.map((a) => buildUpsertAttemptQuery(txn, a, now)));
  return attempts.length;
}

export async function dbDeleteAttempt(id: string): Promise<boolean> {
  const sql = getSql();
  const deleted = (await sql`DELETE FROM exam_attempts WHERE id = ${id} RETURNING id`) as { id: string }[];
  return deleted.length > 0;
}

export async function dbUpsertMistakes(
  items: MistakeItem[],
  mode: "merge" | "exact" = "merge",
): Promise<number> {
  if (items.length === 0) return 0;
  const sql = getSql();
  const now = Date.now();
  await sql.transaction((txn) => items.map((m) => buildUpsertMistakeQuery(txn, m, mode, now)));
  return items.length;
}

export async function dbDeleteMistake(id: string): Promise<boolean> {
  const sql = getSql();
  const deleted = (await sql`DELETE FROM mistakes WHERE id = ${id} RETURNING id`) as { id: string }[];
  return deleted.length > 0;
}

/**
 * Imports a backup payload inside a SINGLE atomic PostgreSQL transaction.
 * In "replace" mode, if any insert fails, the preceding DELETEs are rolled back
 * automatically so existing user data is never lost.
 */
export async function dbImportBackupTransaction(input: {
  mode: "merge" | "replace";
  activeSession: Record<string, unknown> | null;
  history: ExamAttempt[];
  mistakes: MistakeItem[];
}): Promise<{ attemptsImported: number; mistakesImported: number; restoredSession: boolean }> {
  const sql = getSql();
  const now = Date.now();
  const mistakeMode = input.mode === "replace" ? "exact" : "merge";

  let restoreSession = false;
  if (input.activeSession) {
    if (input.mode === "replace") {
      restoreSession = true;
    } else {
      const existing = await dbGetActiveSessionRecord();
      restoreSession = existing === null;
    }
  }

  const sessionAttemptId =
    input.activeSession && typeof input.activeSession.attemptId === "string"
      ? input.activeSession.attemptId
      : `restored-${now}`;
  const sessionVersion =
    input.activeSession && typeof input.activeSession.version === "number"
      ? Math.max(0, Math.round(input.activeSession.version))
      : 1;

  await sql.transaction((txn) => {
    const queries = [];
    if (input.mode === "replace") {
      queries.push(txn`DELETE FROM exam_attempts`);
      queries.push(txn`DELETE FROM mistakes`);
      queries.push(txn`DELETE FROM active_sessions`);
    }
    for (const a of input.history) {
      queries.push(buildUpsertAttemptQuery(txn, a, now));
    }
    for (const m of input.mistakes) {
      queries.push(buildUpsertMistakeQuery(txn, m, mistakeMode, now));
    }
    if (restoreSession && input.activeSession) {
      queries.push(txn`
        INSERT INTO active_sessions (id, attempt_id, version, payload, updated_at)
        VALUES (${ACTIVE_SESSION_ID}, ${sessionAttemptId}, ${sessionVersion}, ${JSON.stringify(input.activeSession)}::jsonb, ${now})
        ON CONFLICT (id) DO UPDATE SET
          attempt_id = EXCLUDED.attempt_id,
          version = EXCLUDED.version,
          payload = EXCLUDED.payload,
          updated_at = EXCLUDED.updated_at
      `);
    }
    return queries;
  });

  return {
    attemptsImported: input.history.length,
    mistakesImported: input.mistakes.length,
    restoredSession: restoreSession,
  };
}
