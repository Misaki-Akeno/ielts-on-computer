import { GetObjectCommand } from "@aws-sdk/client-s3";
import { readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { CatalogSchema } from "../lib/library";
import { getR2Client, isR2Configured } from "../lib/r2";
import { AnswerKeySchema, TestSchema, validateAgainstAnswers, validateTestInternals } from "../lib/schema";

const root = join(process.cwd(), "public");
const library = join(root, "local-library");
const demo = { paperId: "@reading-demo/demo-reading", title: "IELTS Reading demo", type: "reading" as const };

const CACHE_TTL_MS = 60_000;
const jsonCache = new Map<string, { value: unknown; expiresAt: number }>();

function getCached<T>(key: string): T | undefined {
  const hit = jsonCache.get(key);
  if (!hit) return undefined;
  if (Date.now() > hit.expiresAt) {
    jsonCache.delete(key);
    return undefined;
  }
  return hit.value as T;
}

function setCached(key: string, value: unknown): void {
  if (jsonCache.size > 200) {
    jsonCache.clear();
  }
  jsonCache.set(key, { value, expiresAt: Date.now() + CACHE_TTL_MS });
}

// Only paths constructed from the installed catalog and the bundled demo reach the filesystem.
async function confined(base: string, name: string) {
  const path = await realpath(join(base, name));
  const rel = relative(await realpath(root), path);
  if (isAbsolute(rel) || rel === ".." || rel.startsWith(".." + sep)) throw new Error("Invalid library path.");
  return path;
}

async function readLocalJson(base: string, name: string) {
  return JSON.parse(await readFile(await confined(base, name), "utf8"));
}

async function readR2Json(key: string): Promise<unknown> {
  const cached = getCached(key);
  if (cached !== undefined) return cached;

  const r2 = getR2Client();
  if (!r2) throw new Error("R2 storage is not configured.");
  const response = await r2.client.send(new GetObjectCommand({ Bucket: r2.bucket, Key: key }));
  const text = await response.Body?.transformToString("utf-8");
  if (!text) throw new Error(`Empty R2 object: ${key}`);
  const parsed = JSON.parse(text);
  setCached(key, parsed);
  return parsed;
}

async function readR2Binary(key: string, maxBytes: number): Promise<Buffer | null> {
  const r2 = getR2Client();
  if (!r2) return null;
  try {
    const response = await r2.client.send(new GetObjectCommand({ Bucket: r2.bucket, Key: key }));
    if (response.ContentLength && response.ContentLength > maxBytes) return null;
    const bytes = await response.Body?.transformToByteArray();
    if (!bytes || bytes.byteLength > maxBytes) return null;
    return Buffer.from(bytes);
  } catch {
    return null;
  }
}

function isNotFoundR2Error(error: unknown): boolean {
  const status = (error as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode;
  const name = (error as { name?: string })?.name;
  return status === 404 || name === "NoSuchKey" || name === "NotFound";
}

export async function papers() {
  let data: unknown;
  if (isR2Configured()) {
    try {
      data = await readR2Json("local-library/catalog.json");
    } catch (error) {
      if (isNotFoundR2Error(error)) {
        data = { version: 1, courses: [] };
      } else {
        throw error;
      }
    }
  } else {
    data = await readLocalJson(library, "catalog.json").catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return { version: 1, courses: [] };
      throw error;
    });
  }

  const entries = CatalogSchema.parse(data).courses.flatMap((course) =>
    course.tests.map((test) => ({
      paperId: course.id + "/" + test.id,
      title: course.title + " · " + test.label,
      type: test.type,
    })),
  );
  if (!entries.some((p) => p.type === "reading")) entries.push(demo);
  return entries;
}

export async function loadPaper(paperId: string) {
  const entry = (await papers()).find((p) => p.paperId === paperId);
  if (!entry) throw new RequestError("Unknown paperId. Choose an exact ID from list_papers.");
  const [course, name] = entry.paperId.split("/");
  const useR2 = isR2Configured() && entry !== demo;
  const base = entry === demo ? join(root, "samples") : join(library, course);
  const r2Prefix = `local-library/${course}/${name}`;

  const rawQuestions = useR2
    ? await readR2Json(`${r2Prefix}.questions.json`)
    : await readLocalJson(base, name + ".questions.json");
  const test = TestSchema.parse(rawQuestions);
  if (test.type !== entry.type || validateTestInternals(test).some((i) => i.level === "error"))
    throw new RequestError("The paper failed validation. Check the imported questions.");

  return {
    test,
    async key() {
      const rawKey = useR2
        ? await readR2Json(`${r2Prefix}.answers.json`)
        : await readLocalJson(base, name + ".answers.json");
      const key = AnswerKeySchema.parse(rawKey);
      if (validateAgainstAnswers(test, key).some((i) => i.level === "error"))
        throw new RequestError("The answer key does not match this paper.");
      return key;
    },
    async asset(url: string, kind: "audio" | "image") {
      const file = url.slice(1);
      const extension = kind === "image" ? /\.(png|jpe?g|webp)$/i : /\.(mp3|wav|m4a|ogg)$/i;
      if (
        !url.startsWith("/") ||
        !extension.test(file) ||
        !/^[a-z0-9_./-]+$/i.test(file) ||
        file.split("/").some((s) => !s || s === "." || s === "..")
      )
        return;

      if (useR2) {
        if (kind === "audio") return { path: `r2://${file}` };
        const buf = await readR2Binary(file, 2_000_000);
        if (!buf) return { path: `r2://${file}` };
        const mimeType = /\.png$/i.test(file)
          ? "image/png"
          : /\.webp$/i.test(file)
            ? "image/webp"
            : "image/jpeg";
        return {
          path: `r2://${file}`,
          image: { type: "image" as const, data: buf.toString("base64"), mimeType },
        };
      }

      const path = await confined(root, file).catch(() => undefined);
      if (!path) return;
      if (kind === "audio") return { path };
      if ((await stat(path)).size > 2_000_000) return { path };
      const data = (await readFile(path)).toString("base64");
      const mimeType = /\.png$/i.test(path)
        ? "image/png"
        : /\.webp$/i.test(path)
          ? "image/webp"
          : "image/jpeg";
      return {
        path,
        image: { type: "image" as const, data, mimeType },
      };
    },
  };
}

export class RequestError extends Error {}
