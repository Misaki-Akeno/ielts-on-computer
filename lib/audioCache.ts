"use client";

export type TrackStatus = "idle" | "loading" | "ready" | "failed";

export type TrackCacheEntry = {
  url: string;
  status: TrackStatus;
  progress: number;
  duration: number;
  blobUrl?: string;
  cachedMode: "blob" | "media-buffer" | null;
  error?: string;
};

const AUDIO_CACHE_NAME = "ielts-audio-cache-v1";
const entries = new Map<string, TrackCacheEntry>();
const idleEntries = new Map<string, TrackCacheEntry>();
const warmElements = new Map<string, HTMLAudioElement>();
const inflight = new Map<string, Promise<TrackCacheEntry>>();
const listeners = new Set<() => void>();

function notify() {
  for (const fn of listeners) fn();
}

export function subscribeAudioCache(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function getAudioCacheEntry(url: string): TrackCacheEntry {
  const existing = entries.get(url);
  if (existing) return existing;
  let idle = idleEntries.get(url);
  if (!idle) {
    idle = Object.freeze({
      url,
      status: "idle",
      progress: 0,
      duration: 0,
      cachedMode: null,
    });
    idleEntries.set(url, idle);
  }
  return idle;
}

/** Returns the cached local Blob URL when available, otherwise the original URL. */
export function getCachedAudioSrc(url: string): string {
  return entries.get(url)?.blobUrl ?? url;
}

function setEntry(url: string, patch: Partial<TrackCacheEntry>): TrackCacheEntry {
  const next: TrackCacheEntry = {
    ...getAudioCacheEntry(url),
    ...patch,
    url,
  };
  entries.set(url, next);
  notify();
  return next;
}

function probeDuration(src: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const el = new Audio();
    const timer = window.setTimeout(() => {
      cleanup();
      reject(new Error("读取音频时长超时"));
    }, 15_000);
    const cleanup = () => {
      window.clearTimeout(timer);
      el.onloadedmetadata = null;
      el.onerror = null;
      el.removeAttribute("src");
      el.load();
    };
    el.preload = "metadata";
    el.onloadedmetadata = () => {
      const d = el.duration;
      cleanup();
      if (Number.isFinite(d) && d > 0) resolve(d);
      else reject(new Error("音频时长无效"));
    };
    el.onerror = () => {
      cleanup();
      reject(new Error("无法解码音频文件"));
    };
    el.src = src;
    el.load();
  });
}

async function readFromBrowserCache(url: string): Promise<Blob | null> {
  if (typeof window === "undefined" || !("caches" in window)) return null;
  try {
    const cache = await window.caches.open(AUDIO_CACHE_NAME);
    const matched = await cache.match(url);
    if (!matched || !matched.ok) return null;
    return await matched.blob();
  } catch {
    return null;
  }
}

async function writeToBrowserCache(url: string, blob: Blob, contentType: string): Promise<void> {
  if (typeof window === "undefined" || !("caches" in window)) return;
  try {
    const cache = await window.caches.open(AUDIO_CACHE_NAME);
    await cache.put(
      url,
      new Response(blob, {
        status: 200,
        headers: { "Content-Type": contentType || "audio/mpeg" },
      }),
    );
  } catch {
    /* quota or private mode — memory Blob URL still works */
  }
}

async function fetchFullAudioBlob(url: string, signal?: AbortSignal): Promise<{ blob: Blob; contentType: string }> {
  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), 45_000);
  const onAbort = () => controller.abort();
  signal?.addEventListener("abort", onAbort, { once: true });

  try {
    const response = await fetch(url, { signal: controller.signal, credentials: "same-origin" });
    if (!response.ok) {
      throw new HttpAudioError(response.status);
    }
    const contentType = response.headers.get("content-type") || "audio/mpeg";
    const totalBytes = Number(response.headers.get("content-length") || 0);

    if (!response.body) {
      const blob = await response.blob();
      setEntry(url, { progress: 95 });
      return { blob, contentType };
    }

    const reader = response.body.getReader();
    const chunks: BlobPart[] = [];
    let received = 0;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        received += value.byteLength;
        const pct =
          totalBytes > 0
            ? Math.min(96, Math.round((received / totalBytes) * 96))
            : Math.min(90, Math.round(received / 90_000));
        setEntry(url, { progress: Math.max(5, pct) });
      }
    }

    const blob = new Blob(chunks, { type: contentType });
    return { blob, contentType };
  } finally {
    window.clearTimeout(timeoutId);
    signal?.removeEventListener("abort", onAbort);
  }
}

class HttpAudioError extends Error {
  status: number;
  constructor(status: number) {
    super(`HTTP ${status}`);
    this.status = status;
  }
}

function preloadViaMediaElement(url: string): Promise<TrackCacheEntry> {
  return new Promise((resolve) => {
    const prev = warmElements.get(url);
    if (prev) {
      prev.removeAttribute("src");
      prev.load();
      warmElements.delete(url);
    }

    const el = new Audio();
    warmElements.set(url, el);
    el.preload = "auto";

    let settled = false;
    let canPlayFallbackTimer: number | null = null;
    const hardTimeout = window.setTimeout(() => {
      finishFailure("加载超时，请重试");
    }, 25_000);

    const cleanupListeners = () => {
      window.clearTimeout(hardTimeout);
      if (canPlayFallbackTimer !== null) {
        window.clearTimeout(canPlayFallbackTimer);
        canPlayFallbackTimer = null;
      }
      el.onloadedmetadata = null;
      el.onprogress = null;
      el.oncanplay = null;
      el.oncanplaythrough = null;
      el.onerror = null;
    };

    const finishReady = () => {
      if (settled) return;
      const d = el.duration;
      if (!Number.isFinite(d) || d <= 0) {
        finishFailure("音频元数据无效");
        return;
      }
      settled = true;
      cleanupListeners();
      resolve(
        setEntry(url, {
          status: "ready",
          progress: 100,
          duration: d,
          cachedMode: "media-buffer",
          error: undefined,
        }),
      );
    };

    const finishFailure = (message: string) => {
      if (settled) return;
      settled = true;
      cleanupListeners();
      el.removeAttribute("src");
      el.load();
      warmElements.delete(url);
      resolve(
        setEntry(url, {
          status: "failed",
          progress: 0,
          duration: 0,
          cachedMode: null,
          error: message,
        }),
      );
    };

    const updateBufferProgress = () => {
      if (settled || !Number.isFinite(el.duration) || el.duration <= 0) return;
      let maxEnd = 0;
      for (let i = 0; i < el.buffered.length; i++) {
        maxEnd = Math.max(maxEnd, el.buffered.end(i));
      }
      const pct = Math.min(98, Math.round((maxEnd / el.duration) * 100));
      setEntry(url, { progress: Math.max(10, pct), duration: el.duration });
    };

    el.onloadedmetadata = () => {
      updateBufferProgress();
    };
    el.onprogress = () => {
      updateBufferProgress();
    };
    el.oncanplaythrough = () => {
      finishReady();
    };
    el.oncanplay = () => {
      updateBufferProgress();
      // Some browsers never fire `canplaythrough` on throttled range streams; settle after buffering briefly.
      if (canPlayFallbackTimer === null) {
        canPlayFallbackTimer = window.setTimeout(() => {
          finishReady();
        }, 1800);
      }
    };
    el.onerror = () => {
      finishFailure("音频加载失败，请检查网络后重试");
    };

    el.src = url;
    el.load();
  });
}

/**
 * Preloads and caches a single listening track.
 * 1. Reuses memory cache or Cache API if already cached.
 * 2. Downloads full Blob via fetch() for 100% offline-resilient playback during the exam.
 * 3. Falls back seamlessly to <audio preload="auto"> if cross-origin redirect lacks CORS.
 */
export function preloadAudioTrack(url: string, options?: { force?: boolean }): Promise<TrackCacheEntry> {
  const existing = entries.get(url);
  if (!options?.force && existing?.status === "ready" && existing.duration > 0) {
    return Promise.resolve(existing);
  }
  if (!options?.force && inflight.has(url)) {
    return inflight.get(url)!;
  }

  if (options?.force && existing?.blobUrl) {
    URL.revokeObjectURL(existing.blobUrl);
  }

  setEntry(url, {
    status: "loading",
    progress: 2,
    error: undefined,
    ...(options?.force ? { blobUrl: undefined, duration: 0, cachedMode: null } : {}),
  });

  const task = (async (): Promise<TrackCacheEntry> => {
    try {
      // 1. Check Cache API first (instant load on revisit)
      if (!options?.force) {
        const cachedBlob = await readFromBrowserCache(url);
        if (cachedBlob && cachedBlob.size > 0) {
          const blobUrl = URL.createObjectURL(cachedBlob);
          try {
            const duration = await probeDuration(blobUrl);
            return setEntry(url, {
              status: "ready",
              progress: 100,
              duration,
              blobUrl,
              cachedMode: "blob",
              error: undefined,
            });
          } catch {
            URL.revokeObjectURL(blobUrl);
          }
        }
      }

      // 2. Try full Blob fetch so exam playback never stalls on mid-test network drops
      try {
        const { blob, contentType } = await fetchFullAudioBlob(url);
        const blobUrl = URL.createObjectURL(blob);
        try {
          const duration = await probeDuration(blobUrl);
          void writeToBrowserCache(url, blob, contentType);
          return setEntry(url, {
            status: "ready",
            progress: 100,
            duration,
            blobUrl,
            cachedMode: "blob",
            error: undefined,
          });
        } catch (decodeErr) {
          URL.revokeObjectURL(blobUrl);
          throw decodeErr;
        }
      } catch (fetchErr) {
        if (fetchErr instanceof HttpAudioError) {
          return setEntry(url, {
            status: "failed",
            progress: 0,
            duration: 0,
            cachedMode: null,
            error: `音频请求失败 (${fetchErr.status})`,
          });
        }
        // Cross-origin redirect without CORS (e.g. private R2 presigned redirect) or fetch stream failure:
        // fall back cleanly to native <audio preload="auto"> buffering.
        return await preloadViaMediaElement(url);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "音频加载失败";
      return setEntry(url, {
        status: "failed",
        progress: 0,
        duration: 0,
        cachedMode: null,
        error: msg,
      });
    } finally {
      inflight.delete(url);
    }
  })();

  inflight.set(url, task);
  return task;
}
