import { NextResponse } from "next/server";
import type { ExamAttempt, MistakeItem } from "@/lib/analytics";
import { dbImportBackupTransaction, isDatabaseConfigured } from "@/lib/db";
import { ImportBackupBodySchema } from "@/lib/studySchemas";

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

  const parsed = ImportBackupBodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "备份数据结构校验失败", details: parsed.error.issues.slice(0, 5) },
      { status: 400 },
    );
  }

  try {
    const summary = await dbImportBackupTransaction({
      mode: parsed.data.mode,
      activeSession: parsed.data.activeSession ?? null,
      history: parsed.data.history as ExamAttempt[],
      mistakes: parsed.data.mistakes as MistakeItem[],
    });

    return NextResponse.json({
      configured: true,
      ...summary,
    });
  } catch (error) {
    console.error("Transactional backup import failed (rolled back):", error);
    return NextResponse.json(
      { error: "导入事务失败，原有数据已完整回滚未受影响。" },
      { status: 502 },
    );
  }
}
