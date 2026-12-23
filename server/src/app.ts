import cookie from "@fastify/cookie";
import formbody from "@fastify/formbody";
import multipart from "@fastify/multipart";
import Fastify, { type FastifyInstance } from "fastify";
import qs from "node:querystring";
import type { Db } from "./db.js";
import { brandRoutes } from "./brand.js";
import { adminRoutes } from "./routes/admin.js";
import { apiRoutes } from "./routes/api.js";
import { installRoutes } from "./routes/install.js";
import { passwordRoutes } from "./routes/password.js";
import { playerRoutes } from "./routes/player.js";
import { siteRoutes } from "./routes/site.js";
import { sharePublicRoutes } from "./routes/share.js";
import { supportPublicRoutes } from "./routes/support.js";

export async function buildApp(db: Db, opts: { logger?: boolean } = {}): Promise<FastifyInstance> {
  const app = Fastify({ logger: opts.logger ?? false, trustProxy: true, bodyLimit: 1024 * 1024 });
  await app.register(cookie);
  // querystring.parse geeft herhaalde velden (zoals 'days') als array terug.
  await app.register(formbody, { parser: (s) => qs.parse(s) });
  await app.register(multipart, { limits: { fileSize: 20 * 1024 * 1024, files: 1 } });

  // CSRF-bescherming voor de beheerinterface: formulieren alleen accepteren vanaf onze eigen pagina's.
  app.addHook("onRequest", async (req, reply) => {
    if (req.method !== "POST" || req.url.startsWith("/api/")) return;
    const source = req.headers.origin ?? req.headers.referer;
    if (!source) return;
    try {
      if (new URL(source).host !== req.headers.host) return reply.code(403).send("Verzoek geweigerd");
    } catch {
      return reply.code(403).send("Verzoek geweigerd");
    }
  });

  app.get("/healthz", async () => {
    await db.query("SELECT 1");
    return { ok: true };
  });

  await app.register(brandRoutes);
  await app.register(installRoutes);
  await app.register(playerRoutes, { db });
  await app.register(apiRoutes, { db });
  await app.register(siteRoutes, { db });
  // Deellinks voor review: /bekijk/<token>, zonder inloggen.
  await app.register(sharePublicRoutes, { db });
  // Storing melden via de QR-code op de sticker: /storing/<code>, zonder inloggen.
  await app.register(supportPublicRoutes, { db });
  // Wachtwoord vergeten: link per mail, zonder inloggen.
  await app.register(passwordRoutes, { db });
  await app.register(adminRoutes, { db });
  return app;
}
