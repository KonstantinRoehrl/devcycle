#!/usr/bin/env node
// Forwarding stub, kept until #608 (docs/design/README.md § 20.3): this script is src/measure/refresh-observed-models.mjs.
// The moved script runs only as the entry, so the stub names it as one before loading it.
import { fileURLToPath } from "node:url";

process.argv[1] = fileURLToPath(new URL("../src/measure/refresh-observed-models.mjs", import.meta.url));
await import("../src/measure/refresh-observed-models.mjs");
