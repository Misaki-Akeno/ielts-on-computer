import { z } from "zod";
import { TEST_TYPES } from "./schema";

const Id = z.string().regex(/^[a-z0-9][a-z0-9-]*$/);
const LibraryTestSchema = z.object({
  id: Id,
  label: z.string().min(1),
  type: z.enum(TEST_TYPES),
});
const CourseSchema = z.object({
  id: Id,
  title: z.string().min(1),
  tests: z.array(LibraryTestSchema),
});
export const CatalogSchema = z.object({
  version: z.literal(1),
  courses: z.array(CourseSchema),
});

export type Course = z.infer<typeof CourseSchema>;
export type LibraryTest = z.infer<typeof LibraryTestSchema>;

const READING_DEMO: Course = {
  id: "@reading-demo",
  title: "IELTS Reading demo",
  tests: [{ id: "demo-reading", label: "Demo test", type: "reading" }],
};

export async function loadCatalog(signal: AbortSignal): Promise<Course[]> {
  const response = await fetch("/local-library/catalog.json", { signal, cache: "no-store" });
  if (response.status === 404) return [READING_DEMO];
  if (!response.ok) throw new Error("Could not load the course library.");
  const catalog = CatalogSchema.safeParse(await response.json());
  if (!catalog.success) throw new Error("The course library catalog is invalid.");
  const courses = catalog.data.courses;
  return courses.some((course) => course.tests.some((test) => test.type === "reading"))
    ? courses
    : [...courses, READING_DEMO];
}

export async function loadLibraryTest(course: string, test: string, signal: AbortSignal) {
  const directory = course === READING_DEMO.id && test === READING_DEMO.tests[0].id
    ? "/samples/"
    : "/local-library/" + course + "/";
  async function read(kind: "questions" | "answers") {
    const filename = test + "." + kind + ".json";
    const response = await fetch(directory + filename, { signal, cache: "no-store" });
    if (!response.ok) throw new Error("Could not load the " + kind + " file.");
    return response.text();
  }
  const [questions, answers] = await Promise.all([read("questions"), read("answers")]);
  return { questions, answers };
}
