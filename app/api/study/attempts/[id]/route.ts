import { NextResponse } from "next/server";
import { dbDeleteAttempt, isDatabaseConfigured } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = {
  params: Promise<{ id: string }>;
};

export async function DELETE(_request: Request, context: RouteContext) {
  if (!isDatabaseConfigured()) {
    return NextResponse.json({ configured: false, deleted: false });
  }

  const { id } = await context.params;
  if (!id || id.length > 200) {
    return NextResponse.json({ error: "Invalid attempt id" }, { status: 400 });
  }

  try {
    const deleted = await dbDeleteAttempt(decodeURIComponent(id));
    return NextResponse.json({ configured: true, deleted });
  } catch (error) {
    console.error("Failed to delete attempt from Neon:", error);
    return NextResponse.json({ error: "Database delete failed" }, { status: 502 });
  }
}
