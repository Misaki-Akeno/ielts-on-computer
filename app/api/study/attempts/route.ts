import { NextResponse } from "next/server";
import type { ExamAttempt } from "@/lib/analytics";
import { dbUpsertAttempts, isDatabaseConfigured } from "@/lib/db";
import { UpsertAttemptsBodySchema } from "@/lib/studySchemas";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  if (!isDatabaseConfigured()) {
    return NextResponse.json({ configured: false, saved: 0 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = UpsertAttemptsBodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid attempt payload", details: parsed.error.issues.slice(0, 5) },
      { status: 400 },
    );
  }

  try {
    const saved = await dbUpsertAttempts(parsed.data.attempts as ExamAttempt[]);
    return NextResponse.json({ configured: true, saved });
  } catch (error) {
    console.error("Failed to upsert attempts into Neon:", error);
    return NextResponse.json({ error: "Database write failed" }, { status: 502 });
  }
}
