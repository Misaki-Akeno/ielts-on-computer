"use client";

import { create } from "zustand";
import type { ExamAttempt } from "./analytics";
import {
  isRemoteStorageAvailable,
  loadActiveSession,
  saveActiveSession,
  saveAttempt,
} from "./persistence";
import { groupQuestionNumbers, type AnswerKey, type Test } from "./schema";
import { score, type ResponseMap, type ScoreReport } from "./scoring";
import { addHighlight, type Annotation, type Area, type Note } from "./words";

export type Contrast = "bw" | "wb" | "yb";
export type TextSize = "regular" | "large" | "xlarge";

export type Phase = "idle" | "running" | "finished";

export type Session = {
  paperId?: string;
  attemptId?: string;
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
  /** Non-null when IndexedDB / browser storage persistence fails. */
  storageError: string | null;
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
  answer: (n: number, value: string | string[] | undefined) => void;
  toggleFlag: (n: number) => void;
  navigate: (part: number, question?: number) => void;
  checkpoint: (part: number, position: number) => void;
  advanceAudio: (part: number) => void;
  setVolume: (v: number) => void;
  recordPartTime: (part: number, deltaMs: number) => void;
  syncRemainingTime: (flushImmediate?: boolean) => void;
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

  submit: (reason: "time" | "manual") => void;
  reset: () => void;
};

const PREFS_KEY = "ielts.prefs";
const SESSION_KEY = "ielts.session";

type Prefs = { contrast: Contrast; textSize: TextSize; splitRatio: number };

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

function normaliseSession(parsed: Session): Session {
  const next: Session = { ...parsed };
  next.position ??= 0;
  if (!next.durations && next.test.type === "listening" && next.audioPart > 0 && !next.practice) {
    next.endsAt = null;
    const tracks = next.test.audio ?? [];
    next.durations = tracks.map(() => Math.max(0, next.test.durationSeconds - 120) / tracks.length);
  }
  next.durations ??= [];
  const activePartObj = next.test.parts.find((p) => p.part === next.activePart) ?? next.test.parts[0];
  next.activePart = activePartObj?.part ?? 1;
  next.activeQuestion ??= activePartObj ? groupQuestionNumbers(activePartObj.groups[0])[0] : 1;
  next.notes = (next.notes ?? []).filter((n) => n.area);
  next.highlights = (next.highlights ?? []).filter((a) => a.area);
  next.flagged ??= [];
  next.responses ??= {};
  next.partTimeMs ??= {};
  next.startedAt ??= next.updatedAt ?? Date.now();
  return next;
}

let remoteSaveTimer: number | null = null;
let pendingRemoteSession: Session | null | undefined = undefined;

function reportStorageFailure(message: string) {
  useTestStore.setState({ storageError: message });
}

function flushRemoteSession(session: Session | null, keepalive = false): Promise<boolean> {
  if (!isRemoteStorageAvailable()) return Promise.resolve(true);
  return saveActiveSession(session, keepalive)
    .then(() => {
      useTestStore.setState({
        storageError: null,
        lastSavedAt: session ? Date.now() : useTestStore.getState().lastSavedAt,
      });
      return true;
    })
    .catch((err: unknown) => {
      const reason = err instanceof Error ? err.message : "无法连接到云端数据库。";
      reportStorageFailure(`自动保存失败（Neon）：${reason} 请重试或先导出当前进度备份。`);
      return false;
    });
}

function scheduleRemoteSave(session: Session | null, immediate = false, keepalive = false): void {
  if (!isRemoteStorageAvailable()) return;
  pendingRemoteSession = session;
  if (immediate) {
    if (remoteSaveTimer !== null) {
      window.clearTimeout(remoteSaveTimer);
      remoteSaveTimer = null;
    }
    const target = pendingRemoteSession;
    pendingRemoteSession = undefined;
    void flushRemoteSession(target, keepalive);
    return;
  }
  if (remoteSaveTimer !== null) return;
  remoteSaveTimer = window.setTimeout(() => {
    remoteSaveTimer = null;
    const target = pendingRemoteSession;
    pendingRemoteSession = undefined;
    if (target !== undefined) void flushRemoteSession(target, false);
  }, 500);
}

/**
 * Persists the active session to Neon PostgreSQL (cross-device & survives tab close)
 * while mirroring synchronously to sessionStorage for instant same-tab refresh and unit tests.
 */
function saveSession(
  session: Session | null,
  immediate = false,
  options?: { keepalive?: boolean; skipRemote?: boolean },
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

  if (!options?.skipRemote && isRemoteStorageAvailable()) {
    scheduleRemoteSave(session, immediate, options?.keepalive ?? false);
  } else if (syncFailed) {
    reportStorageFailure("浏览器临时存储已满或被禁用，当前答题进度可能无法保存。");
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

/** Mutates the session in place and persists, keeping the two in step. */
function withSession(
  state: State,
  update: (s: Session) => Session,
  options?: { immediate?: boolean; allowWhileFinished?: boolean },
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
    updatedAt: now,
    remainingMs: updated.endsAt !== null ? Math.max(0, updated.endsAt - now) : updated.remainingMs ?? null,
  };
  saveSession(next, options?.immediate, {
    skipRemote: state.phase === "finished",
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
  const id = session.attemptId ?? `attempt-${finishedAt}-${Math.random().toString(36).slice(2, 8)}`;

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

export const useTestStore = create<State>((set, get) => ({
  hydrated: false,
  phase: "idle",
  session: null,
  report: null,
  endedBy: null,
  storageError: null,
  lastSavedAt: null,
  contrast: "bw",
  textSize: "regular",
  splitRatio: 0.5,

  start: (test, key, practice, durations = [], volume = 0.8, paperId) => {
    const now = Date.now();
    const endsAt = practice || test.type === "listening" ? null : now + test.durationSeconds * 1000;
    const session: Session = {
      paperId,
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
    saveSession(session, true);
    set({ phase: "running", session, report: null, endedBy: null, lastSavedAt: now });
  },

  answer: (n, value) =>
    set((state) =>
      withSession(state, (s) => ({
        ...s,
        responses: { ...s.responses, [n]: value },
      })),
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
        { immediate: true },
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

  syncRemainingTime: (flushImmediate = false) => {
    const { session, phase } = get();
    if (!session || phase !== "running") return;
    const now = Date.now();
    const next: Session = {
      ...session,
      remainingMs: computeRemainingMs(session),
      updatedAt: now,
    };
    saveSession(next, flushImmediate, { keepalive: flushImmediate });
    set({ session: next, lastSavedAt: now });
  },

  resumeSavedSession: () => {
    const { session } = get();
    if (!session || session.endedBy) return false;
    const now = Date.now();
    let endsAt = session.endsAt;
    // If a timed exam was paused across tab closure, restore its saved remainingMs.
    if (session.remainingMs != null && session.remainingMs > 0) {
      if (endsAt === null || endsAt <= now) {
        endsAt = now + session.remainingMs;
      } else if (session.updatedAt && now - session.updatedAt > 15_000) {
        endsAt = now + session.remainingMs;
      }
    }
    const resumed: Session = {
      ...session,
      endsAt,
      paused: false,
      remainingMs: endsAt !== null ? Math.max(0, endsAt - now) : session.remainingMs ?? null,
      updatedAt: now,
    };
    saveSession(resumed, true);
    set({ phase: "running", session: resumed, report: null, endedBy: null, lastSavedAt: now });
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
    // Keep historical review in memory/sessionStorage without overwriting an unfinished IDB session if one exists.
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
    return flushRemoteSession(phase === "running" ? session : null);
  },

  submit: (reason) => {
    const { session } = get();
    if (!session || get().phase !== "running") return;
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
    // Keep finished session in sessionStorage so refreshing /results still works,
    // while clearing the active unfinished session in Neon and saving the attempt.
    saveSession(finished, true, { skipRemote: true });
    if (isRemoteStorageAvailable()) {
      scheduleRemoteSave(null, true, false);
      void saveAttempt(attempt).catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : "未知错误";
        reportStorageFailure(`保存考试历史记录到 Neon 失败：${msg}`);
      });
    }
    set({ phase: "finished", session: finished, report, endedBy: reason, lastSavedAt: attempt.finishedAt });
  },

  reset: () => {
    saveSession(null, true);
    set({ phase: "idle", session: null, report: null, endedBy: null });
  },
}));

function prefsOf(s: State): Prefs {
  return { contrast: s.contrast, textSize: s.textSize, splitRatio: s.splitRatio };
}

function applyRecoveredSession(prefs: Prefs, stored: Session | null, fromIndexedDB: boolean): void {
  if (!stored) {
    useTestStore.setState({ ...prefs, hydrated: true });
    return;
  }

  const now = Date.now();
  // When recovering a session from IndexedDB after closing a tab, keep unfinished
  // timed exams resumable via remainingMs instead of silently forfeiting them.
  const canResumeFromPause =
    fromIndexedDB &&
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
    hydrated: true,
    lastSavedAt: recovered.updatedAt ?? null,
    phase: endedBy ? ("finished" as const) : ("running" as const),
    session: recovered,
    endedBy,
    report: endedBy ? score(recovered.test, recovered.key, recovered.responses) : null,
  });
}

/**
 * Applies stored preferences and recovers an interrupted run. Called once from
 * the root layout — never during render, to keep hydration deterministic.
 */
export function hydrateStore(): void {
  const prefs = loadPrefs();
  const syncStored = loadStoredSession();

  if (!isRemoteStorageAvailable()) {
    applyRecoveredSession(prefs, syncStored, false);
    return;
  }

  // Apply preferences immediately, then recover the most recent session from Neon.
  useTestStore.setState({ ...prefs });

  void loadActiveSession()
    .then((remoteStored) => {
      // Do not overwrite if the user already started a new session before hydration finished.
      if (useTestStore.getState().session && useTestStore.getState().hydrated) return;
      const remoteNorm = remoteStored ? normaliseSession(remoteStored) : null;
      const candidate =
        remoteNorm && syncStored
          ? (remoteNorm.updatedAt ?? 0) >= (syncStored.updatedAt ?? 0)
            ? { session: remoteNorm, fromRemote: true }
            : { session: syncStored, fromRemote: false }
          : remoteNorm
            ? { session: remoteNorm, fromRemote: true }
            : syncStored
              ? { session: syncStored, fromRemote: false }
              : null;

      applyRecoveredSession(prefs, candidate?.session ?? null, candidate?.fromRemote ?? false);
    })
    .catch((err: unknown) => {
      const msg = err instanceof Error ? err.message : "无法读取云端进度";
      useTestStore.setState({
        storageError: `读取 Neon 未完成进度失败（${msg}），已使用当前标签页临时缓存。`,
      });
      applyRecoveredSession(prefs, syncStored, false);
    });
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
