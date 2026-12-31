"use client";

import type { AttemptReviewState, ExamAttempt, MistakeItem } from "./analytics";
import { loadLibraryTest } from "./library";
import type { AttemptSummary } from "./paperHistory";
import { practiceAnswerKey, selectSubsetTest } from "./practice";
import {
  parseAnswerKey,
  parseTest,
  testQuestionNumbers,
  type AnswerKey,
  type Test,
  type TestType,
} from "./schema";
import type { Session } from "./store";

export type LearningBackupV1 = {
  schemaVersion: 1;
  exportedAt: number;
  prefs?: {
    contrast?: string;
    textSize?: string;
    splitRatio?: number;
  };
  activeSession: Session | CloudActiveSession | null;
  history: ExamAttempt[];
  mistakes: MistakeItem[];
};

export type StudyOverview = {
  configured: boolean;
  activeSession: Session | CloudActiveSession | null;
  attempts: ExamAttempt[];
  mistakes: MistakeItem[];
};

/**
 * Lightweight active session payload persisted to Neon:
 * for R2-backed library tests (`paperId` present), omits heavy `test` and `key` JSON
 * and stores only learner progress, shrinking autosave payload by >90%.
 */
export type CloudActiveSession = Omit<Session, "test" | "key"> & {
  attemptId: string;
  version: number;
  paperTitle: string;
  paperType: TestType;
  subsetQuestionNumbers?: number[];
  /** Only embedded for custom/demo papers that are not stored in R2 library. */
  test?: Test;
  key?: AnswerKey;
};

export type SaveActiveSessionCloudResult = {
  configured: boolean;
  saved: boolean;
  alreadySubmitted?: boolean;
  conflict?: boolean;
  stale?: boolean;
  currentAttemptId?: string | null;
  currentVersion?: number;
  error?: string;
};

const PREFS_KEY = "ielts.prefs";

/** True in real browser origins (false during SSR or mocked Node unit tests). */
export function isRemoteStorageAvailable(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof fetch === "function" &&
    typeof window.location?.protocol === "string" &&
    window.location.protocol.startsWith("http")
  );
}

export function stripAttemptForCloud(attempt: ExamAttempt): Omit<ExamAttempt, "snapshot"> {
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

export function toCloudActiveSession(session: Session): CloudActiveSession {
  const { test, key, ...rest } = session;
  const isR2Paper = Boolean(session.paperId && session.paperId.includes("/") && !session.paperId.startsWith("@"));
  const base: CloudActiveSession = {
    ...rest,
    attemptId: session.attemptId ?? `attempt-${session.startedAt ?? Date.now()}`,
    version: session.version ?? 1,
    paperTitle: test.title,
    paperType: test.type,
  };
  if (isR2Paper) {
    if (session.practice) {
      base.subsetQuestionNumbers = testQuestionNumbers(test);
    }
    return base;
  }
  return {
    ...base,
    test,
    key,
  };
}

/**
 * Rehydrates a lightweight CloudActiveSession into a full runnable Session
 * by fetching the immutable paper JSON from R2 (`/local-library/...`) when omitted.
 */
export async function hydrateCloudActiveSession(raw: unknown): Promise<Session | null> {
  if (!raw || typeof raw !== "object") return null;
  const candidate = raw as Partial<CloudActiveSession>;
  if (candidate.test && candidate.key) {
    return candidate as Session;
  }
  if (!candidate.paperId || !candidate.paperId.includes("/")) {
    return null;
  }

  const [courseId, testId] = candidate.paperId.split("/");
  const files = await loadLibraryTest(courseId, testId, new AbortController().signal);
  const parsedTest = parseTest(JSON.parse(files.questions));
  const parsedKey = parseAnswerKey(JSON.parse(files.answers));
  if (!parsedTest.ok || !parsedKey.ok) return null;

  let test = parsedTest.value;
  let key = parsedKey.value;
  if (candidate.subsetQuestionNumbers && candidate.subsetQuestionNumbers.length > 0) {
    const subset = selectSubsetTest(test, candidate.subsetQuestionNumbers);
    if (subset) {
      test = subset;
      key = practiceAnswerKey(key, subset);
    }
  }

  const { paperTitle: _t, paperType: _ty, subsetQuestionNumbers: _s, ...sessionFields } =
    candidate as CloudActiveSession;
  void _t;
  void _ty;
  void _s;

  return {
    ...sessionFields,
    test,
    key,
  } as Session;
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    cache: "no-store",
    headers: {
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      ...(init?.headers ?? {}),
    },
  });
  if (!res.ok) {
    let detail = `HTTP ${res.status}`;
    try {
      const errBody = (await res.json()) as { error?: string };
      if (errBody?.error) detail = errBody.error;
    } catch {
      /* ignore */
    }
    throw new Error(detail);
  }
  return (await res.json()) as T;
}

/* ---------------------------------------------------------------------------
 * Versioned Active Session & Atomic Transactional Submit (Neon PostgreSQL)
 * ------------------------------------------------------------------------- */

export async function saveActiveSessionCloud(
  session: Session,
  options?: { forceReplace?: boolean; keepalive?: boolean },
): Promise<SaveActiveSessionCloudResult> {
  if (!isRemoteStorageAvailable()) {
    return { configured: false, saved: false };
  }
  const cloudPayload = toCloudActiveSession(session);
  const body = JSON.stringify({
    attemptId: cloudPayload.attemptId,
    version: cloudPayload.version,
    forceReplace: Boolean(options?.forceReplace),
    session: cloudPayload,
  });
  const useKeepalive = Boolean(options?.keepalive) && body.length < 56_000;

  const res = await fetch("/api/study/session", {
    method: "PUT",
    cache: "no-store",
    headers: { "Content-Type": "application/json" },
    body,
    keepalive: useKeepalive,
  });

  if (res.status === 409) {
    const conflictBody = (await res.json().catch(() => ({}))) as Partial<SaveActiveSessionCloudResult>;
    return {
      configured: true,
      saved: false,
      conflict: true,
      currentAttemptId: conflictBody.currentAttemptId ?? null,
      currentVersion: conflictBody.currentVersion,
      error: conflictBody.error ?? "检测到其他设备开始了新考试，自动保存已暂停以防互相覆盖。",
    };
  }

  if (!res.ok) {
    let detail = `HTTP ${res.status}`;
    try {
      const errBody = (await res.json()) as { error?: string };
      if (errBody?.error) detail = errBody.error;
    } catch {
      /* ignore */
    }
    throw new Error(detail);
  }

  return (await res.json()) as SaveActiveSessionCloudResult;
}

export async function deleteActiveSessionCloud(attemptId?: string, keepalive = false): Promise<void> {
  if (!isRemoteStorageAvailable()) return;
  const query = attemptId ? `?attemptId=${encodeURIComponent(attemptId)}` : "";
  await fetchJson(`/api/study/session${query}`, { method: "DELETE", keepalive });
}

export async function loadActiveSessionCloud(): Promise<{
  configured: boolean;
  raw: CloudActiveSession | Session | null;
  attemptId: string | null;
  version: number;
}> {
  if (!isRemoteStorageAvailable()) {
    return { configured: false, raw: null, attemptId: null, version: 0 };
  }
  const data = await fetchJson<{
    configured: boolean;
    session: CloudActiveSession | Session | null;
    attemptId?: string | null;
    version?: number;
  }>("/api/study/session");
  return {
    configured: Boolean(data.configured),
    raw: data.session ?? null,
    attemptId: data.attemptId ?? null,
    version: Number(data.version ?? 0),
  };
}

/**
 * Atomic transactional exam submission: writes exam_attempts AND clears active_sessions
 * (only for matching attemptId) in a single Neon transaction. Safe & idempotent to retry.
 */
export async function submitAttemptCloud(attempt: ExamAttempt): Promise<void> {
  if (!isRemoteStorageAvailable()) return;
  await fetchJson("/api/study/submit", {
    method: "POST",
    body: JSON.stringify({ attempt: stripAttemptForCloud(attempt) }),
  });
}

/* ---------------------------------------------------------------------------
 * Overview, Attempts & Mistakes (Neon PostgreSQL)
 * ------------------------------------------------------------------------- */

export async function loadAttemptSummaries(
  type?: TestType,
  signal?: AbortSignal,
): Promise<{ configured: boolean; attempts: AttemptSummary[] }> {
  if (!isRemoteStorageAvailable()) {
    return { configured: false, attempts: [] };
  }
  const query = type ? `?type=${encodeURIComponent(type)}` : "";
  const data = await fetchJson<{ configured: boolean; attempts?: AttemptSummary[] }>(
    `/api/study/attempts${query}`,
    signal ? { signal } : undefined,
  );
  return {
    configured: Boolean(data.configured),
    attempts: data.attempts ?? [],
  };
}

export async function loadStudyOverview(): Promise<StudyOverview> {
  if (!isRemoteStorageAvailable()) {
    return { configured: false, activeSession: null, attempts: [], mistakes: [] };
  }
  const data = await fetchJson<StudyOverview>("/api/study/sync");
  return {
    configured: Boolean(data.configured),
    activeSession: data.activeSession ?? null,
    attempts: data.attempts ?? [],
    mistakes: data.mistakes ?? [],
  };
}

export async function deleteAttempt(id: string): Promise<void> {
  if (!isRemoteStorageAvailable()) return;
  await fetchJson(`/api/study/attempts/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export async function listMistakes(): Promise<MistakeItem[]> {
  const overview = await loadStudyOverview();
  return overview.mistakes;
}

export async function saveMistakes(
  mistakes: MistakeItem[],
  mode: "merge" | "exact" = "merge",
): Promise<void> {
  if (!isRemoteStorageAvailable() || mistakes.length === 0) return;
  await fetchJson("/api/study/mistakes", {
    method: "POST",
    body: JSON.stringify({ mistakes, mode }),
  });
}

export async function deleteMistake(id: string): Promise<void> {
  if (!isRemoteStorageAvailable()) return;
  await fetchJson(`/api/study/mistakes/${encodeURIComponent(id)}`, { method: "DELETE" });
}

/* ---------------------------------------------------------------------------
 * Safe Lossless Backup Export & Transactional Restore
 * ------------------------------------------------------------------------- */

function readLocalPrefs(): LearningBackupV1["prefs"] {
  try {
    const raw = typeof window !== "undefined" ? window.localStorage.getItem(PREFS_KEY) : null;
    if (raw) return JSON.parse(raw);
  } catch {
    /* ignore */
  }
  return undefined;
}

/**
 * Exports ALL historical attempts, ALL mistakes (no row cap), and active session from Neon.
 * Fails loudly on network/server errors instead of silently producing an empty 0-record backup!
 */
export async function exportLearningData(fallbackSession?: Session | null): Promise<LearningBackupV1> {
  if (!isRemoteStorageAvailable()) {
    throw new Error("当前不在浏览器网络环境，无法从 Neon 导出完整备份。");
  }

  const data = await fetchJson<{
    configured: boolean;
    activeSession: CloudActiveSession | Session | null;
    attempts: ExamAttempt[];
    mistakes: MistakeItem[];
    exportedAt?: number;
  }>("/api/study/backup");

  if (!data.configured) {
    throw new Error("云端 Neon 数据库未配置，无法导出完整学习数据。");
  }

  return {
    schemaVersion: 1,
    exportedAt: data.exportedAt ?? Date.now(),
    prefs: readLocalPrefs(),
    activeSession: data.activeSession ?? (fallbackSession ? toCloudActiveSession(fallbackSession) : null),
    history: data.attempts,
    mistakes: data.mistakes,
  };
}

/**
 * Explicit offline emergency export ONLY for backing up the current in-memory draft
 * or failed submission when Neon is temporarily unreachable.
 */
export function buildEmergencyDraftBackup(
  session: Session | null,
  pendingAttempt?: ExamAttempt | null,
): LearningBackupV1 {
  return {
    schemaVersion: 1,
    exportedAt: Date.now(),
    prefs: readLocalPrefs(),
    activeSession: session ? toCloudActiveSession(session) : null,
    history: pendingAttempt ? [stripAttemptForCloud(pendingAttempt)] : [],
    mistakes: [],
  };
}

export function validateBackupPayload(raw: unknown): LearningBackupV1 {
  if (!raw || typeof raw !== "object") {
    throw new Error("备份文件格式无效：根节点必须是 JSON 对象。");
  }
  const obj = raw as Record<string, unknown>;
  if (obj.schemaVersion !== 1) {
    throw new Error(`不支持的备份版本：${String(obj.schemaVersion ?? "未知")}。`);
  }
  if (!Array.isArray(obj.history) || !Array.isArray(obj.mistakes)) {
    throw new Error("备份文件缺少 history 或 mistakes 字段。");
  }
  return {
    schemaVersion: 1,
    exportedAt: typeof obj.exportedAt === "number" ? obj.exportedAt : Date.now(),
    prefs: obj.prefs && typeof obj.prefs === "object" ? (obj.prefs as LearningBackupV1["prefs"]) : undefined,
    activeSession:
      obj.activeSession && typeof obj.activeSession === "object" ? (obj.activeSession as Session) : null,
    history: obj.history as ExamAttempt[],
    mistakes: obj.mistakes as MistakeItem[],
  };
}

export type ImportSummary = {
  attemptsImported: number;
  mistakesImported: number;
  restoredSession: boolean;
};

export async function importLearningData(
  jsonText: string,
  mode: "merge" | "replace" = "merge",
): Promise<ImportSummary> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error("无法解析 JSON 文件，请确认选择的是正确的导出备份文件。");
  }

  const backup = validateBackupPayload(parsed);

  const summary = await fetchJson<ImportSummary>("/api/study/import", {
    method: "POST",
    body: JSON.stringify({
      mode,
      activeSession: backup.activeSession,
      history: backup.history.map(stripAttemptForCloud),
      mistakes: backup.mistakes,
    }),
  });

  if (backup.prefs && typeof window !== "undefined") {
    try {
      window.localStorage.setItem(PREFS_KEY, JSON.stringify(backup.prefs));
    } catch {
      /* ignore */
    }
  }

  return summary;
}

export function triggerBackupDownload(backup: LearningBackupV1, prefix = "ielts-learning-backup"): void {
  const blob = new Blob([JSON.stringify(backup, null, 2)], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const date = new Date(backup.exportedAt);
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, "0");
  const dd = String(date.getDate()).padStart(2, "0");
  const a = document.createElement("a");
  a.href = url;
  a.download = `${prefix}-${yyyy}-${mm}-${dd}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
