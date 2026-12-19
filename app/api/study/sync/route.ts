import { NextResponse } from "next/server";
import { dbGetActiveSession, dbListAttempts, dbListMistakes, isDatabaseConfigured } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  if (!isDatabaseConfigured()) {
    return NextResponse.json(
      { configured: false, activeSession: null, attempts: [], mistakes: [], serverTime: Date.now() },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  }

  try {
    const [activeSession, attempts, mistakes] = await Promise.all([
      dbGetActiveSession(),
      dbListAttempts({ limit: 500 }),
      dbListMistakes({ limit: 1000 }),
    ]);
    return NextResponse.json(
      { configured: true, activeSession, attempts, mistakes, serverTime: Date.now() },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (error) {
    console.error("Failed to fetch study data from Neon:", error);
    return NextResponse.json({ error: "Database sync failed" }, { status: 502 });
  }
}
