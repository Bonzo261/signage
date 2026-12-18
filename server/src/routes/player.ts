import fs from "node:fs";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { randomToken, sha256 } from "../auth.js";
import { config } from "../config.js";
import type { Db } from "../db.js";
import { generatePairingCode } from "../pairing.js";
import { playerPackage } from "../player-package.js";
import { manifestVersion } from "../playlist.js";
import { currentPlaylist } from "../presentation-playlist.js";
import { clipPath } from "../storage.js";

/**
 * API voor de spelers (Raspberry Pi's). Een speler meldt zich aan en krijgt een geheim
 * plus een koppelcode. Tot een beheerder die code in de server invoert, krijgt de speler
 * alleen de code terug. Daarna krijgt hij zijn afspeellijst.
 */

type PlayerRow = {
  id: string;
  org_id: string | null;
  pairing_code: string | null;
  pairing_expires_at: Date | null;
  name: string | null;
  presentation_id: string | null;
  clock_enabled: boolean;
  clock_position: string;
  schedule: unknown;
};

async function authPlayer(db: Db, req: FastifyRequest): Promise<PlayerRow | null> {
  const auth = req.headers.authorization ?? "";
  const m = /^Bearer (.+)$/.exec(auth);
  if (!m) return null;
  const { rows } = await db.query("SELECT * FROM players WHERE secret_hash = $1", [sha256(m[1]!)]);
  return rows[0] ?? null;
}

async function newPairingCode(db: Db, playerId: string): Promise<string> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = generatePairingCode();
    try {
      await db.query(
        `UPDATE players SET pairing_code = $2, pairing_expires_at = now() + make_interval(mins => $3) WHERE id = $1`,
        [playerId, code, config.pairingCodeTtlMinutes],
      );
      return code;
    } catch (err) {
      if ((err as { code?: string }).code !== "23505") throw err; // botsing met bestaande code: opnieuw
    }
  }
  throw new Error("Kon geen unieke koppelcode maken");
}

async function agentInfo() {
  const pkg = await playerPackage();
  return pkg ? { version: pkg.version, sha256: pkg.sha256, url: "/install/player.tar.gz" } : null;
}

export async function playerRoutes(app: FastifyInstance, { db }: { db: Db }) {
  // Strenge limiet op aanmelden tegen misbruik; per IP.
  const registerHits = new Map<string, { count: number; reset: number }>();

  app.post("/api/player/register", async (req, reply) => {
    const now = Date.now();
    const hit = registerHits.get(req.ip) ?? { count: 0, reset: now + 60_000 };
    if (now > hit.reset) Object.assign(hit, { count: 0, reset: now + 60_000 });
    hit.count++;
    registerHits.set(req.ip, hit);
    if (hit.count > 10) return reply.code(429).send({ error: "Te veel aanmeldingen, probeer het later opnieuw" });

    const body = z.object({ agentVersion: z.string().max(40).optional() }).safeParse(req.body ?? {});
    const secret = randomToken();
    const { rows } = await db.query(
      "INSERT INTO players (secret_hash, agent_version, last_seen_at, last_ip) VALUES ($1, $2, now(), $3) RETURNING id",
      [sha256(secret), body.success ? body.data.agentVersion : null, req.ip],
    );
    const pairingCode = await newPairingCode(db, rows[0].id);
    return { playerId: rows[0].id, secret, pairingCode };
  });

  app.get("/api/player/manifest", async (req, reply) => {
    const player = await authPlayer(db, req);
    if (!player) return reply.code(401).send({ error: "Onbekende speler; meld opnieuw aan" });

    await db.query("UPDATE players SET last_seen_at = now(), last_ip = $2, agent_version = coalesce($3, agent_version) WHERE id = $1", [
      player.id,
      req.ip,
      (req.headers["x-agent-version"] as string | undefined)?.slice(0, 40) ?? null,
    ]);

    if (!player.org_id) {
      let code = player.pairing_code;
      if (!code || !player.pairing_expires_at || player.pairing_expires_at < new Date()) code = await newPairingCode(db, player.id);
      return { state: "pending", pairingCode: code, agent: await agentInfo() };
    }

    let clips: Array<{ id: string; sha256: string; durationMs: number; url: string; footer: boolean }> = [];
    let urgent = false;
    if (player.presentation_id) {
      const list = await currentPlaylist(db, player.presentation_id, player.org_id, config.timezone);
      urgent = list.urgent !== null;
      clips = list.slides.map((s) => ({
        id: s.id,
        sha256: s.clip_sha!,
        durationMs: s.clip_duration_ms!,
        url: `/api/player/clips/${s.clip_sha}.mp4`,
        footer: s.footer,
      }));
    }
    const clock = { enabled: player.clock_enabled, position: player.clock_position };
    const schedule = player.schedule ?? null;
    return {
      state: "active",
      name: player.name,
      timezone: config.timezone,
      version: manifestVersion({ clips: clips.map((c) => [c.sha256, c.footer]), clock, schedule, urgent }),
      // Bij een spoedmelding schakelt de speler meteen om, zonder de huidige clip af te spelen.
      urgent,
      // Spelersoftware op deze server; wijkt de versie af, dan werkt de speler zichzelf bij.
      agent: await agentInfo(),
      clips,
      clock,
      schedule,
    };
  });

  // De speler meldt wat hij doet; de beheeromgeving toont dat bij Spelers.
  const statusSchema = z.object({
    clipSha: z.string().regex(/^[a-f0-9]{64}$/).nullable().optional(),
    tvOn: z.boolean().nullable().optional(),
    cached: z.number().int().min(0).max(10_000).optional(),
    total: z.number().int().min(0).max(10_000).optional(),
    addresses: z.array(z.string().max(45)).max(5).optional(),
    setupPort: z.number().int().min(0).max(65535).optional(),
    uptimeS: z.number().int().min(0).optional(),
    diskFreeMb: z.number().int().min(0).optional(),
    error: z.string().max(200).nullable().optional(),
  });

  app.post("/api/player/status", async (req, reply) => {
    const player = await authPlayer(db, req);
    if (!player) return reply.code(401).send({ error: "Onbekende speler; meld opnieuw aan" });
    const body = statusSchema.safeParse(req.body ?? {});
    if (!body.success) return reply.code(400).send({ error: "Ongeldige status" });
    await db.query("UPDATE players SET status = $2, status_at = now(), last_seen_at = now(), last_ip = $3 WHERE id = $1", [
      player.id,
      body.data,
      req.ip,
    ]);
    return reply.code(204).send();
  });

  app.get<{ Params: { sha: string } }>("/api/player/clips/:sha.mp4", async (req, reply) => {
    const player = await authPlayer(db, req);
    if (!player?.org_id) return reply.code(401).send({ error: "Niet gekoppeld" });
    const sha = req.params.sha;
    if (!/^[a-f0-9]{64}$/.test(sha)) return reply.code(400).send({ error: "Ongeldige clip" });
    // Alleen clips van de eigen organisatie.
    const own = await db.query("SELECT 1 FROM slides WHERE clip_sha = $1 AND org_id = $2 LIMIT 1", [sha, player.org_id]);
    if (!own.rowCount) return reply.code(404).send({ error: "Clip niet gevonden" });
    const file = clipPath(sha);
    if (!fs.existsSync(file)) return reply.code(404).send({ error: "Clip niet gevonden" });
    return reply.type("video/mp4").header("cache-control", "private, max-age=31536000, immutable").send(fs.createReadStream(file));
  });
}
