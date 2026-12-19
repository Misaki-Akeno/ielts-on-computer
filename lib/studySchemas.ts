import { z } from "zod";
import { TEST_TYPES } from "./schema";

const GroupTypeSchema = z.enum(["tf-ng", "yn-ng", "gap", "mcq", "mcq-multi", "matching"]);

const QuestionCategorySchema = z.enum([
  "judgment",
  "paragraph_matching",
  "heading_matching",
  "map_matching",
  "matching",
  "gap",
  "mcq",
  "mcq_multi",
]);

const QuestionResultSchema = z.object({
  n: z.number().int().min(1).max(200),
  part: z.number().int().min(1).max(20),
  groupType: GroupTypeSchema,
  questionType: QuestionCategorySchema.optional(),
  given: z.string(),
  expected: z.string(),
  correct: z.boolean(),
  blank: z.boolean(),
  lenient: z.boolean(),
});

const PartSummarySchema = z.object({
  part: z.number().int().min(1).max(20),
  correct: z.number().int().min(0),
  total: z.number().int().min(0),
  timeSeconds: z.number().min(0),
});

const AnnotationSchema = z.object({
  part: z.number().int().min(1),
  area: z.enum(["passage", "questions"]),
  start: z.number().int().min(0),
  end: z.number().int().min(0),
});

const NoteSchema = AnnotationSchema.extend({
  id: z.string().min(1).max(200),
  text: z.string().max(10_000),
});

const ReviewStateSchema = z.object({
  responses: z.record(z.string(), z.union([z.string(), z.array(z.string()), z.undefined()])),
  highlights: z.array(AnnotationSchema),
  notes: z.array(NoteSchema),
  flagged: z.array(z.number().int()),
  partTimeMs: z.record(z.string(), z.number()).optional(),
});

export const AttemptPayloadSchema = z.object({
  id: z.string().min(1).max(200),
  paperId: z.string().max(250).optional(),
  title: z.string().min(1).max(300),
  type: z.enum(TEST_TYPES),
  startedAt: z.number(),
  finishedAt: z.number(),
  endedBy: z.enum(["manual", "time"]),
  isPractice: z.boolean(),
  isRedo: z.boolean(),
  raw: z.number().int().min(0),
  total: z.number().int().min(0),
  band: z.number().min(0).max(9),
  totalTimeSeconds: z.number().min(0),
  parts: z.array(PartSummarySchema),
  questions: z.array(QuestionResultSchema),
  reviewState: ReviewStateSchema.optional(),
});

export const MistakePayloadSchema = z.object({
  id: z.string().min(1).max(300),
  paperId: z.string().max(250).optional(),
  testTitle: z.string().min(1).max(300),
  type: z.enum(TEST_TYPES),
  part: z.number().int().min(1).max(20),
  questionNumber: z.number().int().min(1).max(200),
  groupType: GroupTypeSchema,
  questionType: QuestionCategorySchema,
  promptPreview: z.string().max(500),
  expected: z.string().max(500),
  lastGiven: z.string().max(500),
  wrongCount: z.number().int().min(1),
  reviewCount: z.number().int().min(0),
  status: z.enum(["new", "reviewing", "mastered"]),
  note: z.string().max(10_000),
  attemptId: z.string().max(200).optional(),
  addedAt: z.number(),
  lastWrongAt: z.number(),
  lastReviewedAt: z.number().optional(),
});

export const UpsertAttemptsBodySchema = z.object({
  attempts: z.array(AttemptPayloadSchema).min(1).max(500),
});

export const UpsertMistakesBodySchema = z.object({
  mistakes: z.array(MistakePayloadSchema).min(1).max(1000),
  mode: z.enum(["merge", "exact"]).default("merge"),
});
