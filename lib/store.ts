"use client";

import { create } from "zustand";
import type { ExamAttempt } from "./analytics";
import {
  isLocalDraftSupported,
  localLoadActiveDraft,
  localLoadPendingSubmit,
  localSaveActiveDraft,
  localSavePendingSubmit,
} from "./localDraft";
import {
  deleteActiveSessionCloud,
  hydrateCloudActiveSession,
  isRemoteStorageAvailable,
  loadActiveSessionCloud,
  saveActiveSessionCloud,
  submitAttemptCloud,
} from "./persistence";
import { groupQuestionNumbers, type AnswerKey, type Test } from "./schema";
import { score, type ResponseMap, type ScoreReport } from "./scoring";
import { addHighlight, type Annotation, type Area, type Note } from "./words";

export type Contrast = "bw" | "wb" | "yb";
export type TextSize = "regular" | "large" | "xlarge";

export type Phase = "idle" | "running" | "finished";

export type PartSessionState = {
  /** Parts already completed & locked in this multi-part test session (sorted ascending, unique). */
  completedParts: number[];
  /**
   * "working": currently answering `session.activePart` (showing only that part).
   * "hub": between parts — showing progress, immediate review for completed parts, and next-part picker.
   */
  stage: "working" | "hub";
  /** Most recently completed part number (highlighted on the hub screen). */
  lastCompletedPart?: number;
  /** Route to return to if the learner exits or abandons the part-by-part test. */
  returnTo: string;
};

export type Session = {
  paperId?: string;
  /** Fixed attempt ID generated at start() for idempotent submit and version-guarded autosave. */
  attemptId?: string;
  /** Monotonically increasing revision counter preventing stale/out-of-order overwrites. */
  version?: number;
  test: Test;
  key: AnswerKey;
  /** Reading and final review use a deadline. Listening follows the recording. */
  endsAt: number | null;
  /** Last known remaining milliseconds for timed exams, so closing and reopening a tab can resume cleanly. */
  remainingMs?: number | null;
  /** True when a timed exam was recovered after closing the tab and needs endsAt restored before ticking. */
  paused?: boolean;
  /** Epoch ms when the session started. */
  startedAt?: number;
  /** Epoch ms when the session was last updated/saved. */
  updatedAt?: number;
  /** Accumulated active time (ms) spent on each part/passage. */
  partTimeMs?: Record<number, number>;
  /** Present when taking a full test one part at a time so all parts combine into ONE complete attempt. */
  partSession?: PartSessionState;
  practice?: {
    returnTo: string;
    mode?: "question" | "redo";
    sourceAttemptId?: string;
  };
  responses: ResponseMap;
  flagged: number[];
  highlights: Annotation[];
  notes: Note[];
  activePart: number;
  activeQuestion: number;
  position: number;
  durations: number[];
  endedBy?: "manual" | "time";
  /** Which listening part is currently playing; -1 once audio has finished. */
  audioPart: number;
  volume: number;
};

type State = {
  /**
   * False until stored preferences and any interrupted session have been read
   * back. Screens must not act on `phase` before this flips, or a mid-test
   * refresh redirects home before the session is recovered.
   */
  hydrated: boolean;
  phase: Phase;
  session: Session | null;
  report: ScoreReport | null;
  /** How the test ended — shown on the results page. */
  endedBy: "time" | "manual" | null;
  /** Non-null when autosave (local or cloud) fails. Never masks submitError. */
  storageError: string | null;
  /** Non-null when another device started a different exam and cloud autosave paused to avoid clobbering it. */
  sessionConflict: string | null;
  /** Non-null when transactional exam submission failed and needs retry. */
  submitError: string | null;
  /** True while POST /api/study/submit is in flight. */
  submitting: boolean;
  /** Attempt persisted locally awaiting successful transactional upload to Neon. */
  pendingSubmission: ExamAttempt | null;
  lastSavedAt: number | null;
  contrast: Contrast;
  textSize: TextSize;
  splitRatio: number;

  start: (
    test: Test,
    key: AnswerKey,
    practice?: Session["practice"],
    durations?: number[],
    volume?: number,
    paperId?: string,
  ) => void;
  startPartTest: (
    test: Test,
    key: AnswerKey,
    partNumber: number,
    returnTo: string,
    volume?: number,
    paperId?: string,
  ) => void;
  selectPartToWork: (partNumber: number) => boolean;
  completeCurrentPart: () => "combined" | "checkpoint" | "noop";
  convertToPartSession: (lockParts: number[], returnTo?: string) => "combined" | "checkpoint" | "noop";
  openPartHub: () => void;
  answer: (n: number, value: string | string[] | undefined) => void;
  toggleFlag: (n: number) => void;
  navigate: (part: number, question?: number) => void;
  checkpoint: (part: number, position: number) => void;
  advanceAudio: (part: number) => void;
  setVolume: (v: number) => void;
  recordPartTime: (part: number, deltaMs: number) => void;
  syncRemainingTime: (flushImmediate?: boolean, syncCloud?: boolean) => void;
  resumeSavedSession: () => boolean;
  openAttemptReview: (attempt: ExamAttempt) => boolean;

  addHighlightRange: (area: Area, start: number, end: number) => void;
  clearAnnotations: (area: Area, start?: number, end?: number) => void;
  addNoteRange: (area: Area, start: number, end: number) => string;
  editNote: (id: string, text: string) => void;
  dropNote: (id: string) => void;

  setContrast: (c: Contrast) => void;
  setTextSize: (t: TextSize) => void;
  setSplitRatio: (r: number) => void;
  dismissStorageError: () => void;
  retrySaveSession: () => Promise<boolean>;
  forceTakeoverCloudSession: () => Promise<boolean>;
  retrySubmit: () => Promise<boolean>;

  submit: (reason: "time" | "manual") => void;
  reset: () => void;
};

const PREFS_KEY = "ielts.prefs";
const SESSION_KEY = "ielts.session";
const PENDING_SUBMIT_KEY = "ielts.pending_submit";

const LOCAL_DRAFT_DEBOUNCE_MS = 150;
const CLOUD_AUTOSAVE_DEBOUNCE_MS = 5000;

type Prefs = { contrast: Contrast; textSize: TextSize; splitRatio: number };

function generateAttemptId(now: number): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `attempt-${crypto.randomUUID()}`;
  }
  return `attempt-${now}-${Math.random().toString(36).slice(2, 10)}`;
}

function loadPrefs(): Prefs {
  const fallback: Prefs = { contrast: "bw", textSize: "regular", splitRatio: 0.5 };
  if (typeof window === "undefined") return fallback;
  try {
    const raw = window.localStorage.getItem(PREFS_KEY);
    return raw ? { ...fallback, ...JSON.parse(raw) } : fallback;
  } catch {
    return fallback;
  }
}

function savePrefs(p: Prefs): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(PREFS_KEY, JSON.stringify(p));
  } catch {
    /* storage disabled — preferences just won't persist */
  }
}

function savePendingSubmitMirror(attempt: ExamAttempt | null): void {
  if (typeof window !== "undefined") {
    try {
      if (attempt === null) window.localStorage.removeItem(PENDING_SUBMIT_KEY);
      else window.localStorage.setItem(PENDING_SUBMIT_KEY, JSON.stringify(attempt));
    } catch {
      /* ignore localStorage quota errors; IndexedDB still holds it */
    }
  }
  if (isLocalDraftSupported()) {
    void localSavePendingSubmit(attempt).catch(() => {});
  }
}

function loadPendingSubmitSync(): ExamAttempt | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(PENDING_SUBMIT_KEY);
    return raw ? (JSON.parse(raw) as ExamAttempt) : null;
  } catch {
    return null;
  }
}

function normaliseSession(parsed: Session): Session {
  const next: Session = { ...parsed };
  next.position ??= 0;
  if (
    !next.durations &&
    next.test.type === "listening" &&
    next.audioPart > 0 &&
    !next.practice &&
    !next.partSession
  ) {
    next.endsAt = null;
    const tracks = next.test.audio ?? [];
    next.durations = tracks.map(() => Math.max(0, next.test.durationSeconds - 120) / tracks.length);
  }
  next.durations ??= [];
  if (next.partSession) {
    const validParts = new Set(next.test.parts.map((p) => p.part));
    const completedParts = Array.from(
      new Set((next.partSession.completedParts ?? []).filter((p) => validParts.has(p))),
    ).sort((a, b) => a - b);
    next.partSession = {
      completedParts,
      stage: next.partSession.stage === "hub" ? "hub" : "working",
      lastCompletedPart:
        next.partSession.lastCompletedPart && validParts.has(next.partSession.lastCompletedPart)
          ? next.partSession.lastCompletedPart
          : undefined,
      returnTo: next.partSession.returnTo || `/setup/${next.test.type}`,
    };
  }
  const activePartObj = next.test.parts.find((p) => p.part === next.activePart) ?? next.test.parts[0];
  next.activePart = activePartObj?.part ?? 1;
  next.activeQuestion ??= activePartObj ? groupQuestionNumbers(activePartObj.groups[0])[0] : 1;
  next.notes = (next.notes ?? []).filter((n) => n.area);
  next.highlights = (next.highlights ?? []).filter((a) => a.area);
  next.flagged ??= [];
  next.responses ??= {};
  next.partTimeMs ??= {};
  next.startedAt ??= next.updatedAt ?? Date.now();
  next.attemptId ??= generateAttemptId(next.startedAt);
  next.version = typeof next.version === "number" && next.version >= 1 ? next.version : 1;
  return next;
}

/* ---------------------------------------------------------------------------
 * High-frequency local IndexedDB draft cache + low-frequency versioned Neon sync
 * ------------------------------------------------------------------------- */

let localDraftTimer: number | null = null;
let pendingLocalDraft: Session | null | undefined = undefined;

let cloudSaveTimer: number | null = null;
let pendingCloudSave: { session: Session; forceReplace: boolean; keepalive: boolean } | null = null;
let cloudPausedDueToConflict = false;

function cancelAllAutosaves(): void {
  if (typeof window !== "undefined") {
    if (localDraftTimer !== null) {
      window.clearTimeout(localDraftTimer);
      localDraftTimer = null;
    }
    if (cloudSaveTimer !== null) {
      window.clearTimeout(cloudSaveTimer);
      cloudSaveTimer = null;
    }
  }
  pendingLocalDraft = undefined;
  pendingCloudSave = null;
}

function flushLocalDraft(session: Session | null): Promise<boolean> {
  if (!isLocalDraftSupported()) return Promise.resolve(true);
  return localSaveActiveDraft(session)
    .then(() => true)
    .catch((err: unknown) => {
      const reason = err instanceof Error ? err.message : "本地缓存写入失败";
      useTestStore.setState({
        storageError: `本地容灾缓存写入失败（${reason}），请保持网络连接或及时导出进度。`,
      });
      return false;
    });
}

function scheduleLocalDraftSave(session: Session | null, immediate = false): void {
  if (!isLocalDraftSupported()) return;
  pendingLocalDraft = session;
  if (immediate) {
    if (localDraftTimer !== null) {
      window.clearTimeout(localDraftTimer);
      localDraftTimer = null;
    }
    const target = pendingLocalDraft;
    pendingLocalDraft = undefined;
    void flushLocalDraft(target);
    return;
  }
  if (localDraftTimer !== null) return;
  localDraftTimer = window.setTimeout(() => {
    localDraftTimer = null;
    const target = pendingLocalDraft;
    pendingLocalDraft = undefined;
    if (target !== undefined) void flushLocalDraft(target);
  }, LOCAL_DRAFT_DEBOUNCE_MS);
}

function flushCloudSession(
  session: Session,
  options?: { forceReplace?: boolean; keepalive?: boolean },
): Promise<boolean> {
  if (!isRemoteStorageAvailable()) return Promise.resolve(true);
  if (cloudPausedDueToConflict && !options?.forceReplace) return Promise.resolve(false);

  // Never send autosave for a session that is already finished in store.
  const live = useTestStore.getState();
  if (live.phase !== "running" && live.session?.attemptId === session.attemptId) {
    return Promise.resolve(true);
  }

  return saveActiveSessionCloud(session, options)
    .then((res) => {
      if (res.conflict) {
        cloudPausedDueToConflict = true;
        useTestStore.setState({
          sessionConflict:
            res.error ?? "检测到另一台设备或标签页开启了新考试，已暂停云端自动保存以防互相覆盖（本地草稿仍持续保存）。",
        });
        return false;
      }
      if (res.alreadySubmitted) {
        return true;
      }
      if (options?.forceReplace) {
        cloudPausedDueToConflict = false;
      }
      useTestStore.setState({
        storageError: null,
        sessionConflict: options?.forceReplace ? null : useTestStore.getState().sessionConflict,
        lastSavedAt: Date.now(),
      });
      return true;
    })
    .catch((err: unknown) => {
      const reason = err instanceof Error ? err.message : "网络连接中断";
      useTestStore.setState({
        storageError: `云端自动保存失败（${reason}），当前进度已安全保存在本地缓存中，恢复网络后将自动同步。`,
      });
      return false;
    });
}

function scheduleCloudSessionSave(
  session: Session,
  options?: { immediate?: boolean; forceReplace?: boolean; keepalive?: boolean },
): void {
  if (!isRemoteStorageAvailable()) return;
  if (cloudPausedDueToConflict && !options?.forceReplace) return;

  pendingCloudSave = {
    session,
    forceReplace: Boolean(options?.forceReplace || pendingCloudSave?.forceReplace),
    keepalive: Boolean(options?.keepalive),
  };

  if (options?.immediate) {
    if (cloudSaveTimer !== null) {
      window.clearTimeout(cloudSaveTimer);
      cloudSaveTimer = null;
    }
    const target = pendingCloudSave;
    pendingCloudSave = null;
    if (target) {
      void flushCloudSession(target.session, {
        forceReplace: target.forceReplace,
        keepalive: target.keepalive,
      });
    }
    return;
  }

  if (cloudSaveTimer !== null) return;
  cloudSaveTimer = window.setTimeout(() => {
    cloudSaveTimer = null;
    const target = pendingCloudSave;
    pendingCloudSave = null;
    if (target) {
      void flushCloudSession(target.session, {
        forceReplace: target.forceReplace,
        keepalive: target.keepalive,
      });
    }
  }, CLOUD_AUTOSAVE_DEBOUNCE_MS);
}

/**
 * Persists the active session across three tiers:
 * 1. sessionStorage (synchronous, same-tab refresh & unit tests)
 * 2. IndexedDB local draft cache (150ms debounce, offline/crash safety)
 * 3. Neon lightweight versioned cloud state (5s debounce, cross-device resume)
 */
function saveSession(
  session: Session | null,
  options?: {
    immediateLocal?: boolean;
    immediateCloud?: boolean;
    skipCloud?: boolean;
    forceReplace?: boolean;
    keepalive?: boolean;
  },
): void {
  if (typeof window === "undefined") return;
  let syncFailed = false;
  try {
    if (session === null) {
      window.sessionStorage.removeItem(SESSION_KEY);
    } else {
      window.sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
    }
  } catch {
    syncFailed = true;
  }

  if (isLocalDraftSupported()) {
    scheduleLocalDraftSave(session, Boolean(options?.immediateLocal || options?.immediateCloud));
  } else if (syncFailed) {
    useTestStore.setState({
      storageError: "浏览器本地存储已满或被禁用，当前答题进度可能无法保存。",
    });
  }

  if (!options?.skipCloud && session !== null && isRemoteStorageAvailable()) {
    scheduleCloudSessionSave(session, {
      immediate: options?.immediateCloud,
      forceReplace: options?.forceReplace,
      keepalive: options?.keepalive,
    });
  }
}

export function loadStoredSession(): Session | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    return normaliseSession(JSON.parse(raw) as Session);
  } catch {
    return null;
  }
}

function computeRemainingMs(session: Session): number | null {
  if (session.endsAt === null) return session.remainingMs ?? null;
  return Math.max(0, session.endsAt - Date.now());
}

/** Mutates the session in place, increments its revision version, and persists cleanly. */
function withSession(
  state: State,
  update: (s: Session) => Session,
  options?: { immediateCloud?: boolean; allowWhileFinished?: boolean },
): Partial<State> {
  if (!state.session) return {};
  if (!options?.allowWhileFinished && state.phase !== "running") return {};
  if (state.phase === "running" && state.session.endsAt !== null && Date.now() >= state.session.endsAt) {
    return {};
  }
  const updated = update(state.session);
  const now = Date.now();
  const next: Session = {
    ...updated,
    version: (state.session.version ?? 1) + 1,
    updatedAt: now,
    remainingMs: updated.endsAt !== null ? Math.max(0, updated.endsAt - now) : updated.remainingMs ?? null,
  };
  saveSession(next, {
    immediateCloud: options?.immediateCloud,
    skipCloud: state.phase === "finished",
  });
  return { session: next, lastSavedAt: now };
}

function buildExamAttempt(session: Session, report: ScoreReport, reason: "manual" | "time"): ExamAttempt {
  const finishedAt = Date.now();
  const startedAt = session.startedAt ?? finishedAt;
  const partTimeMs = session.partTimeMs ?? {};
  const parts = report.parts.map((p) => ({
    ...p,
    timeSeconds: Math.round((partTimeMs[p.part] ?? 0) / 1000),
  }));
  const trackedSeconds = parts.reduce((sum, p) => sum + p.timeSeconds, 0);
  const wallSeconds = Math.max(0, Math.round((finishedAt - startedAt) / 1000));
  const totalTimeSeconds = trackedSeconds > 0 ? trackedSeconds : wallSeconds;
  const id = session.attemptId ?? generateAttemptId(startedAt);

  return {
    id,
    paperId: session.paperId,
    title: session.test.title,
    type: session.test.type,
    startedAt,
    finishedAt,
    endedBy: reason,
    isPractice: Boolean(session.practice && session.practice.mode !== "redo"),
    isRedo: session.practice?.mode === "redo",
    raw: report.raw,
    total: report.total,
    band: report.band,
    totalTimeSeconds,
    parts,
    questions: report.questions,
    reviewState: {
      responses: session.responses,
      highlights: session.highlights,
      notes: session.notes,
      flagged: session.flagged,
      partTimeMs: session.partTimeMs,
    },
    snapshot: {
      test: session.test,
      key: session.key,
      responses: session.responses,
      highlights: session.highlights,
      notes: session.notes,
      flagged: session.flagged,
      partTimeMs: session.partTimeMs,
    },
  };
}

async function performTransactionalSubmit(attempt: ExamAttempt): Promise<boolean> {
  if (!isRemoteStorageAvailable()) {
    return true;
  }
  useTestStore.setState({ submitting: true });
  try {
    await submitAttemptCloud(attempt);
    savePendingSubmitMirror(null);
    if (isLocalDraftSupported()) {
      void localSaveActiveDraft(null).catch(() => {});
    }
    useTestStore.setState({
      submitting: false,
      submitError: null,
      pendingSubmission: null,
      lastSavedAt: Date.now(),
    });
    return true;
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "网络连接异常";
    useTestStore.setState({
      submitting: false,
      submitError: `交卷成绩尚未同步到云端（${msg}）。成绩已暂存在本机，请点击「重试交卷」或先导出备份。`,
      pendingSubmission: attempt,
    });
    return false;
  }
}

export const useTestStore = create<State>((set, get) => ({
  hydrated: false,
  phase: "idle",
  session: null,
  report: null,
  endedBy: null,
  storageError: null,
  sessionConflict: null,
  submitError: null,
  submitting: false,
  pendingSubmission: null,
  lastSavedAt: null,
  contrast: "bw",
  textSize: "regular",
  splitRatio: 0.5,

  start: (test, key, practice, durations = [], volume = 0.8, paperId) => {
    cancelAllAutosaves();
    cloudPausedDueToConflict = false;
    const now = Date.now();
    const attemptId = generateAttemptId(now);
    const endsAt = practice || test.type === "listening" ? null : now + test.durationSeconds * 1000;
    const session: Session = {
      paperId,
      attemptId,
      version: 1,
      test,
      key,
      endsAt,
      remainingMs: endsAt !== null ? Math.max(0, endsAt - now) : null,
      startedAt: now,
      updatedAt: now,
      partTimeMs: {},
      practice,
      responses: {},
      flagged: [],
      highlights: [],
      notes: [],
      activePart: test.parts[0]?.part ?? 1,
      audioPart: test.type === "listening" ? (test.audio?.[0]?.part ?? -1) : -1,
      volume,
      activeQuestion: groupQuestionNumbers(test.parts[0].groups[0])[0],
      durations,
      position: 0,
    };
    saveSession(session, { immediateLocal: true, immediateCloud: true, forceReplace: true });
    set({
      phase: "running",
      session,
      report: null,
      endedBy: null,
      storageError: null,
      sessionConflict: null,
      lastSavedAt: now,
    });
  },

  startPartTest: (test, key, partNumber, returnTo, volume = 0.8, paperId) => {
    cancelAllAutosaves();
    cloudPausedDueToConflict = false;
    const now = Date.now();
    const attemptId = generateAttemptId(now);
    const targetPart = test.parts.find((p) => p.part === partNumber) ?? test.parts[0];
    const firstQ = groupQuestionNumbers(targetPart.groups[0])[0];
    const session: Session = {
      paperId,
      attemptId,
      version: 1,
      test,
      key,
      endsAt: null,
      remainingMs: null,
      startedAt: now,
      updatedAt: now,
      partTimeMs: {},
      partSession: {
        completedParts: [],
        stage: "working",
        returnTo,
      },
      responses: {},
      flagged: [],
      highlights: [],
      notes: [],
      activePart: targetPart.part,
      audioPart: -1,
      volume,
      activeQuestion: firstQ,
      durations: [],
      position: 0,
    };
    saveSession(session, { immediateLocal: true, immediateCloud: true, forceReplace: true });
    set({
      phase: "running",
      session,
      report: null,
      endedBy: null,
      storageError: null,
      sessionConflict: null,
      lastSavedAt: now,
    });
  },

  selectPartToWork: (partNumber) => {
    const { session, phase } = get();
    if (!session || phase !== "running" || !session.partSession) return false;
    const targetPart = session.test.parts.find((p) => p.part === partNumber);
    if (!targetPart) return false;
    if (session.partSession.completedParts.includes(partNumber)) return false;
    const firstQ = groupQuestionNumbers(targetPart.groups[0])[0];
    set((state) =>
      withSession(
        state,
        (s) => ({
          ...s,
          activePart: partNumber,
          activeQuestion: firstQ,
          partSession: s.partSession
            ? {
                ...s.partSession,
                stage: "working",
              }
            : undefined,
        }),
        { immediateCloud: true },
      ),
    );
    return true;
  },

  completeCurrentPart: () => {
    const { session, phase } = get();
    if (!session || phase !== "running" || !session.partSession) return "noop";
    if (session.partSession.stage !== "working") return "noop";
    const completedParts = Array.from(
      new Set([...session.partSession.completedParts, session.activePart]),
    ).sort((a, b) => a - b);
    const allDone = session.test.parts.every((p) => completedParts.includes(p.part));

    if (allDone) {
      set((state) =>
        withSession(state, (s) => ({
          ...s,
          partSession: s.partSession
            ? {
                ...s.partSession,
                completedParts,
                stage: "hub",
                lastCompletedPart: s.activePart,
              }
            : undefined,
        })),
      );
      get().submit("manual");
      return "combined";
    }

    set((state) =>
      withSession(
        state,
        (s) => ({
          ...s,
          partSession: s.partSession
            ? {
                ...s.partSession,
                completedParts,
                stage: "hub",
                lastCompletedPart: s.activePart,
              }
            : undefined,
        }),
        { immediateCloud: true },
      ),
    );
    return "checkpoint";
  },

  convertToPartSession: (lockParts, returnTo) => {
    const { session, phase } = get();
    if (!session || phase !== "running" || session.endedBy || session.practice) return "noop";
    const validParts = new Set(session.test.parts.map((p) => p.part));
    const existingCompleted = session.partSession?.completedParts ?? [];
    const completedParts = Array.from(
      new Set([...existingCompleted, ...lockParts].filter((p) => validParts.has(p))),
    ).sort((a, b) => a - b);
    if (completedParts.length === 0) return "noop";

    const allDone = session.test.parts.every((p) => completedParts.includes(p.part));
    const lastCompletedPart = completedParts[completedParts.length - 1];
    const resolvedReturnTo =
      returnTo || session.partSession?.returnTo || `/setup/${session.test.type}`;

    if (allDone) {
      set((state) =>
        withSession(state, (s) => ({
          ...s,
          endsAt: null,
          remainingMs: null,
          paused: false,
          audioPart: -1,
          partSession: {
            completedParts,
            stage: "hub",
            lastCompletedPart,
            returnTo: resolvedReturnTo,
          },
        })),
      );
      get().submit("manual");
      return "combined";
    }

    set((state) =>
      withSession(
        state,
        (s) => ({
          ...s,
          endsAt: null,
          remainingMs: null,
          paused: false,
          audioPart: -1,
          partSession: {
            completedParts,
            stage: "hub",
            lastCompletedPart,
            returnTo: resolvedReturnTo,
          },
        }),
        { immediateCloud: true },
      ),
    );
    return "checkpoint";
  },

  openPartHub: () => {
    set((state) => {
      if (!state.session?.partSession || state.phase !== "running") return {};
      return withSession(
        state,
        (s) => ({
          ...s,
          partSession: s.partSession ? { ...s.partSession, stage: "hub" } : undefined,
        }),
        { immediateCloud: true },
      );
    });
  },

  answer: (n, value) =>
    set((state) =>
      withSession(state, (s) => {
        if (s.partSession) {
          const owner = s.test.parts.find((p) =>
            p.groups.some((g) => groupQuestionNumbers(g).includes(n)),
          );
          if (owner && s.partSession.completedParts.includes(owner.part)) {
            return s;
          }
        }
        return {
          ...s,
          responses: { ...s.responses, [n]: value },
        };
      }),
    ),

  toggleFlag: (n) =>
    set((state) =>
      withSession(state, (s) => ({
        ...s,
        flagged: s.flagged.includes(n)
          ? s.flagged.filter((x) => x !== n)
          : [...s.flagged, n].sort((a, b) => a - b),
      })),
    ),

  navigate: (part, question) =>
    set((state) =>
      withSession(
        state,
        (s) => {
          const target = s.test.parts.find((p) => p.part === part);
          if (!target) return s;
          return {
            ...s,
            activePart: part,
            activeQuestion: question ?? groupQuestionNumbers(target.groups[0])[0],
          };
        },
        { allowWhileFinished: true },
      ),
    ),

  checkpoint: (part, position) =>
    set((state) => withSession(state, (s) => (s.audioPart === part ? { ...s, position } : s))),

  advanceAudio: (part) =>
    set((state) =>
      withSession(
        state,
        (s) => {
          if (s.audioPart !== part || part < 0) return s;
          const tracks = s.test.audio ?? [];
          const next = tracks[tracks.findIndex((t) => t.part === part) + 1];
          if (!next) {
            return {
              ...s,
              audioPart: -1,
              position: 0,
              endsAt: Date.now() + 120_000,
              remainingMs: 120_000,
            };
          }
          const target = s.test.parts.find((p) => p.part === next.part);
          if (!target) return { ...s, audioPart: next.part, position: 0 };
          return {
            ...s,
            activePart: next.part,
            activeQuestion: groupQuestionNumbers(target.groups[0])[0],
            audioPart: next.part,
            position: 0,
          };
        },
        { immediateCloud: true },
      ),
    ),

  setVolume: (volume) => set((state) => withSession(state, (s) => ({ ...s, volume }))),

  recordPartTime: (part, deltaMs) =>
    set((state) => {
      if (!state.session || state.phase !== "running" || deltaMs <= 0) return {};
      const prev = state.session.partTimeMs?.[part] ?? 0;
      const next: Session = {
        ...state.session,
        partTimeMs: { ...(state.session.partTimeMs ?? {}), [part]: prev + deltaMs },
        remainingMs: computeRemainingMs(state.session),
        updatedAt: Date.now(),
      };
      return { session: next };
    }),

  syncRemainingTime: (flushImmediate = false, syncCloud = false) => {
    const { session, phase } = get();
    if (!session || phase !== "running") return;
    const now = Date.now();
    const next: Session = {
      ...session,
      version: (session.version ?? 1) + 1,
      remainingMs: computeRemainingMs(session),
      updatedAt: now,
    };
    saveSession(next, {
      immediateLocal: flushImmediate,
      immediateCloud: flushImmediate,
      skipCloud: !flushImmediate && !syncCloud,
      keepalive: flushImmediate,
    });
    set({ session: next, lastSavedAt: now });
  },

  resumeSavedSession: () => {
    const { session } = get();
    if (!session || session.endedBy) return false;
    cloudPausedDueToConflict = false;
    const now = Date.now();
    let endsAt = session.endsAt;
    if (session.remainingMs != null && session.remainingMs > 0) {
      if (endsAt === null || endsAt <= now) {
        endsAt = now + session.remainingMs;
      } else if (session.updatedAt && now - session.updatedAt > 15_000) {
        endsAt = now + session.remainingMs;
      }
    }
    const resumed: Session = {
      ...session,
      version: (session.version ?? 1) + 1,
      endsAt,
      paused: false,
      remainingMs: endsAt !== null ? Math.max(0, endsAt - now) : session.remainingMs ?? null,
      updatedAt: now,
    };
    saveSession(resumed, { immediateLocal: true, immediateCloud: true, forceReplace: true });
    set({
      phase: "running",
      session: resumed,
      report: null,
      endedBy: null,
      sessionConflict: null,
      lastSavedAt: now,
    });
    return true;
  },

  openAttemptReview: (attempt) => {
    if (!attempt.snapshot) return false;
    const snap = attempt.snapshot;
    const firstPart = snap.test.parts[0]?.part ?? 1;
    const firstQ = snap.test.parts[0] ? groupQuestionNumbers(snap.test.parts[0].groups[0])[0] : 1;
    const reviewSession: Session = {
      paperId: attempt.paperId,
      attemptId: attempt.id,
      version: 1,
      test: snap.test,
      key: snap.key,
      endsAt: null,
      remainingMs: 0,
      startedAt: attempt.startedAt,
      updatedAt: attempt.finishedAt,
      partTimeMs: snap.partTimeMs,
      practice: attempt.isRedo
        ? { returnTo: "/history", mode: "redo" }
        : attempt.isPractice
          ? { returnTo: "/history", mode: "question" }
          : undefined,
      responses: snap.responses,
      flagged: snap.flagged,
      highlights: snap.highlights,
      notes: snap.notes,
      activePart: firstPart,
      activeQuestion: firstQ,
      position: 0,
      durations: [],
      endedBy: attempt.endedBy,
      audioPart: -1,
      volume: 0.8,
    };
    const report = score(snap.test, snap.key, snap.responses);
    set({
      phase: "finished",
      session: reviewSession,
      report,
      endedBy: attempt.endedBy,
    });
    return true;
  },

  addHighlightRange: (area, start, end) =>
    set((state) =>
      withSession(
        state,
        (s) => ({
          ...s,
          highlights: addHighlight(s.highlights, s.activePart, area, start, end),
        }),
        { allowWhileFinished: true },
      ),
    ),

  clearAnnotations: (area, start, end) =>
    set((state) =>
      withSession(
        state,
        (s) => {
          const keep = (a: Annotation) =>
            a.part !== s.activePart ||
            a.area !== area ||
            (start !== undefined && end !== undefined && (a.end <= start || a.start >= end));
          return { ...s, highlights: s.highlights.filter(keep), notes: s.notes.filter(keep) };
        },
        { allowWhileFinished: true },
      ),
    ),

  addNoteRange: (area, start, end) => {
    const id = `note-${get().session?.activePart}-${area}-${start}-${end}-${Date.now()}`;
    set((state) =>
      withSession(
        state,
        (s) => ({
          ...s,
          notes: [...s.notes, { id, part: s.activePart, area, start, end, text: "" }].sort(
            (a, b) => a.start - b.start,
          ),
        }),
        { allowWhileFinished: true },
      ),
    );
    return id;
  },

  editNote: (id, text) =>
    set((state) =>
      withSession(
        state,
        (s) => ({
          ...s,
          notes: s.notes.map((n) => (n.id === id ? { ...n, text } : n)),
        }),
        { allowWhileFinished: true },
      ),
    ),

  dropNote: (id) =>
    set((state) =>
      withSession(state, (s) => ({ ...s, notes: s.notes.filter((n) => n.id !== id) }), {
        allowWhileFinished: true,
      }),
    ),

  setContrast: (contrast) => {
    savePrefs({ ...prefsOf(get()), contrast });
    set({ contrast });
  },
  setTextSize: (textSize) => {
    savePrefs({ ...prefsOf(get()), textSize });
    set({ textSize });
  },
  setSplitRatio: (splitRatio) => {
    savePrefs({ ...prefsOf(get()), splitRatio });
    set({ splitRatio });
  },
  dismissStorageError: () => set({ storageError: null }),

  retrySaveSession: async () => {
    const { session, phase } = get();
    if (!session || phase !== "running") return true;
    const localOk = await flushLocalDraft(session);
    const cloudOk = await flushCloudSession(session, { forceReplace: false });
    return localOk && cloudOk;
  },

  forceTakeoverCloudSession: async () => {
    const { session, phase } = get();
    if (!session || phase !== "running") return false;
    const bumped: Session = { ...session, version: (session.version ?? 1) + 1, updatedAt: Date.now() };
    set({ session: bumped });
    return flushCloudSession(bumped, { forceReplace: true });
  },

  retrySubmit: async () => {
    const { pendingSubmission } = get();
    if (!pendingSubmission) return true;
    return performTransactionalSubmit(pendingSubmission);
  },

  submit: (reason) => {
    const { session } = get();
    if (!session || get().phase !== "running") return;
    // Cancel any queued autosaves so a late autosave cannot race with submission.
    cancelAllAutosaves();

    const report = score(session.test, session.key, session.responses);
    if (session.endsAt !== null && session.endsAt <= Date.now()) reason = "time";
    const attempt = buildExamAttempt(session, report, reason);
    const finished: Session = {
      ...session,
      attemptId: attempt.id,
      endedBy: reason,
      remainingMs: 0,
      updatedAt: attempt.finishedAt,
    };

    // Keep finished session in sessionStorage so refreshing /results still works.
    saveSession(finished, { immediateLocal: false, skipCloud: true });

    if (isRemoteStorageAvailable()) {
      // Persist pendingSubmission locally BEFORE hitting Neon so a crash or network drop never loses scores.
      savePendingSubmitMirror(attempt);
      set({
        phase: "finished",
        session: finished,
        report,
        endedBy: reason,
        pendingSubmission: attempt,
        submitError: null,
        sessionConflict: null,
        lastSavedAt: attempt.finishedAt,
      });
      void performTransactionalSubmit(attempt);
    } else {
      set({
        phase: "finished",
        session: finished,
        report,
        endedBy: reason,
        lastSavedAt: attempt.finishedAt,
      });
    }
  },

  reset: () => {
    cancelAllAutosaves();
    cloudPausedDueToConflict = false;
    const attemptId = get().session?.attemptId;
    saveSession(null, { immediateLocal: true, skipCloud: true });
    if (isRemoteStorageAvailable()) {
      void deleteActiveSessionCloud(attemptId).catch(() => {});
    }
    set({
      phase: "idle",
      session: null,
      report: null,
      endedBy: null,
      sessionConflict: null,
    });
  },
}));

function prefsOf(s: State): Prefs {
  return { contrast: s.contrast, textSize: s.textSize, splitRatio: s.splitRatio };
}

function applyRecoveredSession(
  prefs: Prefs,
  stored: Session | null,
  fromPersistentStore: boolean,
  pendingSubmission: ExamAttempt | null = null,
): void {
  const pendingPatch = pendingSubmission
    ? {
        pendingSubmission,
        submitError: "上次交卷因网络异常未能保存到云端，成绩已保留在本机，请点击「重试交卷」。",
      }
    : {};

  if (!stored) {
    useTestStore.setState({ ...prefs, ...pendingPatch, hydrated: true });
    return;
  }

  const now = Date.now();
  const canResumeFromPause =
    fromPersistentStore &&
    !stored.endedBy &&
    stored.remainingMs != null &&
    stored.remainingMs > 0 &&
    stored.endsAt != null &&
    stored.endsAt <= now;

  const expired = !canResumeFromPause && stored.endsAt != null && stored.endsAt <= now;
  const endedBy = stored.endedBy ?? (expired ? "time" : null);
  const recovered: Session = canResumeFromPause ? { ...stored, paused: true } : stored;

  useTestStore.setState({
    ...prefs,
    ...pendingPatch,
    hydrated: true,
    lastSavedAt: recovered.updatedAt ?? null,
    phase: endedBy ? ("finished" as const) : ("running" as const),
    session: recovered,
    endedBy,
    report: endedBy ? score(recovered.test, recovered.key, recovered.responses) : null,
  });
}

function pickNewerCandidate(
  candidates: { session: Session; persistent: boolean }[],
): { session: Session; persistent: boolean } | null {
  if (candidates.length === 0) return null;
  return candidates.reduce((best, cur) => {
    if (best.session.attemptId && best.session.attemptId === cur.session.attemptId) {
      const bestVer = best.session.version ?? 0;
      const curVer = cur.session.version ?? 0;
      if (curVer !== bestVer) return curVer > bestVer ? cur : best;
    }
    return (cur.session.updatedAt ?? 0) > (best.session.updatedAt ?? 0) ? cur : best;
  });
}

/**
 * Applies stored preferences and recovers any interrupted run or pending failed submission
 * from local IndexedDB draft cache + Neon PostgreSQL.
 */
export function hydrateStore(): void {
  const prefs = loadPrefs();
  const syncStored = loadStoredSession();
  const syncPending = loadPendingSubmitSync();

  if (!isRemoteStorageAvailable() && !isLocalDraftSupported()) {
    applyRecoveredSession(prefs, syncStored, false, syncPending);
    return;
  }

  useTestStore.setState({ ...prefs });

  void (async () => {
    const [localDraft, localPending, cloudRes] = await Promise.all([
      localLoadActiveDraft().catch(() => null),
      localLoadPendingSubmit().catch(() => null),
      loadActiveSessionCloud().catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : "无法读取云端进度";
        useTestStore.setState({
          storageError: `读取 Neon 云端进度失败（${msg}），已优先从本地容灾缓存恢复。`,
        });
        return { configured: false, raw: null, attemptId: null, version: 0 };
      }),
    ]);

    if (useTestStore.getState().session && useTestStore.getState().hydrated) return;

    const pendingSubmission = localPending ?? syncPending;

    // Hydrate lightweight cloud active session (from R2 if paper JSON was omitted).
    let cloudSession: Session | null = null;
    if (cloudRes.raw) {
      const localMatchesCloud =
        localDraft &&
        cloudRes.attemptId &&
        localDraft.attemptId === cloudRes.attemptId &&
        (localDraft.version ?? 0) >= cloudRes.version;
      if (!localMatchesCloud) {
        cloudSession = await hydrateCloudActiveSession(cloudRes.raw).catch(() => null);
      }
    }

    const candidates: { session: Session; persistent: boolean }[] = [];
    if (syncStored) candidates.push({ session: syncStored, persistent: false });
    if (localDraft) candidates.push({ session: normaliseSession(localDraft), persistent: true });
    if (cloudSession) candidates.push({ session: normaliseSession(cloudSession), persistent: true });

    // Ignore any active draft whose attemptId matches a pending failed submission (already finished!).
    const filtered = pendingSubmission
      ? candidates.filter((c) => c.session.attemptId !== pendingSubmission.id)
      : candidates;

    const winner = pickNewerCandidate(filtered);
    applyRecoveredSession(prefs, winner?.session ?? null, winner?.persistent ?? false, pendingSubmission);
  })();
}

/**
 * True when question `n` cannot be edited (exam finished or its part is locked in single-part mode).
 */
export function isQuestionLocked(state: Pick<State, "phase" | "session">, n: number): boolean {
  if (state.phase === "finished") return true;
  const session = state.session;
  if (!session?.partSession || session.partSession.completedParts.length === 0) return false;
  const owner = session.test.parts.find((p) =>
    p.groups.some((g) => groupQuestionNumbers(g).includes(n)),
  );
  return Boolean(owner && session.partSession.completedParts.includes(owner.part));
}

/**
 * Stable empty values for selectors.
 */
export const NO_RESPONSES = Object.freeze({}) as ResponseMap;
export const NO_FLAGS = Object.freeze([]) as unknown as number[];
export const NO_HIGHLIGHTS = Object.freeze([]) as unknown as Annotation[];
export const NO_NOTES = Object.freeze([]) as unknown as Note[];
export const NO_SELECTION = Object.freeze([]) as unknown as string[];
export const NO_AUDIO = Object.freeze([]) as unknown as NonNullable<Test["audio"]>;
