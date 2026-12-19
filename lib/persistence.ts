"use client";

import type { AttemptReviewState, ExamAttempt, MistakeItem } from "./analytics";
import type { Session } from "./store";

export type LearningBackupV1 = {
  schemaVersion: 1;
  exportedAt: number;
  prefs?: {
    contrast?: string;
    textSize?: string;
    splitRatio?: number;
  };
  activeSession: Session | null;
  history: ExamAttempt[];
  mistakes: MistakeItem[];
};

export type StudyOverview = {
  configured: boolean;
  activeSession: Session | null;
  attempts: ExamAttempt[];
  mistakes: MistakeItem[];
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
 * Active session persistence (Neon PostgreSQL)
 * ------------------------------------------------------------------------- */

export async function saveActiveSession(session: Session | null, keepalive = false): Promise<void> {
  if (!isRemoteStorageAvailable()) return;
  if (session === null) {
    await fetchJson("/api/study/session", { method: "DELETE", keepalive });
    return;
  }
  const body = JSON.stringify({ session });
  // keepalive requests are capped at 64 KiB in browsers; only enable when safely under limit.
  const useKeepalive = keepalive && body.length < 56_000;
  await fetchJson("/api/study/session", {
    method: "PUT",
    body,
    keepalive: useKeepalive,
  });
}

export async function loadActiveSession(): Promise<Session | null> {
  if (!isRemoteStorageAvailable()) return null;
  const data = await fetchJson<{ configured: boolean; session: Session | null }>("/api/study/session");
  return data.session ?? null;
}

/* ---------------------------------------------------------------------------
 * Overview, Attempts & Mistakes (Neon PostgreSQL)
 * ------------------------------------------------------------------------- */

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

export async function saveAttempt(attempt: ExamAttempt): Promise<void> {
  if (!isRemoteStorageAvailable()) return;
  await fetchJson("/api/study/attempts", {
    method: "POST",
    body: JSON.stringify({ attempts: [stripAttemptForCloud(attempt)] }),
  });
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
 * Export & Restore personal learning data
 * ------------------------------------------------------------------------- */

export async function exportLearningData(fallbackSession?: Session | null): Promise<LearningBackupV1> {
  const overview = await loadStudyOverview().catch(() => ({
    configured: false,
    activeSession: fallbackSession ?? null,
    attempts: [] as ExamAttempt[],
    mistakes: [] as MistakeItem[],
  }));

  let prefs: LearningBackupV1["prefs"];
  try {
    const raw = typeof window !== "undefined" ? window.localStorage.getItem(PREFS_KEY) : null;
    if (raw) prefs = JSON.parse(raw);
  } catch {
    /* ignore */
  }

  return {
    schemaVersion: 1,
    exportedAt: Date.now(),
    prefs,
    activeSession: overview.activeSession ?? fallbackSession ?? null,
    history: overview.attempts,
    mistakes: overview.mistakes,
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

export function triggerBackupDownload(backup: LearningBackupV1): void {
  const blob = new Blob([JSON.stringify(backup, null, 2)], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const date = new Date(backup.exportedAt);
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, "0");
  const dd = String(date.getDate()).padStart(2, "0");
  const a = document.createElement("a");
  a.href = url;
  a.download = `ielts-learning-backup-${yyyy}-${mm}-${dd}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
