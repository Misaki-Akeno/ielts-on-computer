import { createHash, timingSafeEqual } from "node:crypto";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { NextResponse } from "next/server";
import { createIeltsMcpServer } from "@/mcp/register";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version",
  "Access-Control-Expose-Headers": "Mcp-Session-Id, MCP-Protocol-Version",
};

function sha256(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

function isValidBearerToken(request: Request, expectedToken: string): boolean {
  const auth = request.headers.get("authorization");
  if (!auth) return false;
  const match = /^Bearer\s+(.+)$/i.exec(auth.trim());
  if (!match) return false;
  const provided = match[1].trim();
  if (!provided) return false;
  return timingSafeEqual(sha256(provided), sha256(expectedToken));
}

function withCors(response: Response): Response {
  const headers = new Headers(response.headers);
  for (const [k, v] of Object.entries(CORS_HEADERS)) {
    headers.set(k, v);
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function normalizeAcceptForStatelessPost(request: Request): Request {
  if (request.method !== "POST") return request;
  const accept = request.headers.get("accept") ?? "";
  if (accept.includes("application/json") && accept.includes("text/event-stream")) {
    return request;
  }
  const headers = new Headers(request.headers);
  headers.set("accept", "application/json, text/event-stream");
  return new Request(request.url, {
    method: request.method,
    headers,
    body: request.body,
    // @ts-expect-error Node fetch requires duplex when passing a ReadableStream body
    duplex: "half",
  });
}

async function handleMcpRequest(request: Request): Promise<Response> {
  const expectedToken = process.env.MCP_AUTH_TOKEN?.trim();
  if (!expectedToken) {
    return withCors(
      NextResponse.json(
        {
          jsonrpc: "2.0",
          error: { code: -32000, message: "Remote MCP endpoint is disabled on this deployment." },
          id: null,
        },
        { status: 503 },
      ),
    );
  }

  if (!isValidBearerToken(request, expectedToken)) {
    return withCors(
      NextResponse.json(
        {
          jsonrpc: "2.0",
          error: { code: -32001, message: "Unauthorized: valid Bearer token required." },
          id: null,
        },
        {
          status: 401,
          headers: { "WWW-Authenticate": 'Bearer realm="ielts-mcp"' },
        },
      ),
    );
  }

  if (request.method === "GET") {
    // Stateless Streamable HTTP server does not keep long-lived SSE streams open on serverless functions.
    return withCors(
      NextResponse.json(
        {
          jsonrpc: "2.0",
          error: { code: -32000, message: "Method Not Allowed: use POST for stateless Streamable HTTP MCP." },
          id: null,
        },
        { status: 405, headers: { Allow: "POST, OPTIONS" } },
      ),
    );
  }

  if (request.method === "DELETE") {
    return withCors(new Response(null, { status: 204 }));
  }

  const server = createIeltsMcpServer();
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });

  try {
    await server.connect(transport);
    const normalized = normalizeAcceptForStatelessPost(request);
    const response = await transport.handleRequest(normalized);
    return withCors(response);
  } catch (error) {
    console.error("Remote MCP request error:", error);
    return withCors(
      NextResponse.json(
        {
          jsonrpc: "2.0",
          error: { code: -32603, message: "Internal MCP server error." },
          id: null,
        },
        { status: 500 },
      ),
    );
  } finally {
    await transport.close().catch(() => {});
    await server.close().catch(() => {});
  }
}

export async function POST(request: Request) {
  return handleMcpRequest(request);
}

export async function GET(request: Request) {
  return handleMcpRequest(request);
}

export async function DELETE(request: Request) {
  return handleMcpRequest(request);
}

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}
