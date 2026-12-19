import { NextResponse } from "next/server";
import { dbExportAll, isDatabaseConfigured } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  if (!isDatabaseConfigured()) {
    return NextResponse.json({ error: "Database is not configured" }, { status: 503 });
  }

  try {
    const data = await dbExportAll();
    return NextResponse.json(
      {
        configured: true,
        activeSession: data.activeSession,
        attempts: data.attempts,
        mistakes: data.mistakes,
        exportedAt: Date.now(),
      },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (error) {
    console.error("Failed to export full backup from Neon:", error);
    return NextResponse.json({ error: "Database export failed" }, { status: 502 });
  }
}
