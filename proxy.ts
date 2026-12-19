import { NextResponse, type NextRequest } from "next/server";

/**
 * When deployed as the dedicated remote MCP Vercel project (`MCP_ONLY_MODE=true`),
 * Vercel SSO is turned off so Codex / Antigravity can connect with a Bearer token.
 * This proxy blocks EVERY non-MCP route on that domain with 404 so the exam UI,
 * R2 proxy, and study REST APIs remain strictly unreachable outside the SSO-protected exam site.
 */
export function proxy(request: NextRequest) {
  if (process.env.MCP_ONLY_MODE !== "true") {
    return NextResponse.next();
  }

  const { pathname } = request.nextUrl;
  if (pathname === "/api/mcp" || pathname.startsWith("/api/mcp/") || pathname === "/api/health") {
    return NextResponse.next();
  }

  return new NextResponse("Not Found", { status: 404 });
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
