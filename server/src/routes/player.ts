import fs from "node:fs";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { randomToken, sha256 } from "../auth.js";
import { recordUsage } from "../billing.js";
import { config } from "../config.js";
import type { Db } from "../db.js";
import { generatePairingCode, generateSettingsPin } from "../pairing.js";
import { playerPackage } from "../player-package.js";
import { manifestVersion } from "../playlist.js";
import { loadPlan, resolvePlan } from "../planning.js";
import { recordPlays } from "../plays.js";
import { usesClip } from "../presentation-playlist.js";
import { clipPath, screenshotPath, writeAtomic } from "../storage.js";

/** Opdrachten die de beheerder op afstand aan een speler kan geven. */
export const PLAYER_COMMANDS = ["restart", "reboot", "clear-cache", "tv-on", "tv-off", "screenshot"] as const;
export type PlayerCommand = (typeof PLAYER_COMMANDS)[number];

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
  group_id: string | null;
  presentation_id: string | null;
  /** false: dit scherm toont nooit een klok; anders zoals de presentatie. */
  clock_enabled: boolean;
  /** Stand van het apparaat: auto (standsensor), normaal of omgekeerd (op z'n kop). */
  rotation: string;
  schedule: unknown;
  command: { id: string; type: PlayerCommand } | null;
  capabilities: string[];
  /** Pincode van het instellingenscherm op het apparaat (mogelijkheid "pin"). */
  settings_pin: string | null;
};

/**
 * Wat een speler kan: 'video' (alle spelers), 'web' (live webpagina's), 'pin' (pincode op zijn
 * instellingenscherm), 'planning' (zelf op tijd van dia's en presentatie wisselen, ook zonder internet) en
 * 'plays' (tellen hoe vaak elke dia is getoond).
 */
export const CAPABILITIES = ["video", "web", "pin", "planning", "plays"] as const;

/** Mogelijkheden uit de kop X-Player-Capabilities (bijv. "video,web"), of null als die er niet is. */
export function parseCapabilities(header: string | string[] | undefined): string[] | null {
  if (typeof header !== "string") return null;
  const list = header.split(",").map((c) => c.trim().toLowerCase()).filter((c) => (CAPABILITIES as readonly string[]).includes(c));
  return [...new Set(["video", ...list])].sort();
}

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

    // Voor de facturatie: deze speler was vandaag in gebruik.
    await recordUsage(db, player).catch((err) => console.error("Schermgebruik bijhouden mislukt:", err));

    // Wat de speler kan; oudere spelers sturen dit niet en kunnen alleen video.
    const caps = parseCapabilities(req.headers["x-player-capabilities"]) ?? player.capabilities ?? ["video"];
    if (caps.join(",") !== (player.capabilities ?? []).join(",")) {
      await db.query("UPDATE players SET capabilities = $2 WHERE id = $1", [player.id, caps]);
    }

    if (!player.org_id) {
      let code = player.pairing_code;
      if (!code || !player.pairing_expires_at || player.pairing_expires_at < new Date()) code = await newPairingCode(db, player.id);
      return { state: "pending", pairingCode: code, agent: await agentInfo() };
    }

    // Alles wat dit scherm volgens de planning kan tonen, en wat er nu aan de beurt is.
    const plan = await loadPlan(db, { ...player, org_id: player.org_id, capabilities: caps });
    const { clips, urgent, screen, clock } = resolvePlan(plan, new Date(), config.timezone);
    const planning = caps.includes("planning") ? plan : null;
    // Pincode voor het instellingenscherm: maken zodra een gekoppelde speler ermee overweg kan.
    let settingsPin: string | null = null;
    if (caps.includes("pin")) {
      settingsPin =
        player.settings_pin ??
        (await db.query("UPDATE players SET settings_pin = coalesce(settings_pin, $2) WHERE id = $1 RETURNING settings_pin", [player.id, generateSettingsPin()])).rows[0]
          ?.settings_pin ??
        null;
    }
    const schedule = player.schedule ?? null;
    const rotation = player.rotation ?? "auto";
    return {
      state: "active",
      name: player.name,
      timezone: config.timezone,
      version: manifestVersion({ clips: clips.map((c) => [c.sha256, c.footer, c.clock, c.web ?? null]), clock, schedule, urgent, screen, rotation, planning }),
      // Bij een spoedmelding schakelt de speler meteen om, zonder de huidige clip af te spelen.
      urgent,
      // Spelersoftware op deze server; wijkt de versie af, dan werkt de speler zichzelf bij.
      agent: await agentInfo(),
      // Wat er nu op het scherm hoort. Een speler met "planning" kiest dit zelf uit `plan`.
      clips: clips.map(({ when: _, ...c }) => c),
      clock,
      schedule,
      // Staand scherm: de clips zijn al gedraaid; de speler draait alleen de klok mee.
      screen,
      // Stand van het apparaat (Android-speler): auto, normaal of omgekeerd.
      rotation,
      // Alleen voor een speler die erom vraagt; niet in `version`, want er verandert niets aan het beeld.
      ...(settingsPin ? { settingsPin } : {}),
      ...(planning ? { plan: planning } : {}),
      // Opdracht van de beheerder (herstarten, schermafbeelding, enz.); niet in `version`.
      command: player.command ? { id: player.command.id, type: player.command.type } : null,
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
    // Wachtwoord van de hotspot en de instelpagina; een speler zonder instelpagina stuurt het niet.
    setupPassword: z.string().max(63).nullable().optional(),
    uptimeS: z.number().int().min(0).optional(),
    diskFreeMb: z.number().int().min(0).optional(),
    error: z.string().max(200).nullable().optional(),
    // Afgehandelde opdracht uit het manifest.
    commandDone: z.object({ id: z.string().max(64), ok: z.boolean(), message: z.string().max(200).nullable().optional() }).nullable().optional(),
  });

  app.post("/api/player/status", async (req, reply) => {
    const player = await authPlayer(db, req);
    if (!player) return reply.code(401).send({ error: "Onbekende speler; meld opnieuw aan" });
    const body = statusSchema.safeParse(req.body ?? {});
    if (!body.success) return reply.code(400).send({ error: "Ongeldige status" });
    const { commandDone, setupPassword, ...status } = body.data;
    await db.query("UPDATE players SET status = $2, status_at = now(), last_seen_at = now(), last_ip = $3 WHERE id = $1", [player.id, status, req.ip]);
    // Kon de speler het niet lezen, dan blijft het laatst bekende staan.
    if (setupPassword) await db.query("UPDATE players SET setup_password = $2 WHERE id = $1 AND setup_password IS DISTINCT FROM $2", [player.id, setupPassword]);
    if (commandDone) {
      // Alleen de openstaande opdracht afsluiten; een nieuwere opdracht blijft staan.
      await db.query(
        `UPDATE players SET command = NULL,
                command_result = jsonb_build_object('id', command->>'id', 'type', command->>'type', 'ok', $3::boolean, 'message', $4::text, 'at', now())
          WHERE id = $1 AND command->>'id' = $2`,
        [player.id, commandDone.id, commandDone.ok, commandDone.message ?? null],
      );
    }
    return reply.code(204).send();
  });

  // Hoe vaak elke dia is getoond, als totaal per dag (voor het afspeelrapport).
  const playsSchema = z.object({
    plays: z
      .array(z.object({ day: z.string().max(10), slideId: z.string().uuid(), plays: z.number().int().min(1).max(2_000_000_000), ms: z.number().int().min(0) }))
      .max(1000),
  });

  app.post("/api/player/plays", async (req, reply) => {
    const player = await authPlayer(db, req);
    if (!player?.org_id) return reply.code(401).send({ error: "Niet gekoppeld" });
    const body = playsSchema.safeParse(req.body ?? {});
    if (!body.success) return reply.code(400).send({ error: "Ongeldige aantallen" });
    await recordPlays(db, { id: player.id, org_id: player.org_id }, body.data.plays);
    return reply.code(204).send();
  });

  // Schermafbeelding van wat er nu op de tv staat (opdracht "screenshot"): een JPEG van hoogstens 3 MB.
  app.addContentTypeParser("image/jpeg", { parseAs: "buffer", bodyLimit: 3 * 1024 * 1024 }, (_req, body, done) => done(null, body));
  app.post("/api/player/screenshot", async (req, reply) => {
    const player = await authPlayer(db, req);
    if (!player?.org_id) return reply.code(401).send({ error: "Niet gekoppeld" });
    const body = req.body as Buffer;
    if (!Buffer.isBuffer(body) || body.length < 100 || body[0] !== 0xff || body[1] !== 0xd8) return reply.code(400).send({ error: "Geen JPEG" });
    await writeAtomic(screenshotPath(player.id), body);
    await db.query("UPDATE players SET screenshot_at = now() WHERE id = $1", [player.id]);
    return reply.code(204).send();
  });

  app.get<{ Params: { sha: string } }>("/api/player/clips/:sha.mp4", async (req, reply) => {
    const player = await authPlayer(db, req);
    if (!player?.org_id) return reply.code(401).send({ error: "Niet gekoppeld" });
    const sha = req.params.sha;
    if (!/^[a-f0-9]{64}$/.test(sha)) return reply.code(400).send({ error: "Ongeldige clip" });
    // Alleen clips van de eigen organisatie.
    const own = await db.query(`SELECT 1 FROM slides WHERE org_id = $2 AND ${usesClip(1)} LIMIT 1`, [sha, player.org_id]);
    if (!own.rowCount) return reply.code(404).send({ error: "Clip niet gevonden" });
    const file = clipPath(sha);
    if (!fs.existsSync(file)) return reply.code(404).send({ error: "Clip niet gevonden" });
    return reply.type("video/mp4").header("cache-control", "private, max-age=31536000, immutable").send(fs.createReadStream(file));
  });
}
