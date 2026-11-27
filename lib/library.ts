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
const CatalogSchema = z.object({
  version: z.literal(1),
  courses: z.array(CourseSchema),
});

export type Course = z.infer<typeof CourseSchema>;
export type LibraryTest = z.infer<typeof LibraryTestSchema>;

export async function loadCatalog(signal: AbortSignal): Promise<Course[]> {
  const response = await fetch("/local-library/catalog.json", { signal, cache: "no-store" });
  if (response.status === 404) return [];
  if (!response.ok) throw new Error("Could not load the course library.");
  const catalog = CatalogSchema.safeParse(await response.json());
  if (!catalog.success) throw new Error("The course library catalog is invalid.");
  return catalog.data.courses;
}

export async function loadLibraryTest(course: string, test: string, signal: AbortSignal) {
  async function read(kind: "questions" | "answers") {
    const filename = test + "." + kind + ".json";
    const response = await fetch("/local-library/" + course + "/" + filename, { signal, cache: "no-store" });
    if (!response.ok) throw new Error("Could not load the " + kind + " file.");
    return { filename, text: await response.text() };
  }
  const [questions, answers] = await Promise.all([read("questions"), read("answers")]);
  return { questions, answers };
}
