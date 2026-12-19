import { fileURLToPath } from "node:url";

// A global client may launch us from any workspace. Load this project's tsconfig.
process.chdir(fileURLToPath(new URL("../", import.meta.url)));
const { require: load } = await import("tsx/cjs/api");
load("./server.ts", import.meta.url);
