import { NextResponse } from "next/server";
import { z } from "zod";
import type { ExamAttempt, MistakeItem } from "@/lib/analytics";
import {
  dbClearAllStudyData,
  dbGetActiveSession,
  dbSaveActiveSession,
  dbUpsertAttempts,
  dbUpsertMistakes,
  isDatabaseConfigured,
} from "@/lib/db";
import { AttemptPayloadSchema, MistakePayloadSchema } from "@/lib/studySchemas";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ImportBodySchema = z.object({
  mode: z.enum(["merge", "replace"]).default("merge"),
  activeSession: z.record(z.string(), z.unknown()).nullable().optional(),
  history: z.array(AttemptPayloadSchema).max(1000).default([]),
  mistakes: z.array(MistakePayloadSchema).max(2000).default([]),
});

export async function POST(request: Request) {
  if (!isDatabaseConfigured()) {
    return NextResponse.json({ error: "Database is not configured" }, { status: 503 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = ImportBodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "备份数据结构校验失败", details: parsed.error.issues.slice(0, 5) },
      { status: 400 },
    );
  }

  const { mode, activeSession, history, mistakes } = parsed.data;

  try {
    if (mode === "replace") {
      await dbClearAllStudyData();
    }

    const attemptsImported = await dbUpsertAttempts(history as ExamAttempt[]);
    const mistakesImported = await dbUpsertMistakes(
      mistakes as MistakeItem[],
      mode === "replace" ? "exact" : "merge",
    );

    let restoredSession = false;
    if (activeSession) {
      const existing = mode === "replace" ? null : await dbGetActiveSession();
      if (!existing) {
        await dbSaveActiveSession(activeSession);
        restoredSession = true;
      }
    }

    return NextResponse.json({
      configured: true,
      attemptsImported,
      mistakesImported,
      restoredSession,
    });
  } catch (error) {
    console.error("Failed to import study backup into Neon:", error);
    return NextResponse.json({ error: "Database import failed" }, { status: 502 });
  }
}
