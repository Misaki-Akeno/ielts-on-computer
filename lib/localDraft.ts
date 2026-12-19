"use client";

import type { ExamAttempt } from "./analytics";
import type { Session } from "./store";

const DB_NAME = "ielts_draft_cache_v1";
const DB_VERSION = 1;
const STORE_NAME = "drafts";
const KEY_ACTIVE_DRAFT = "active_draft";
const KEY_PENDING_SUBMIT = "pending_submit";

let dbPromise: Promise<IDBDatabase> | null = null;

export function isLocalDraftSupported(): boolean {
  return typeof window !== "undefined" && typeof window.indexedDB !== "undefined";
}

function openDraftDb(): Promise<IDBDatabase> {
  if (!isLocalDraftSupported()) {
    return Promise.reject(new Error("当前环境不支持 IndexedDB。"));
  }
  if (dbPromise) return dbPromise;

  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    try {
      const req = window.indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        resolve(db);
      };
      req.onerror = () => {
        dbPromise = null;
        reject(req.error ?? new Error("无法打开本地草稿缓存 IndexedDB。"));
      };
      req.onblocked = () => {
        dbPromise = null;
        reject(new Error("本地草稿缓存被其他标签页占用。"));
      };
    } catch (error) {
      dbPromise = null;
      reject(error instanceof Error ? error : new Error("打开本地草稿缓存失败。"));
    }
  });

  return dbPromise;
}

function runTx<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDraftDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        try {
          const tx = db.transaction(STORE_NAME, mode);
          const store = tx.objectStore(STORE_NAME);
          const req = fn(store);
          let out: T;
          req.onsuccess = () => {
            out = req.result;
          };
          req.onerror = () => reject(req.error ?? new Error("草稿缓存读写失败。"));
          tx.oncomplete = () => resolve(out);
          tx.onerror = () => reject(tx.error ?? new Error("草稿缓存事务失败。"));
          tx.onabort = () => reject(tx.error ?? new Error("草稿缓存写入被中止。"));
        } catch (error) {
          reject(error instanceof Error ? error : new Error("草稿缓存事务异常。"));
        }
      }),
  );
}

export async function localSaveActiveDraft(session: Session | null): Promise<void> {
  if (!isLocalDraftSupported()) return;
  if (session === null) {
    await runTx("readwrite", (s) => s.delete(KEY_ACTIVE_DRAFT));
  } else {
    await runTx("readwrite", (s) => s.put(session, KEY_ACTIVE_DRAFT));
  }
}

export async function localLoadActiveDraft(): Promise<Session | null> {
  if (!isLocalDraftSupported()) return null;
  const res = await runTx<Session | undefined>("readonly", (s) => s.get(KEY_ACTIVE_DRAFT));
  return res ?? null;
}

export async function localSavePendingSubmit(attempt: ExamAttempt | null): Promise<void> {
  if (!isLocalDraftSupported()) return;
  if (attempt === null) {
    await runTx("readwrite", (s) => s.delete(KEY_PENDING_SUBMIT));
  } else {
    await runTx("readwrite", (s) => s.put(attempt, KEY_PENDING_SUBMIT));
  }
}

export async function localLoadPendingSubmit(): Promise<ExamAttempt | null> {
  if (!isLocalDraftSupported()) return null;
  const res = await runTx<ExamAttempt | undefined>("readonly", (s) => s.get(KEY_PENDING_SUBMIT));
  return res ?? null;
}
