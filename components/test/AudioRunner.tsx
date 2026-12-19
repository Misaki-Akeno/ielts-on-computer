"use client";

import { useEffect, useRef, useState } from "react";
import { getCachedAudioSrc } from "@/lib/audioCache";
import type { Test } from "@/lib/schema";
import { useTestStore } from "@/lib/store";

export function AudioRunner({ test }: { test: Test }) {
  const ref = useRef<HTMLAudioElement>(null);
  const part = useTestStore((s) => s.session?.audioPart);
  const volume = useTestStore((s) => s.session?.volume ?? 0.8);
  const [problem, setProblem] = useState("");
  const [attempt, setAttempt] = useState(0);
  const tracks = test.audio;
  const index = tracks?.findIndex((t) => t.part === part) ?? -1;
  const track = tracks?.[index];

  useEffect(() => {
    const el = ref.current;
    if (!el || !track) return;
    const state = useTestStore.getState();
    const resume = state.session?.position ?? 0;
    let disposed = false;
    let lastSaved = resume;
    let timeout: number;
    const save = () => {
      if (el.currentTime > lastSaved && !disposed) {
        lastSaved = el.currentTime;
        state.checkpoint(track.part, lastSaved);
      }
    };
    const stopWaiting = () => window.clearTimeout(timeout);
    const fail = (message: string) => {
      if (disposed) return;
      stopWaiting();
      save();
      disposed = true;
      el.pause();
      setProblem(message);
    };
    const waiting = () => {
      stopWaiting();
      timeout = window.setTimeout(() => fail("The recording stopped loading."), 15000);
    };
    const end = () => {
      if (disposed) return;
      disposed = true;
      stopWaiting();
      el.pause();
      state.advanceAudio(track.part);
    };
    el.volume = state.session?.volume ?? 0.8;
    el.onplaying = stopWaiting;
    el.onwaiting = waiting;
    el.onended = end;
    el.onpause = () => {
      if (!el.ended && !disposed) fail("Playback interrupted.");
    };
    el.onerror = () => fail("The recording could not be played.");
    el.ontimeupdate = () => {
      if (track.endSeconds && el.currentTime >= track.endSeconds) end();
      else if (el.currentTime >= lastSaved + 0.9) save();
    };
    el.onloadedmetadata = () => {
      if (disposed) return;
      if (resume > 0) el.currentTime = resume;
      void el.play().catch((err) => {
        if (!disposed)
          fail(err.name === "NotAllowedError" ? "Playback needs your permission." : "Playback interrupted.");
      });
    };
    window.addEventListener("pagehide", save);
    el.src = getCachedAudioSrc(track.url);
    el.load();
    waiting();
    const next = tracks?.[index + 1];
    const nextSrc = next ? getCachedAudioSrc(next.url) : null;
    const warm = nextSrc && nextSrc === next?.url ? new Audio(nextSrc) : null;
    if (warm) warm.preload = "auto";
    return () => {
      save();
      disposed = true;
      stopWaiting();
      window.removeEventListener("pagehide", save);
      el.onpause =
        el.onloadedmetadata =
        el.ontimeupdate =
        el.onended =
        el.onerror =
        el.onplaying =
        el.onwaiting =
          null;
      el.pause();
      el.removeAttribute("src");
      el.load();
      warm?.removeAttribute("src");
      warm?.load();
    };
  }, [index, track, tracks, attempt]);

  useEffect(() => {
    if (ref.current) ref.current.volume = volume;
  }, [volume]);

  if (!track) return null;
  return (
    <>
      <audio ref={ref} preload="auto" />
      {problem && (
        <div className="audio-problem" role="alert">
          Part {part} · {problem} Your answers are saved.
          <button
            className="exam-action"
            onClick={() => {
              setProblem("");
              setAttempt((a) => a + 1);
            }}
          >
            Resume audio
          </button>
        </div>
      )}
    </>
  );
}

export function VolumeControl({ volume, onChange }: { volume: number; onChange: (value: number) => void }) {
  return (
    <label className="exam-volume">
      <svg viewBox="0 0 24 24" width="21" height="21" aria-hidden>
        <path fill="currentColor" d="M2 9h5l6-5v16l-6-5H2z" />
        <path stroke="currentColor" fill="none" strokeWidth="1.8" d="M16 8q4 4 0 8m3-11q7 7 0 14" />
      </svg>
      <input
        type="range"
        min={0}
        max={1}
        step={0.01}
        value={volume}
        onChange={(e) => onChange(Number(e.target.value))}
        aria-label="Volume"
      />
    </label>
  );
}
