import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.DATABASE_URL ??= process.env.TEST_DATABASE_URL ?? "postgres://signage:signage@localhost:5432/signage_test";
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "signage-test-"));
process.env.ALLOW_SIGNUP = "true";
process.env.PLATFORM_ADMINS = "platform@beheer.nl";
