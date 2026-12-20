import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const [id, title, source] = process.argv.slice(2);
const validId = (value) => /^[a-z0-9][a-z0-9-]*$/.test(value);
const root = fileURLToPath(new URL("../public/local-library/", import.meta.url));
const catalogPath = join(root, "catalog.json");

async function writeCompleteFile(path, contents) {
  const temporary = path + "." + process.pid + ".tmp";
  try {
    await writeFile(temporary, contents, "utf8");
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

async function main() {
  if (!id || !validId(id) || !title?.trim() || !source) {
    throw new Error("Usage: npm run library:add -- <course-id> <course-title> <source-folder>");
  }
  const entries = (await readdir(source)).filter((name) => name.endsWith(".questions.json"));
  if (entries.length === 0) throw new Error("No .questions.json files were found in " + source);

  const pairs = await Promise.all(entries.map(async (questionsFile) => {
    const stem = questionsFile.slice(0, -".questions.json".length);
    const answersFile = stem + ".answers.json";
    if (!validId(stem)) throw new Error("Use lowercase letters, digits, and hyphens in " + questionsFile);
    const [questions, answers] = await Promise.all(
      [questionsFile, answersFile].map((name) => readFile(join(source, name), "utf8")),
    );
    const paper = JSON.parse(questions);
    const key = JSON.parse(answers);
    if (paper.formatVersion !== 1 || !["listening", "reading"].includes(paper.type)
      || key.formatVersion !== 1 || !key.answers || typeof key.answers !== "object") {
      throw new Error("Incompatible test files for " + stem);
    }
    const label = stem.replace(/-(?:listening|reading)$/, "").replaceAll("-", " ").replace(/\b[a-z]/g, (c) => c.toUpperCase());
    return { questionsFile, answersFile, questions, answers, entry: { id: stem, label, type: paper.type } };
  }));
  pairs.sort((a, b) => a.entry.label.localeCompare(b.entry.label, "en", { numeric: true }));

  const catalog = await readFile(catalogPath, "utf8").then(JSON.parse, (error) => {
    if (error.code === "ENOENT") return { version: 1, courses: [] };
    throw error;
  });
  if (catalog.version !== 1 || !Array.isArray(catalog.courses)) throw new Error("Invalid course library catalog.");
  const dest = join(root, id);
  await mkdir(dest, { recursive: true });
  await Promise.all(pairs.flatMap((pair) => [
    writeCompleteFile(join(dest, pair.questionsFile), pair.questions),
    writeCompleteFile(join(dest, pair.answersFile), pair.answers),
  ]));
  const course = { id, title: title.trim(), tests: pairs.map(({ entry }) => entry) };
  const previous = catalog.courses.findIndex((entry) => entry.id === id);
  if (previous < 0) catalog.courses.push(course);
  else catalog.courses[previous] = course;
  catalog.courses.sort((a, b) => {
    const am = /^cambridge-(\d+)(-gt)?$/.exec(a.id);
    const bm = /^cambridge-(\d+)(-gt)?$/.exec(b.id);
    if (am && bm) {
      const diff = Number(bm[1]) - Number(am[1]);
      if (diff !== 0) return diff;
      return (am[2] ? 1 : 0) - (bm[2] ? 1 : 0);
    }
    if (am) return -1;
    if (bm) return 1;
    return a.title.localeCompare(b.title, "en", { numeric: true });
  });
  await writeCompleteFile(catalogPath, JSON.stringify(catalog, null, 2) + "\n");
  console.log("Added " + course.title + " (" + pairs.length + " tests).");
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
