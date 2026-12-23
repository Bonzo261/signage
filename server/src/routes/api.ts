import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { randomToken, sha256 } from "../auth.js";
import { config } from "../config.js";
import type { Db } from "../db.js";
import { uuid } from "./common.js";
import { formatPrice, parsePrices, requeueMenuSlides } from "../menu.js";

/**
 * API voor andere systemen (kassa, planning, alarm): een spoedmelding starten en stoppen, en
 * zien welke presentaties en schermen er zijn. Een beheerder maakt een API-sleutel aan bij
 * Koppelingen; die sleutel hoort bij één organisatie.
 */

/** Naam van de dia die de API maakt voor een spoedmelding met eigen tekst. */
export const API_SLIDE_LABEL = "Spoedmelding (via API)";

/** Nieuwe sleutel: "dlp_" plus 32 willekeurige tekens. Alleen de hash wordt bewaard. */
export function newApiKey(): { key: string; hash: string; prefix: string } {
  const key = `dlp_${randomToken(24)}`;
  return { key, hash: sha256(key), prefix: key.slice(0, 8) };
}

async function authKey(db: Db, req: FastifyRequest): Promise<string | null> {
  const header = req.headers.authorization ?? "";
  const key = /^Bearer (.+)$/.exec(header)?.[1] ?? (req.headers["x-api-key"] as string | undefined);
  if (!key) return null;
  const { rows } = await db.query("UPDATE api_keys SET last_used_at = now() WHERE key_hash = $1 RETURNING org_id", [sha256(key.trim())]);
  return rows[0]?.org_id ?? null;
}

const urgentSchema = z
  .object({
    // Een presentatie-id, of "all" (standaard) voor alle presentaties van de organisatie.
    presentation: z.union([uuid, z.literal("all")]).optional(),
    // Een bestaande dia om te tonen ...
    slide: uuid.optional(),
    // ... of een tekst: dan maakt de server er zelf een mededeling van.
    text: z.string().trim().min(1).max(200).optional(),
    subtext: z.string().trim().max(300).optional(),
    // Hoe lang; zonder = tot hij gestopt wordt.
    minutes: z.number().int().min(1).max(7 * 24 * 60).optional(),
  })
  .refine((b) => Boolean(b.slide) !== Boolean(b.text), { message: "Geef óf slide óf text mee." });

export async function apiRoutes(app: FastifyInstance, { db }: { db: Db }) {
  const fail = (reply: FastifyReply, code: number, error: string) => reply.code(code).send({ error });

  /** Presentaties waar het verzoek over gaat; null als een opgegeven id niet van deze organisatie is. */
  async function targetPresentations(orgId: string, presentation: string | undefined): Promise<string[] | null> {
    if (presentation && presentation !== "all") {
      const own = await db.query("SELECT id FROM presentations WHERE id = $1 AND org_id = $2", [presentation, orgId]);
      return own.rowCount ? [presentation] : null;
    }
    const { rows } = await db.query("SELECT id FROM presentations WHERE org_id = $1", [orgId]);
    return rows.map((r) => r.id as string);
  }

  app.get("/api/v1/presentations", async (req, reply) => {
    const orgId = await authKey(db, req);
    if (!orgId) return fail(reply, 401, "Ongeldige of ontbrekende API-sleutel");
    const { rows } = await db.query(
      `SELECT p.id, p.name, (p.urgent_slide_id IS NOT NULL AND (p.urgent_until IS NULL OR p.urgent_until > now())) AS urgent, p.urgent_until,
              coalesce(json_agg(json_build_object('id', s.id, 'label', s.label, 'enabled', s.enabled) ORDER BY s.position) FILTER (WHERE s.id IS NOT NULL), '[]') AS slides
         FROM presentations p LEFT JOIN slides s ON s.presentation_id = p.id
        WHERE p.org_id = $1 GROUP BY p.id ORDER BY p.created_at`,
      [orgId],
    );
    return { presentations: rows.map((r) => ({ id: r.id, name: r.name, urgent: r.urgent, urgentUntil: r.urgent ? r.urgent_until : null, slides: r.slides })) };
  });

  app.get("/api/v1/players", async (req, reply) => {
    const orgId = await authKey(db, req);
    if (!orgId) return fail(reply, 401, "Ongeldige of ontbrekende API-sleutel");
    const { rows } = await db.query(
      `SELECT pl.id, pl.name, pl.presentation_id, pl.last_seen_at, pl.agent_version, pl.status, g.name AS group_name,
              (pl.last_seen_at > now() - interval '2 minutes') AS online
         FROM players pl LEFT JOIN player_groups g ON g.id = pl.group_id
        WHERE pl.org_id = $1 ORDER BY pl.name`,
      [orgId],
    );
    return {
      players: rows.map((r) => ({
        id: r.id,
        name: r.name,
        group: r.group_name,
        online: r.online,
        lastSeen: r.last_seen_at,
        presentation: r.presentation_id,
        tvOn: r.status?.tvOn ?? null,
        version: r.agent_version,
        error: r.status?.error ?? null,
      })),
    };
  });

  app.post("/api/v1/urgent", async (req, reply) => {
    const orgId = await authKey(db, req);
    if (!orgId) return fail(reply, 401, "Ongeldige of ontbrekende API-sleutel");
    const body = urgentSchema.safeParse(req.body ?? {});
    if (!body.success) return fail(reply, 400, body.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "));
    const { slide, text, subtext, minutes } = body.data;
    let presentation = body.data.presentation;

    if (slide) {
      const own = await db.query("SELECT presentation_id FROM slides WHERE id = $1 AND org_id = $2", [slide, orgId]);
      if (!own.rowCount) return fail(reply, 404, "Onbekende dia");
      // Een bestaande dia hoort bij één presentatie.
      if (presentation && presentation !== "all" && presentation !== own.rows[0].presentation_id) return fail(reply, 400, "Deze dia hoort niet bij die presentatie");
      presentation = own.rows[0].presentation_id;
    }
    const targets = await targetPresentations(orgId, presentation);
    if (!targets) return fail(reply, 404, "Onbekende presentatie");
    if (!targets.length) return fail(reply, 404, "Deze organisatie heeft nog geen presentaties");

    const until = minutes ? new Date(Date.now() + minutes * 60_000) : null;
    const started: Array<{ presentation: string; slide: string }> = [];
    for (const presId of targets) {
      let slideId = slide;
      if (text) {
        // Eén vaste dia per presentatie voor tekst via de API; bij nieuwe tekst opnieuw maken
        // (zonder de oude clip, zodat er nooit oude tekst op het scherm komt). Een dia die ook in
        // andere presentaties staat, blijft ongemoeid.
        const fields = { headline: text, ...(subtext ? { subline: subtext } : {}), bg: "kleur", bg_color: "#b3261e", show_logo: "nee" };
        const existing = await db.query("SELECT id, fields FROM slides WHERE presentation_id = $1 AND label = $2 AND template = 'mededeling' AND shared_id IS NULL LIMIT 1", [
          presId,
          API_SLIDE_LABEL,
        ]);
        if (existing.rows[0]) {
          slideId = existing.rows[0].id as string;
          const old = existing.rows[0].fields as Record<string, string>;
          const same = Object.keys(old).length === Object.keys(fields).length && Object.entries(fields).every(([k, v]) => old[k] === v);
          if (!same) {
            await db.query(
              "UPDATE slides SET fields = $2, render_status = 'pending', clip_sha = NULL, clip_duration_ms = NULL, render_hash = NULL, updated_at = now() WHERE id = $1",
              [slideId, fields],
            );
          }
        } else {
          const { rows } = await db.query(
            `INSERT INTO slides (org_id, presentation_id, position, label, template, fields, enabled)
             VALUES ($1, $2, (SELECT coalesce(max(position) + 1, 0) FROM slides WHERE presentation_id = $2), $3, 'mededeling', $4, false) RETURNING id`,
            [orgId, presId, API_SLIDE_LABEL, fields],
          );
          slideId = rows[0].id as string;
        }
      }
      await db.query("UPDATE presentations SET urgent_slide_id = $2, urgent_until = $3 WHERE id = $1", [presId, slideId, until]);
      started.push({ presentation: presId, slide: slideId! });
    }
    return {
      ok: true,
      until,
      started,
      note: text ? "De dia wordt nu gemaakt; de schermen schakelen binnen ongeveer een halve minuut om." : "De schermen schakelen binnen een halve minuut om.",
      timezone: config.timezone,
    };
  });

  // ---------- Menukaart (bijvoorbeeld vanuit een kassasysteem) ----------

  app.get("/api/v1/menu", async (req, reply) => {
    const orgId = await authKey(db, req);
    if (!orgId) return fail(reply, 401, "Ongeldige of ontbrekende API-sleutel");
    const { rows: cats } = await db.query("SELECT id, name, price_labels FROM menu_categories WHERE org_id = $1 ORDER BY position, created_at", [orgId]);
    const { rows: items } = await db.query(
      "SELECT id, category_id, name, description, prices, badge, sold_out, hidden FROM menu_items WHERE org_id = $1 ORDER BY position, updated_at",
      [orgId],
    );
    return {
      categories: cats.map((c) => ({
        id: c.id,
        name: c.name,
        priceLabels: c.price_labels,
        items: items
          .filter((i) => i.category_id === c.id)
          .map((i) => ({
            id: i.id,
            name: i.name,
            description: i.description,
            prices: i.prices.map((p: number) => formatPrice(p, false)),
            badge: i.badge,
            soldOut: i.sold_out,
            hidden: i.hidden,
          })),
      })),
    };
  });

  const itemSchema = z.object({
    soldOut: z.boolean().optional(),
    hidden: z.boolean().optional(),
    // "4,50", "3,50 / 5,00" of een getal in euro's (4.5).
    price: z.union([z.string().max(40), z.number().min(0).max(99999)]).optional(),
  });

  app.post<{ Params: { id: string } }>("/api/v1/menu/items/:id", async (req, reply) => {
    const orgId = await authKey(db, req);
    if (!orgId) return fail(reply, 401, "Ongeldige of ontbrekende API-sleutel");
    if (!uuid.safeParse(req.params.id).success) return fail(reply, 404, "Onbekend product");
    const body = itemSchema.safeParse(req.body ?? {});
    if (!body.success) return fail(reply, 400, body.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "));
    const { soldOut, hidden, price } = body.data;
    const prices = price === undefined ? null : typeof price === "number" ? [Math.round(price * 100)] : parsePrices(price);
    if (price !== undefined && !prices) return fail(reply, 400, "price: schrijf een prijs als \"4,50\", of meerdere als \"3,50 / 5,00\"");
    const { rows } = await db.query(
      `UPDATE menu_items SET sold_out = coalesce($3, sold_out), hidden = coalesce($4, hidden), prices = coalesce($5, prices), updated_at = now()
        WHERE id = $1 AND org_id = $2 RETURNING id, name, prices, sold_out, hidden`,
      [req.params.id, orgId, soldOut ?? null, hidden ?? null, prices],
    );
    if (!rows[0]) return fail(reply, 404, "Onbekend product");
    await requeueMenuSlides(db, orgId);
    const r = rows[0];
    return { ok: true, item: { id: r.id, name: r.name, prices: r.prices.map((p: number) => formatPrice(p, false)), soldOut: r.sold_out, hidden: r.hidden } };
  });

  const stop = async (req: FastifyRequest, reply: FastifyReply) => {
    const orgId = await authKey(db, req);
    if (!orgId) return fail(reply, 401, "Ongeldige of ontbrekende API-sleutel");
    const q = { ...(req.query as Record<string, unknown>), ...((req.body as Record<string, unknown>) ?? {}) };
    const presentation = z.union([uuid, z.literal("all")]).optional().safeParse(q.presentation);
    if (!presentation.success) return fail(reply, 400, "presentation moet een id of \"all\" zijn");
    const targets = await targetPresentations(orgId, presentation.data);
    if (!targets) return fail(reply, 404, "Onbekende presentatie");
    await db.query("UPDATE presentations SET urgent_slide_id = NULL, urgent_until = NULL WHERE id = ANY($1::uuid[])", [targets]);
    return { ok: true, stopped: targets };
  };
  app.delete("/api/v1/urgent", stop);
  // Voor systemen die alleen POST kunnen versturen.
  app.post("/api/v1/urgent/stop", stop);
}
