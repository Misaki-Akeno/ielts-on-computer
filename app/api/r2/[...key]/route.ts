import { GetObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { NextResponse } from "next/server";
import { getR2Client, isAllowedR2Key } from "@/lib/r2";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PRESIGN_EXPIRES_SECONDS = 3600;

type RouteContext = {
  params: Promise<{ key: string[] }>;
};

async function handleRequest(context: RouteContext, method: "GET" | "HEAD") {
  const { key: segments } = await context.params;
  const objectKey = segments.join("/");

  if (!isAllowedR2Key(objectKey)) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const r2 = getR2Client();
  if (!r2) {
    return NextResponse.json({ error: "R2 storage is not configured" }, { status: 404 });
  }

  // Serve small library JSON files directly through Next.js (no R2 CORS needed for fetch()).
  if (objectKey.endsWith(".json")) {
    try {
      const response = await r2.client.send(
        new GetObjectCommand({
          Bucket: r2.bucket,
          Key: objectKey,
        }),
      );
      const body = method === "HEAD" ? null : await response.Body?.transformToString("utf-8");
      return new NextResponse(body, {
        status: 200,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "private, no-store",
        },
      });
    } catch (error) {
      const status = (error as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode;
      const name = (error as { name?: string })?.name;
      if (status === 404 || name === "NoSuchKey" || name === "NotFound") {
        return NextResponse.json({ error: "Not found" }, { status: 404 });
      }
      console.error("Failed to read JSON from R2:", objectKey, error);
      return NextResponse.json({ error: "Storage error" }, { status: 502 });
    }
  }

  // Redirect audio/image assets to a short-lived presigned R2 URL so the browser
  // streams directly from Cloudflare R2 with full HTTP Range support and zero Vercel bandwidth.
  try {
    const command = new GetObjectCommand({
      Bucket: r2.bucket,
      Key: objectKey,
    });
    const signedUrl = await getSignedUrl(r2.client, command, {
      expiresIn: PRESIGN_EXPIRES_SECONDS,
    });

    return new NextResponse(null, {
      status: 307,
      headers: {
        Location: signedUrl,
        "Cache-Control": "private, max-age=1800",
      },
    });
  } catch (error) {
    console.error("Failed to sign R2 URL:", objectKey, error);
    return NextResponse.json({ error: "Storage error" }, { status: 502 });
  }
}

export async function GET(_request: Request, context: RouteContext) {
  return handleRequest(context, "GET");
}

export async function HEAD(_request: Request, context: RouteContext) {
  return handleRequest(context, "HEAD");
}
