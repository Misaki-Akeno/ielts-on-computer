import { NextResponse } from "next/server";
import { dbGetActiveSession, dbSaveActiveSession, isDatabaseConfigured } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  if (!isDatabaseConfigured()) {
    return NextResponse.json(
      { configured: false, session: null },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  }
  try {
    const session = await dbGetActiveSession();
    return NextResponse.json(
      { configured: true, session },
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

  if (!body || typeof body !== "object" || !("session" in body)) {
    return NextResponse.json({ error: "Missing session field" }, { status: 400 });
  }

  const session = (body as { session: unknown }).session;
  if (session !== null && typeof session !== "object") {
    return NextResponse.json({ error: "Invalid session payload" }, { status: 400 });
  }

  try {
    await dbSaveActiveSession(session ?? null);
    return NextResponse.json({ configured: true, saved: true });
  } catch (error) {
    console.error("Failed to save active session to Neon:", error);
    return NextResponse.json({ error: "Database write failed" }, { status: 502 });
  }
}

export async function DELETE() {
  if (!isDatabaseConfigured()) {
    return NextResponse.json({ configured: false, deleted: false });
  }
  try {
    await dbSaveActiveSession(null);
    return NextResponse.json({ configured: true, deleted: true });
  } catch (error) {
    console.error("Failed to delete active session from Neon:", error);
    return NextResponse.json({ error: "Database delete failed" }, { status: 502 });
  }
}
