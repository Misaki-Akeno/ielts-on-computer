import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { extname, join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { ListObjectsV2Command, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const PUBLIC_DIR = join(ROOT, "public");
const EXCLUDED_TOP_DIRS = new Set(["samples"]);

const MIME_TYPES = {
  ".json": "application/json; charset=utf-8",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".m4a": "audio/mp4",
  ".ogg": "audio/ogg",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
};

async function loadEnvFile(filename) {
  try {
    const raw = await readFile(join(ROOT, filename), "utf8");
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq < 0) continue;
      const key = trimmed.slice(0, eq).trim();
      let value = trimmed.slice(eq + 1).trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      if (!(key in process.env)) {
        process.env[key] = value;
      }
    }
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
}

async function collectFiles(dir, prefix = "") {
  const entries = await readdir(dir, { withFileTypes: true });
  const results = [];
  for (const entry of entries) {
    if (!prefix && entry.isDirectory() && EXCLUDED_TOP_DIRS.has(entry.name)) {
      continue;
    }
    const fullPath = join(dir, entry.name);
    const key = prefix ? posix.join(prefix, entry.name) : entry.name;
    if (entry.isDirectory()) {
      results.push(...(await collectFiles(fullPath, key)));
    } else if (entry.isFile()) {
      const ext = extname(entry.name).toLowerCase();
      if (ext in MIME_TYPES) {
        results.push({ fullPath, key, contentType: MIME_TYPES[ext] });
      }
    }
  }
  return results;
}

async function listExistingObjects(client, bucket) {
  const existing = new Map();
  let continuationToken;
  do {
    const response = await client.send(
      new ListObjectsV2Command({
        Bucket: bucket,
        ContinuationToken: continuationToken,
      }),
    );
    for (const obj of response.Contents ?? []) {
      if (obj.Key) {
        existing.set(obj.Key, {
          etag: (obj.ETag ?? "").replaceAll('"', ""),
          size: obj.Size ?? -1,
        });
      }
    }
    continuationToken = response.IsTruncated ? response.NextContinuationToken : undefined;
  } while (continuationToken);
  return existing;
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const dryRun = args.has("--dry-run");
  const force = args.has("--force");

  await loadEnvFile(".env.local");
  await loadEnvFile(".env");

  const bucket = process.env.R2_BUCKET?.trim();
  const accessKeyId = process.env.R2_ACCESS_KEY_ID?.trim();
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY?.trim();
  const accountId = process.env.R2_ACCOUNT_ID?.trim();
  const endpoint =
    process.env.R2_ENDPOINT?.trim() ||
    (accountId ? `https://${accountId}.r2.cloudflarestorage.com` : "");

  if (!bucket || !accessKeyId || !secretAccessKey || !endpoint) {
    throw new Error(
      "Missing R2 configuration. Set R2_ACCOUNT_ID, R2_BUCKET, R2_ACCESS_KEY_ID, and R2_SECRET_ACCESS_KEY in .env.local.",
    );
  }

  const client = new S3Client({
    region: "auto",
    endpoint,
    credentials: { accessKeyId, secretAccessKey },
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
  });

  const localFiles = await collectFiles(PUBLIC_DIR);
  if (localFiles.length === 0) {
    console.log("No local library or media files found under public/.");
    return;
  }

  console.log(`Found ${localFiles.length} local files. Checking bucket "${bucket}"...`);
  const existing = await listExistingObjects(client, bucket);

  let uploaded = 0;
  let skipped = 0;
  let totalBytes = 0;
  const toUpload = [];

  for (const file of localFiles) {
    const buffer = await readFile(file.fullPath);
    const md5 = createHash("md5").update(buffer).digest("hex");
    const remote = existing.get(file.key);

    if (!force && remote && remote.etag === md5 && remote.size === buffer.length) {
      skipped++;
      continue;
    }

    const sizeMB = (buffer.length / (1024 * 1024)).toFixed(2);
    if (dryRun) {
      console.log(`[dry-run] upload ${file.key} (${sizeMB} MB)`);
      uploaded++;
      totalBytes += buffer.length;
      continue;
    }

    toUpload.push({ file, buffer, sizeMB });
  }

  if (!dryRun && toUpload.length > 0) {
    const CONCURRENCY = 6;
    let cursor = 0;
    const worker = async () => {
      while (cursor < toUpload.length) {
        const idx = cursor++;
        const { file, buffer, sizeMB } = toUpload[idx];
        await client.send(
          new PutObjectCommand({
            Bucket: bucket,
            Key: file.key,
            Body: buffer,
            ContentType: file.contentType,
          }),
        );
        uploaded++;
        totalBytes += buffer.length;
        console.log(`[${uploaded}/${toUpload.length}] Uploaded ${file.key} (${sizeMB} MB)`);
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, toUpload.length) }, worker));
  }

  const totalMB = (totalBytes / (1024 * 1024)).toFixed(2);
  console.log(
    `Done. Uploaded: ${uploaded} (${totalMB} MB), skipped unchanged: ${skipped}.`,
  );
}

main().catch((error) => {
  console.error(error?.message || error);
  process.exitCode = 1;
});
