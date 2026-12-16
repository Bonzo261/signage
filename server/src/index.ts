import { buildApp } from "./app.js";
import { config } from "./config.js";
import { createPool } from "./db.js";
import { migrate } from "./migrate.js";
import { ensureDirs } from "./storage.js";

const db = createPool();
await migrate(db);
await ensureDirs();
const app = await buildApp(db, { logger: true });
await app.listen({ port: config.port, host: config.host });

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, async () => {
    await app.close();
    await db.end();
    process.exit(0);
  });
}
