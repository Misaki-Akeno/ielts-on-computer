import { initStudySchema, isDatabaseConfigured } from "../lib/db";

async function main() {
  if (!isDatabaseConfigured()) {
    console.error("DATABASE_URL is not configured. Check .env.local.");
    process.exit(1);
  }
  await initStudySchema();
  console.log("Neon study schema initialized / migrated successfully.");
}

main().catch((err) => {
  console.error("Failed to initialize Neon study schema:", err);
  process.exit(1);
});
