"use client";

import { create } from "zustand";
import type { AnswerKey, Test } from "./schema";
import { addHighlight, type Annotation, type Note, type Area } from "./words";
import type { ResponseMap, ScoreReport } from "./scoring";
import { groupQuestionNumbers } from "./schema";
import { score } from "./scoring";

export type Contrast = "bw" | "wb" | "yb";
export type TextSize = "regular" | "large" | "xlarge";

export type Phase = "idle" | "running" | "finished";

export type Session = {
  paperId?: string;
  test: Test;
  key: AnswerKey;
  /** Reading and final review use a deadline. Listening follows the recording. */
  endsAt: number | null;
  practice?: {
    returnTo: string;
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

  addHighlightRange: (area: Area, start: number, end: number) => void;
  clearAnnotations: (area: Area, start?: number, end?: number) => void;
  addNoteRange: (area: Area, start: number, end: number) => string;
  editNote: (id: string, text: string) => void;
  dropNote: (id: string) => void;

  setContrast: (c: Contrast) => void;
  setTextSize: (t: TextSize) => void;
  setSplitRatio: (r: number) => void;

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

/**
 * The session is mirrored to sessionStorage so an accidental refresh mid-test
 * doesn't lose answers. It is not a saved-test library: only the most recent run is kept
 * and never outlives the tab.
 */
function saveSession(session: Session | null): void {
  if (typeof window === "undefined") return;
  try {
    if (session === null) window.sessionStorage.removeItem(SESSION_KEY);
    else window.sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
  } catch {
    /* over quota or disabled — the in-memory session still works */
  }
}

export function loadStoredSession(): Session | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Session;
    parsed.position ??= 0;
    if (!parsed.durations && parsed.test.type === "listening" && parsed.audioPart > 0 && !parsed.practice) {
      parsed.endsAt = null;
      const tracks = parsed.test.audio ?? [];
      parsed.durations = tracks.map(() => Math.max(0, parsed.test.durationSeconds - 120) / tracks.length);
    }
    parsed.durations ??= [];
    parsed.activeQuestion ??= groupQuestionNumbers(
      parsed.test.parts.find((p) => p.part === parsed.activePart)!.groups[0],
    )[0];
    parsed.notes = parsed.notes.filter((n) => n.area);
    parsed.highlights = parsed.highlights.filter((a) => a.area);
    return parsed;
  } catch {
    return null;
  }
}

/** Mutates the session in place and persists, keeping the two in step. */
function withSession(state: State, update: (s: Session) => Session): Partial<State> {
  if (!state.session || state.phase !== "running") return {};
  if (state.session.endsAt !== null && Date.now() >= state.session.endsAt) return {};
  const next = update(state.session);
  saveSession(next);
  return { session: next };
}

export const useTestStore = create<State>((set, get) => ({
  hydrated: false,
  phase: "idle",
  session: null,
  report: null,
  endedBy: null,
  contrast: "bw",
  textSize: "regular",
  splitRatio: 0.5,

  start: (test, key, practice, durations = [], volume = 0.8, paperId) => {
    const session: Session = {
      paperId,
      test,
      key,
      endsAt: practice || test.type === "listening" ? null : Date.now() + test.durationSeconds * 1000,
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
    saveSession(session);
    set({ phase: "running", session, report: null, endedBy: null });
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
      withSession(state, (s) => {
        const target = s.test.parts.find((p) => p.part === part);
        if (!target) return s;
        return {
          ...s,
          activePart: part,
          activeQuestion: question ?? groupQuestionNumbers(target.groups[0])[0],
        };
      }),
    ),
  checkpoint: (part, position) =>
    set((state) => withSession(state, (s) => (s.audioPart === part ? { ...s, position } : s))),
  advanceAudio: (part) =>
    set((state) =>
      withSession(state, (s) => {
        if (s.audioPart !== part || part < 0) return s;
        const tracks = s.test.audio ?? [];
        const next = tracks[tracks.findIndex((t) => t.part === part) + 1];
        if (!next) return { ...s, audioPart: -1, position: 0, endsAt: Date.now() + 120_000 };
        const target = s.test.parts.find((p) => p.part === next.part);
        if (!target) return { ...s, audioPart: next.part, position: 0 };
        return {
          ...s,
          activePart: next.part,
          activeQuestion: groupQuestionNumbers(target.groups[0])[0],
          audioPart: next.part,
          position: 0,
        };
      }),
    ),
  setVolume: (volume) => set((state) => withSession(state, (s) => ({ ...s, volume }))),

  addHighlightRange: (area, start, end) =>
    set((state) =>
      withSession(state, (s) => ({
        ...s,
        highlights: addHighlight(s.highlights, s.activePart, area, start, end),
      })),
    ),
  clearAnnotations: (area, start, end) =>
    set((state) =>
      withSession(state, (s) => {
        const keep = (a: Annotation) =>
          a.part !== s.activePart ||
          a.area !== area ||
          (start !== undefined && end !== undefined && (a.end <= start || a.start >= end));
        return { ...s, highlights: s.highlights.filter(keep), notes: s.notes.filter(keep) };
      }),
    ),

  addNoteRange: (area, start, end) => {
    const id = `note-${get().session?.activePart}-${area}-${start}-${end}-${Date.now()}`;
    set((state) =>
      withSession(state, (s) => ({
        ...s,
        notes: [...s.notes, { id, part: s.activePart, area, start, end, text: "" }].sort(
          (a, b) => a.start - b.start,
        ),
      })),
    );
    return id;
  },

  editNote: (id, text) =>
    set((state) =>
      withSession(state, (s) => ({
        ...s,
        notes: s.notes.map((n) => (n.id === id ? { ...n, text } : n)),
      })),
    ),

  dropNote: (id) =>
    set((state) => withSession(state, (s) => ({ ...s, notes: s.notes.filter((n) => n.id !== id) }))),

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

  submit: (reason) => {
    const { session } = get();
    if (!session || get().phase !== "running") return;
    const report = score(session.test, session.key, session.responses);
    if (session.endsAt !== null && session.endsAt <= Date.now()) reason = "time";
    const finished = { ...session, endedBy: reason };
    saveSession(finished);
    set({ phase: "finished", session: finished, report, endedBy: reason });
  },

  reset: () => {
    saveSession(null);
    set({ phase: "idle", session: null, report: null, endedBy: null });
  },
}));

function prefsOf(s: State): Prefs {
  return { contrast: s.contrast, textSize: s.textSize, splitRatio: s.splitRatio };
}

/**
 * Applies stored preferences and recovers an interrupted run. Called once from
 * the root layout — never during render, to keep hydration deterministic.
 */
export function hydrateStore(): void {
  const prefs = loadPrefs();
  const stored = loadStoredSession();
  const expired = stored?.endsAt != null && stored.endsAt <= Date.now();
  const endedBy = stored?.endedBy ?? (expired ? "time" : null);
  useTestStore.setState({
    ...prefs,
    hydrated: true,
    ...(stored
      ? {
          phase: endedBy ? ("finished" as const) : ("running" as const),
          session: stored,
          endedBy,
          report: endedBy ? score(stored.test, stored.key, stored.responses) : null,
        }
      : {}),
  });
}

/**
 * Stable empty values for selectors.
 *
 * A selector like `(s) => s.session?.notes ?? []` returns a fresh array
 * whenever the session (or the field) is absent, which zustand reads as a
 * changed value on every render — an infinite update loop. Selectors fall back
 * to these shared identities instead of a fresh literal.
 *
 * They are frozen: nothing should ever mutate them, and freezing turns a slip
 * into a throw rather than a shared-state bug.
 */
export const NO_RESPONSES = Object.freeze({}) as ResponseMap;
export const NO_FLAGS = Object.freeze([]) as unknown as number[];
export const NO_HIGHLIGHTS = Object.freeze([]) as unknown as Annotation[];
export const NO_NOTES = Object.freeze([]) as unknown as Note[];
export const NO_SELECTION = Object.freeze([]) as unknown as string[];
export const NO_AUDIO = Object.freeze([]) as unknown as NonNullable<Test["audio"]>;
