import { NextResponse } from "next/server";
import type { MistakeItem } from "@/lib/analytics";
import { dbUpsertMistakes, isDatabaseConfigured } from "@/lib/db";
import { UpsertMistakesBodySchema } from "@/lib/studySchemas";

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

  const parsed = UpsertMistakesBodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid mistake payload", details: parsed.error.issues.slice(0, 5) },
      { status: 400 },
    );
  }

  try {
    const saved = await dbUpsertMistakes(parsed.data.mistakes as MistakeItem[], parsed.data.mode);
    return NextResponse.json({ configured: true, saved });
  } catch (error) {
    console.error("Failed to upsert mistakes into Neon:", error);
    return NextResponse.json({ error: "Database write failed" }, { status: 502 });
  }
}
