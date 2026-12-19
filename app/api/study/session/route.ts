import { NextResponse } from "next/server";
import {
  dbDeleteActiveSession,
  dbGetActiveSessionRecord,
  dbSaveActiveSessionVersioned,
  isDatabaseConfigured,
} from "@/lib/db";
import { SaveActiveSessionBodySchema } from "@/lib/studySchemas";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  if (!isDatabaseConfigured()) {
    return NextResponse.json(
      { configured: false, session: null, attemptId: null, version: 0 },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  }
  try {
    const rec = await dbGetActiveSessionRecord();
    return NextResponse.json(
      {
        configured: true,
        session: rec?.payload ?? null,
        attemptId: rec?.attemptId ?? null,
        version: rec?.version ?? 0,
        updatedAt: rec?.updatedAt ?? null,
      },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (error) {
    console.error("Failed to load active session from Neon:", error);
    return NextResponse.json({ error: "Database read failed" }, { status: 502 });
  }
}

export async function PUT(request: Request) {
  if (!isDatabaseConfigured()) {
    return NextResponse.json({ configured: false, saved: false });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = SaveActiveSessionBodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid active session payload", details: parsed.error.issues.slice(0, 5) },
      { status: 400 },
    );
  }

  try {
    const result = await dbSaveActiveSessionVersioned({
      attemptId: parsed.data.attemptId,
      version: parsed.data.version,
      payload: parsed.data.session,
      forceReplace: parsed.data.forceReplace,
    });

    if (result.conflict) {
      return NextResponse.json(
        {
          configured: true,
          ...result,
          error: "另一台设备或标签页已经开始了新的考试，当前自动保存已暂停以防互相覆盖。",
        },
        { status: 409 },
      );
    }

    return NextResponse.json({ configured: true, ...result });
  } catch (error) {
    console.error("Failed to save active session to Neon:", error);
    return NextResponse.json({ error: "Database write failed" }, { status: 502 });
  }
}

export async function DELETE(request: Request) {
  if (!isDatabaseConfigured()) {
    return NextResponse.json({ configured: false, deleted: false });
  }
  const url = new URL(request.url);
  const attemptId = url.searchParams.get("attemptId")?.trim() || undefined;
  try {
    const deleted = await dbDeleteActiveSession(attemptId);
    return NextResponse.json({ configured: true, deleted });
  } catch (error) {
    console.error("Failed to delete active session from Neon:", error);
    return NextResponse.json({ error: "Database delete failed" }, { status: 502 });
  }
}
