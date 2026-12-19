import { readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { CatalogSchema } from "../lib/library";
import { AnswerKeySchema, TestSchema, validateAgainstAnswers, validateTestInternals } from "../lib/schema";

const root = join(__dirname, "..", "public");
const library = join(root, "local-library");
const demo = { paperId: "@reading-demo/demo-reading", title: "IELTS Reading demo", type: "reading" as const };

// Only paths constructed from the installed catalog and the bundled demo reach the filesystem.
async function confined(base: string, name: string) {
  const path = await realpath(join(base, name));
  const rel = relative(await realpath(root), path);
  if (isAbsolute(rel) || rel === ".." || rel.startsWith(".." + sep)) throw new Error("Invalid library path.");
  return path;
}

async function json(base: string, name: string) {
  return JSON.parse(await readFile(await confined(base, name), "utf8"));
}

export async function papers() {
  const data = await json(library, "catalog.json").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return { version: 1, courses: [] };
    throw error;
  });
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
  const base = entry === demo ? join(root, "samples") : join(library, course);
  const test = TestSchema.parse(await json(base, name + ".questions.json"));
  if (test.type !== entry.type || validateTestInternals(test).some((i) => i.level === "error"))
    throw new RequestError("The paper failed validation. Check the imported questions.");
  return {
    test,
    async key() {
      const key = AnswerKeySchema.parse(await json(base, name + ".answers.json"));
      if (validateAgainstAnswers(test, key).some((i) => i.level === "error"))
        throw new RequestError("The answer key does not match this paper.");
      return key;
    },
    async asset(url: string, kind: "audio" | "image") {
      const file = url.slice(1);
      const extension = kind === "image" ? /\.(png|jpe?g)$/i : /\.(mp3|wav|m4a|ogg)$/i;
      if (
        !url.startsWith("/") ||
        !extension.test(file) ||
        !/^[a-z0-9_./-]+$/i.test(file) ||
        file.split("/").some((s) => !s || s === "." || s === "..")
      )
        return;
      const path = await confined(root, file).catch(() => undefined);
      if (!path) return;
      if (kind === "audio") return { path };
      if ((await stat(path)).size > 2_000_000) return { path };
      const data = (await readFile(path)).toString("base64");
      return {
        path,
        image: { type: "image" as const, data, mimeType: /\.png$/i.test(path) ? "image/png" : "image/jpeg" },
      };
    },
  };
}

export class RequestError extends Error {}
