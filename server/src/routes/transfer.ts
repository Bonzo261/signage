import crypto from "node:crypto";
import { createWriteStream } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { MAX_LAYOUT } from "../free.js";
import { sha256 } from "../auth.js";
import type { Db } from "../db.js";
import { detectImageType, detectPdf, mediaPath, writeAtomic } from "../storage.js";
import { BUILTIN_FONTS } from "../fonts.js";
import { getTemplate, templates } from "../templates.js";
import { importPptx } from "../pptx-import.js";
import { PptxError } from "../pptx-package.js";
import { deckName } from "../pptx.js";
import { CLOCK_POSITIONS, TRANSITIONS } from "../presentation-playlist.js";
import { ORIENTATIONS } from "../worker.js";
import { go, uuid } from "./common.js";

/**
 * Een presentatie exporteren als één JSON-bestand (dia's, gebruikte afbeeldingen en de
 * huisstijl) en weer importeren, bijvoorbeeld in een andere organisatie of op een nieuwe server.
 */

/** Een PowerPoint met video's erin kan groot zijn; net zo groot als een losse video bij Media. */
const MAX_PPTX_BYTES = 200 * 1024 * 1024;

export const EXPORT_FORMAT = "signage-presentation";

const color = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable();
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).nullable().default(null);

export const exportSchema = z.object({
  format: z.literal(EXPORT_FORMAT),
  version: z.literal(1),
  presentation: z.object({
    name: z.string().trim().min(1).max(100),
    default_duration_s: z.number().int().min(3).max(600),
    // Liggend, staand of klein scherm; ontbreekt in oudere bestanden.
    orientation: z.enum(ORIENTATIONS).default("liggend"),
    // Klok op de dia's; ontbreekt in oudere bestanden (dan uit).
    clock_enabled: z.boolean().default(false),
    clock_position: z.enum(CLOCK_POSITIONS.map(([v]) => v) as [string, ...string[]]).default("footer"),
    // Overgang tussen dia's; ontbreekt in oudere bestanden (dan via zwart).
    transition: z.enum(TRANSITIONS.map(([v]) => v) as [string, ...string[]]).default("fade"),
  }),
  brand: z
    .object({
      primary: color,
      accent: color,
      logo: z.string().max(100).nullable(),
      // Standaardopmaak van dia's; sinds de opmaakopties, ontbreekt in oudere bestanden.
      style: z.record(z.string().max(100), z.string().max(200)).optional(),
      // Meegeleverde lettertypen (een eigen lettertype gaat niet mee); ontbreekt in oudere bestanden.
      fonts: z.object({ heading: z.enum(Object.keys(BUILTIN_FONTS) as [string, ...string[]]), body: z.enum(Object.keys(BUILTIN_FONTS) as [string, ...string[]]) }).optional(),
    })
    .nullable(),
  slides: z
    .array(
      z.object({
        label: z.string().trim().min(1).max(100),
        template: z.enum(Object.keys(templates) as [string, ...string[]]),
        fields: z.record(z.string().max(100), z.string().max(MAX_LAYOUT)),
        enabled: z.boolean(),
        show_from: date,
        show_until: date,
        duration_s: z.number().int().min(3).max(600).nullable(),
        // Sinds fase 3; ontbreekt in oudere bestanden.
        show_days: z.array(z.number().int().min(1).max(7)).max(7).nullable().default(null),
        show_time_from: time,
        show_time_until: time,
        // Klok op deze dia; ontbreekt in oudere bestanden (dan aan).
        show_clock: z.boolean().default(true),
      }),
    )
    .max(200),
  media: z.record(z.string().max(100), z.object({ filename: z.string().max(200), data: z.string() })).refine((m) => Object.keys(m).length <= 50, "te veel afbeeldingen"),
});

export type PresentationExport = z.infer<typeof exportSchema>;

export async function exportPresentation(db: Db, orgId: string, presentationId: string): Promise<PresentationExport | null> {
  const pres = (await db.query("SELECT name, default_duration_s, orientation, clock_enabled, clock_position, transition FROM presentations WHERE id = $1 AND org_id = $2", [presentationId, orgId])).rows[0];
  if (!pres) return null;
  const org = (await db.query("SELECT brand_primary, brand_accent, logo_media_id, slide_style, font_heading, font_body FROM organizations WHERE id = $1", [orgId])).rows[0];
  const builtin = (f: string) => (BUILTIN_FONTS[f] ? f : "inter");
  const { rows: slides } = await db.query(
    "SELECT label, template, fields, enabled, show_from, show_until, duration_s, show_days, show_time_from, show_time_until, show_clock FROM slides WHERE presentation_id = $1 ORDER BY position",
    [presentationId],
  );

  // Alleen de afbeeldingen en pdf's die in deze presentatie of als logo gebruikt worden. Video's gaan
  // niet mee (te groot voor een JSON-bestand); die kies je na het importeren opnieuw.
  const mediaIds = new Set<string>([org.logo_media_id, org.slide_style.bg_image].filter(Boolean));
  for (const s of slides)
    for (const f of getTemplate(s.template).fields) if ((f.kind === "image" || f.kind === "pdf") && s.fields[f.name]) mediaIds.add(s.fields[f.name]);
  const media: PresentationExport["media"] = {};
  if (mediaIds.size) {
    const { rows } = await db.query("SELECT id, filename, stored_name FROM media WHERE org_id = $1 AND id = ANY($2::uuid[])", [orgId, [...mediaIds]]);
    for (const m of rows) media[m.id] = { filename: m.filename, data: (await fs.readFile(mediaPath(m.stored_name))).toString("base64") };
  }
  return {
    format: EXPORT_FORMAT,
    version: 1,
    presentation: {
      name: pres.name,
      default_duration_s: pres.default_duration_s,
      orientation: pres.orientation,
      clock_enabled: pres.clock_enabled,
      clock_position: pres.clock_position,
      transition: pres.transition,
    },
    brand: {
      primary: org.brand_primary,
      accent: org.brand_accent,
      logo: org.logo_media_id && media[org.logo_media_id] ? org.logo_media_id : null,
      style: org.slide_style,
      fonts: { heading: builtin(org.font_heading), body: builtin(org.font_body) },
    },
    slides,
    media,
  };
}

export async function importPresentation(db: Db, orgId: string, data: PresentationExport, opts: { applyBrand: boolean }): Promise<string> {
  // Eerst alle afbeeldingen controleren, zodat een fout niets half achterlaat.
  const decoded = new Map<string, { filename: string; buf: Buffer; type: { ext: string; mime: string } }>();
  for (const [ref, m] of Object.entries(data.media)) {
    const buf = Buffer.from(m.data, "base64");
    const type = detectImageType(buf) ?? detectPdf(buf);
    if (!type) throw new Error(`Afbeelding ${m.filename} is geen PNG, JPEG of pdf`);
    decoded.set(ref, { filename: m.filename, buf, type });
  }

  const written: string[] = [];
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const newIds = new Map<string, string>();
    for (const [ref, m] of decoded) {
      const storedName = `${crypto.randomUUID()}.${m.type.ext}`;
      await writeAtomic(mediaPath(storedName), m.buf);
      written.push(storedName);
      const { rows } = await client.query("INSERT INTO media (org_id, filename, stored_name, mime, sha256) VALUES ($1, $2, $3, $4, $5) RETURNING id", [
        orgId,
        m.filename,
        storedName,
        m.type.mime,
        sha256(m.buf),
      ]);
      newIds.set(ref, rows[0].id);
    }

    const name = data.presentation.name;
    const { rows } = await client.query("INSERT INTO presentations (org_id, name, default_duration_s, orientation, clock_enabled, clock_position, transition) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id",
      [orgId, name, data.presentation.default_duration_s, data.presentation.orientation, data.presentation.clock_enabled, data.presentation.clock_position, data.presentation.transition],
    );
    const presentationId: string = rows[0].id;
    for (const [i, s] of data.slides.entries()) {
      const def = getTemplate(s.template);
      const fields: Record<string, string> = {};
      for (const f of def.fields) {
        const value = s.fields[f.name];
        if (!value) continue;
        if (f.kind === "image" || f.kind === "video" || f.kind === "pdf") {
          const id = newIds.get(value);
          if (id) fields[f.name] = id; // verwijzing naar een afbeelding die niet in het bestand zit: weglaten
        } else fields[f.name] = value;
      }
      // Een dia zonder verplichte video (video's gaan niet mee in de export) eerst uit laten.
      const missing = def.fields.some((f) => f.kind === "video" && f.required && !fields[f.name]);
      const days = s.show_days?.length ? [...new Set(s.show_days)].sort() : null;
      await client.query(
        `INSERT INTO slides (org_id, presentation_id, position, label, template, fields, enabled, show_from, show_until, duration_s,
                             show_days, show_time_from, show_time_until, show_clock)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
        [orgId, presentationId, i, s.label, s.template, def.clean ? def.clean(fields) : fields, s.enabled && !missing, s.show_from, s.show_until, s.duration_s,
         days && days.length < 7 ? days : null, s.show_time_from, s.show_time_until, s.show_clock],
      );
    }

    if (opts.applyBrand && data.brand) {
      // Opmaak overnemen; een achtergrondfoto alleen als die in het bestand zat.
      const style: Record<string, string> = { ...(data.brand.style ?? {}) };
      if (style.bg_image) {
        const id = newIds.get(style.bg_image);
        if (id) style.bg_image = id;
        else delete style.bg_image;
      }
      if (data.brand.style) await client.query("UPDATE organizations SET slide_style = $2 WHERE id = $1", [orgId, style]);
      if (data.brand.fonts) {
        await client.query("UPDATE organizations SET font_heading = $2, font_body = $3 WHERE id = $1", [orgId, data.brand.fonts.heading, data.brand.fonts.body]);
      }
      await client.query("UPDATE organizations SET brand_primary = $2, brand_accent = $3, logo_media_id = coalesce($4, logo_media_id) WHERE id = $1", [
        orgId,
        data.brand.primary.toLowerCase(),
        data.brand.accent.toLowerCase(),
        data.brand.logo ? (newIds.get(data.brand.logo) ?? null) : null,
      ]);
      await client.query("UPDATE slides SET render_status = 'pending', updated_at = now() WHERE org_id = $1", [orgId]);
    }
    await client.query("COMMIT");
    return presentationId;
  } catch (err) {
    await client.query("ROLLBACK");
    await Promise.all(written.map((f) => fs.rm(mediaPath(f), { force: true })));
    throw err;
  } finally {
    client.release();
  }
}

export async function transferRoutes(app: FastifyInstance, { db }: { db: Db }) {
  app.get<{ Params: { id: string } }>("/presentations/:id/export.json", async (req, reply) => {
    if (!uuid.safeParse(req.params.id).success) return reply.code(404).send("Niet gevonden");
    const data = await exportPresentation(db, req.user!.orgId, req.params.id);
    if (!data) return reply.code(404).send("Niet gevonden");
    const filename = data.presentation.name.replace(/[^\w\- ]+/g, "").trim().replace(/\s+/g, "-") || "presentatie";
    return reply.header("content-disposition", `attachment; filename="${filename}.json"`).type("application/json").send(JSON.stringify(data, null, 2));
  });

  app.post("/presentations/import", async (req, reply) => {
    let json: string | null = null;
    let applyBrand = false;
    for await (const part of req.parts()) {
      if (part.type === "file") {
        const buf = await part.toBuffer().catch(() => null);
        if (!buf || part.file.truncated) return go(reply, "/presentations", "Het bestand is te groot (maximaal 20 MB).");
        json = buf.toString("utf8");
      } else if (part.fieldname === "applyBrand") applyBrand = part.value === "1";
    }
    if (!json) return go(reply, "/presentations", "Kies een exportbestand.");
    let parsed: PresentationExport;
    try {
      parsed = exportSchema.parse(JSON.parse(json));
    } catch {
      return go(reply, "/presentations", "Dit is geen geldig exportbestand van een presentatie.");
    }
    // De huisstijl is van de hele organisatie; alleen een beheerder mag die overschrijven.
    const id = await importPresentation(db, req.user!.orgId, parsed, { applyBrand: applyBrand && req.user!.role === "admin" }).catch((err: Error) => err);
    if (id instanceof Error) return go(reply, "/presentations", `Importeren mislukt: ${id.message}`);
    return go(reply, `/presentations/${id}`, `Geïmporteerd: ${parsed.slides.length} dia's. Ze worden nu gemaakt.`);
  });

  app.post("/presentations/import-pptx", async (req, reply) => {
    const upload = await req.file({ limits: { fileSize: MAX_PPTX_BYTES } });
    if (!upload?.filename) return go(reply, "/presentations", "Kies een PowerPoint-bestand.");
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "signage-pptx-"));
    try {
      const file = path.join(dir, "upload.pptx");
      const tooLarge = () => go(reply, "/presentations", "De PowerPoint is te groot (maximaal 200 MB). Verklein de foto's in PowerPoint via Afbeeldingen comprimeren.");
      try {
        await pipeline(upload.file, createWriteStream(file));
      } catch (err) {
        if ((err as { code?: string }).code === "FST_REQ_FILE_TOO_LARGE") return tooLarge();
        throw err;
      }
      if (upload.file.truncated) return tooLarge();
      const r = await importPptx(db, req.user!.orgId, file, deckName(upload.filename));
      const parts = [`Geïmporteerd: ${r.slides} ${r.slides === 1 ? "dia" : "dia's"}. Ze worden nu gemaakt. Kijk ze even na: lettertypen komen uit je huisstijl en animaties gaan niet mee.`];
      if (r.hidden) parts.push(`Verborgen dia's staan uit (${r.hidden}).`);
      if (r.notes.length) parts.push(`Niet of niet precies overgenomen: ${r.notes.join("; ")}.`.slice(0, 1000));
      return go(reply, `/presentations/${r.presentationId}`, parts.join(" "));
    } catch (err) {
      if (err instanceof PptxError) return go(reply, "/presentations", err.message);
      req.log.error(err, "PowerPoint importeren mislukt");
      return go(reply, "/presentations", "Importeren mislukt. Sla de PowerPoint opnieuw op als .pptx en probeer het nog eens.");
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
}
