import { S3Client } from "@aws-sdk/client-s3";

const MEDIA_EXT_RE = /\.(?:mp3|wav|m4a|ogg|png|jpg|jpeg|webp|gif|svg)$/i;

export function getR2Config() {
  const bucket = process.env.R2_BUCKET?.trim();
  const accessKeyId = process.env.R2_ACCESS_KEY_ID?.trim();
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY?.trim();
  const accountId = process.env.R2_ACCOUNT_ID?.trim();
  const endpoint =
    process.env.R2_ENDPOINT?.trim() ||
    (accountId ? `https://${accountId}.r2.cloudflarestorage.com` : "");

  if (!bucket || !accessKeyId || !secretAccessKey || !endpoint) {
    return null;
  }

  return { bucket, accessKeyId, secretAccessKey, endpoint };
}

export function isR2Configured(): boolean {
  return getR2Config() !== null;
}

let cachedClient: S3Client | null = null;
let cachedEndpoint: string | null = null;

export function getR2Client(): { client: S3Client; bucket: string } | null {
  const config = getR2Config();
  if (!config) return null;

  if (!cachedClient || cachedEndpoint !== config.endpoint) {
    cachedClient = new S3Client({
      region: "auto",
      endpoint: config.endpoint,
      credentials: {
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
      },
      requestChecksumCalculation: "WHEN_REQUIRED",
      responseChecksumValidation: "WHEN_REQUIRED",
    });
    cachedEndpoint = config.endpoint;
  }

  return { client: cachedClient, bucket: config.bucket };
}

/** Allow only course library JSONs and media assets; reject path traversal. */
export function isAllowedR2Key(key: string): boolean {
  if (!key || key.startsWith("/") || key.includes("\\") || key.includes("..")) {
    return false;
  }
  if (/[\x00-\x1f]/.test(key)) {
    return false;
  }
  if (key.startsWith("local-library/") && key.endsWith(".json")) {
    return true;
  }
  return MEDIA_EXT_RE.test(key);
}
