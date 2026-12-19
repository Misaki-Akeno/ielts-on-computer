"use client";

import { useEffect, useRef, useState } from "react";
import { getCachedAudioSrc } from "@/lib/audioCache";
import type { Test } from "@/lib/schema";
import { formatClock } from "@/lib/useTimer";

const SPEEDS = [0.75, 1, 1.25, 1.5, 1.75, 2] as const;

export function ReviewAudioPlayer({
  tracks,
  activePart,
  onPartChange,
  compact = false,
}: {
  tracks: NonNullable<Test["audio"]>;
  activePart?: number;
  onPartChange?: (part: number) => void;
  compact?: boolean;
}) {
  const audioRef = useRef<HTMLAudioElement>(null);
  const [internalPart, setInternalPart] = useState<number>(activePart ?? tracks[0]?.part ?? 1);
  const currentPart = activePart ?? internalPart;
  const track = tracks.find((t) => t.part === currentPart) ?? tracks[0];

  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [speed, setSpeed] = useState<number>(1);
  const [loopA, setLoopA] = useState<number | null>(null);
  const [loopB, setLoopB] = useState<number | null>(null);
  const [loopActive, setLoopActive] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const src = track ? getCachedAudioSrc(track.url) : "";

  function selectPart(part: number) {
    setInternalPart(part);
    onPartChange?.(part);
    setLoopA(null);
    setLoopB(null);
    setLoopActive(false);
    setCurrentTime(0);
    setPlaying(false);
    setError(null);
  }

  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    el.playbackRate = speed;
  }, [speed, src]);

  useEffect(() => {
    const el = audioRef.current;
    if (!el || !src) return;
    el.pause();
    el.src = src;
    el.playbackRate = speed;
    el.load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src]);

  function handleTimeUpdate() {
    const el = audioRef.current;
    if (!el) return;
    const t = el.currentTime;
    if (loopActive && loopA !== null && loopB !== null && loopB > loopA + 0.3) {
      if (t >= loopB) {
        el.currentTime = loopA;
        setCurrentTime(loopA);
        return;
      }
    }
    setCurrentTime(t);
  }

  function togglePlay() {
    const el = audioRef.current;
    if (!el) return;
    if (el.paused) {
      if (loopActive && loopA !== null && loopB !== null && (el.currentTime < loopA || el.currentTime >= loopB)) {
        el.currentTime = loopA;
      }
      void el.play().catch(() => setError("无法播放音频，请检查网络或浏览器权限。"));
    } else {
      el.pause();
    }
  }

  function seekTo(seconds: number) {
    const el = audioRef.current;
    if (!el) return;
    const clamped = Math.max(0, Math.min(duration || seconds, seconds));
    el.currentTime = clamped;
    setCurrentTime(clamped);
  }

  function markA() {
    const t = audioRef.current?.currentTime ?? currentTime;
    setLoopA(t);
    if (loopB !== null && loopB <= t + 0.3) {
      setLoopB(null);
      setLoopActive(false);
    }
  }

  function markB() {
    const t = audioRef.current?.currentTime ?? currentTime;
    const a = loopA ?? Math.max(0, t - 5);
    if (t <= a + 0.3) return;
    setLoopA(a);
    setLoopB(t);
    setLoopActive(true);
    if (audioRef.current) {
      audioRef.current.currentTime = a;
      if (audioRef.current.paused) void audioRef.current.play().catch(() => {});
    }
  }

  function clearLoop() {
    setLoopA(null);
    setLoopB(null);
    setLoopActive(false);
  }

  if (!track) return null;

  const hasValidLoop = loopA !== null && loopB !== null && loopB > loopA + 0.3;
  const loopLeftPct = duration > 0 && loopA !== null ? (loopA / duration) * 100 : 0;
  const loopWidthPct =
    duration > 0 && hasValidLoop && loopA !== null && loopB !== null
      ? ((loopB - loopA) / duration) * 100
      : 0;

  return (
    <div
      className={
        compact
          ? "border-b border-edge bg-panel px-3 py-2 text-sm"
          : "no-print rounded-xl border border-edge bg-bg p-4 text-sm shadow-sm"
      }
    >
      <audio
        ref={audioRef}
        preload="metadata"
        onLoadedMetadata={(e) => {
          setDuration(e.currentTarget.duration || 0);
          setError(null);
        }}
        onTimeUpdate={handleTimeUpdate}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => {
          if (loopActive && loopA !== null) {
            if (audioRef.current) {
              audioRef.current.currentTime = loopA;
              void audioRef.current.play().catch(() => {});
            }
          } else {
            setPlaying(false);
          }
        }}
        onError={() => setError("音频加载失败，请稍后重试。")}
      />

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {tracks.length > 1 ? (
            tracks.map((t) => (
              <button
                key={t.part}
                type="button"
                onClick={() => selectPart(t.part)}
                className={
                  "rounded-md px-2.5 py-1 text-xs font-semibold transition-colors " +
                  (t.part === track.part
                    ? "bg-accent text-accent-fg"
                    : "border border-edge bg-bg text-muted hover:text-fg")
                }
              >
                Part {t.part}
              </button>
            ))
          ) : (
            <span className="font-semibold">Part {track.part} 录音回放</span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1">
          <span className="mr-1 text-xs text-muted">倍速</span>
          {SPEEDS.map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => setSpeed(s)}
              className={
                "rounded px-2 py-0.5 text-xs font-medium tabular-nums " +
                (speed === s
                  ? "bg-accent text-accent-fg"
                  : "border border-edge bg-bg text-muted hover:text-fg")
              }
            >
              {s}x
            </button>
          ))}
        </div>
      </div>

      <div className="mt-2.5 flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={togglePlay}
          className="rounded-md bg-accent px-3 py-1.5 text-xs font-semibold text-accent-fg"
        >
          {playing ? "暂停" : "播放"}
        </button>
        <button
          type="button"
          onClick={() => seekTo(currentTime - 5)}
          className="rounded-md border border-edge bg-bg px-2 py-1 text-xs font-medium hover:border-accent"
        >
          -5s
        </button>
        <button
          type="button"
          onClick={() => seekTo(currentTime + 5)}
          className="rounded-md border border-edge bg-bg px-2 py-1 text-xs font-medium hover:border-accent"
        >
          +5s
        </button>

        <div className="relative flex min-w-[10rem] flex-1 items-center">
          {hasValidLoop && (
            <div
              aria-hidden
              className="pointer-events-none absolute h-2 rounded bg-accent/35"
              style={{ left: `${loopLeftPct}%`, width: `${loopWidthPct}%` }}
            />
          )}
          <input
            type="range"
            min={0}
            max={duration || 1}
            step={0.1}
            value={Math.min(currentTime, duration || 1)}
            onChange={(e) => seekTo(Number(e.target.value))}
            aria-label="Audio position"
            className="relative z-10 w-full cursor-pointer"
          />
        </div>

        <span className="w-24 shrink-0 text-right text-xs tabular-nums text-muted">
          {formatClock(Math.floor(currentTime))} / {formatClock(Math.floor(duration))}
        </span>
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs">
        <span className="text-muted">区间循环：</span>
        <button
          type="button"
          onClick={markA}
          className="rounded border border-edge bg-bg px-2 py-1 font-medium hover:border-accent"
        >
          设起点 A {loopA !== null ? `(${formatClock(Math.floor(loopA))})` : ""}
        </button>
        <button
          type="button"
          onClick={markB}
          className="rounded border border-edge bg-bg px-2 py-1 font-medium hover:border-accent"
        >
          设终点 B {loopB !== null ? `(${formatClock(Math.floor(loopB))})` : ""}
        </button>
        {hasValidLoop && (
          <>
            <button
              type="button"
              onClick={() => setLoopActive((v) => !v)}
              className={
                "rounded px-2.5 py-1 font-semibold " +
                (loopActive ? "bg-accent text-accent-fg" : "border border-edge bg-bg text-muted")
              }
            >
              {loopActive ? "循环中 ●" : "已暂停循环"}
            </button>
            <button
              type="button"
              onClick={clearLoop}
              className="rounded border border-edge bg-bg px-2 py-1 text-muted hover:text-fg"
            >
              清除区间
            </button>
          </>
        )}
      </div>

      {error && (
        <p role="alert" className="mt-2 text-xs text-incorrect">
          {error}
        </p>
      )}
    </div>
  );
}
