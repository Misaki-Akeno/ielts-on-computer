import { NextResponse } from "next/server";
import { isDatabaseConfigured } from "@/lib/db";
import { isR2Configured } from "@/lib/r2";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json(
    {
      ok: true,
      mode: process.env.MCP_ONLY_MODE === "true" ? "mcp-only" : "full",
      r2Configured: isR2Configured(),
      databaseConfigured: isDatabaseConfigured(),
      mcpAuthConfigured: Boolean(process.env.MCP_AUTH_TOKEN?.trim()),
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
