import { NextResponse } from "next/server";
import type { ExamAttempt } from "@/lib/analytics";
import { dbSubmitAttemptTransaction, isDatabaseConfigured } from "@/lib/db";
import { SubmitExamBodySchema } from "@/lib/studySchemas";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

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

  const parsed = SubmitExamBodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid submission payload", details: parsed.error.issues.slice(0, 5) },
      { status: 400 },
    );
  }

  try {
    await dbSubmitAttemptTransaction(parsed.data.attempt as ExamAttempt);
    return NextResponse.json({
      configured: true,
      submitted: true,
      attemptId: parsed.data.attempt.id,
    });
  } catch (error) {
    console.error("Transactional exam submission failed:", error);
    return NextResponse.json({ error: "Transactional submit failed" }, { status: 502 });
  }
}
