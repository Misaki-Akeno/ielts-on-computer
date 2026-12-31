import { NextResponse } from "next/server";
import type { ExamAttempt } from "@/lib/analytics";
import { dbListAttemptSummaries, dbUpsertAttempts, isDatabaseConfigured } from "@/lib/db";
import { TEST_TYPES, type TestType } from "@/lib/schema";
import { UpsertAttemptsBodySchema } from "@/lib/studySchemas";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  if (!isDatabaseConfigured()) {
    return NextResponse.json(
      { configured: false, attempts: [] },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  }

  const { searchParams } = new URL(request.url);
  const rawType = searchParams.get("type");
  let type: TestType | undefined;
  if (rawType !== null && rawType !== "") {
    if (!TEST_TYPES.includes(rawType as TestType)) {
      return NextResponse.json({ error: "Invalid test type" }, { status: 400 });
    }
    type = rawType as TestType;
  }

  try {
    const attempts = await dbListAttemptSummaries({ type, limit: 2000 });
    return NextResponse.json(
      { configured: true, attempts },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (error) {
    console.error("Failed to list attempt summaries from Neon:", error);
    return NextResponse.json({ error: "Database read failed" }, { status: 502 });
  }
}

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
