/**
 * Backup van één organisatie, voor de beheerder van die organisatie (Instellingen > Backup):
 * alle presentaties met hun dia's, de huisstijl, de menukaart en alle media (foto's, video's,
 * lettertypen) in één .tar.gz. Terugzetten voegt de presentaties toe als nieuwe presentaties;
 * huisstijl en menukaart vervang je alleen als je dat aanvinkt. Gebruikers, spelers en facturen
 * zitten er niet in: die horen bij het platform (zie de volledige backup in backup.ts).
 */
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import { createReadStream } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { MAX_LAYOUT } from "./free.js";
import { z } from "zod";
import type { Db } from "./db.js";
import { FONT_CHOICES } from "./fonts.js";
import { storeUpload } from "./media.js";
import { mediaPath } from "./storage.js";
import { CLOCK_POSITIONS, TRANSITIONS } from "./presentation-playlist.js";
import { templates } from "./templates.js";
import { ORIENTATIONS } from "./worker.js";

export const ORG_BACKUP_FORMAT = "dialoop-organisatie";

const EXT = /^[a-z0-9]{2,5}$/;

function tar(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn("tar", args, { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (d) => (stderr = (stderr + d).slice(-1000)));
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`tar stopte met code ${code}: ${stderr.trim()}`))));
  });
}

/** Maakt de backup van een organisatie in `dir`; geeft het pad van het .tar.gz-bestand terug. */
export async function createOrgBackup(db: Db, orgId: string, dir: string): Promise<{ file: string; name: string }> {
  const org = (await db.query("SELECT * FROM organizations WHERE id = $1", [orgId])).rows[0];
  if (!org) throw new Error("Organisatie niet gevonden");
  const { rows: pres } = await db.query("SELECT id, name, default_duration_s, orientation, clock_enabled, clock_position, transition FROM presentations WHERE org_id = $1 ORDER BY created_at", [orgId]);
  const { rows: slides } = await db.query(
    `SELECT presentation_id, label, template, fields, enabled, show_from, show_until, duration_s, show_days, show_time_from, show_time_until, show_clock, shared_id AS shared
       FROM slides WHERE org_id = $1 ORDER BY presentation_id, position`,
    [orgId],
  );
  const { rows: cats } = await db.query("SELECT id, name, note, price_labels, position FROM menu_categories WHERE org_id = $1 ORDER BY position", [orgId]);
  const { rows: items } = await db.query(
    "SELECT category_id, name, description, prices, badge, sold_out, hidden, position FROM menu_items WHERE org_id = $1 ORDER BY position",
    [orgId],
  );
  const { rows: media } = await db.query("SELECT id, filename, stored_name, mime FROM media WHERE org_id = $1 ORDER BY created_at", [orgId]);

  const work = path.join(dir, `org-${crypto.randomUUID()}`);
  await fs.mkdir(path.join(work, "media"), { recursive: true });
  try {
    const files: Array<{ id: string; filename: string; mime: string; file: string }> = [];
    for (const m of media) {
      const ext = path.extname(m.stored_name).slice(1).toLowerCase();
      const file = `media/${m.id}.${EXT.test(ext) ? ext : "bin"}`;
      // Een bestand dat op de server ontbreekt, slaan we over in plaats van de hele backup te laten mislukken.
      const ok = await fs.link(mediaPath(m.stored_name), path.join(work, file)).then(
        () => true,
        () => fs.copyFile(mediaPath(m.stored_name), path.join(work, file)).then(() => true, () => false),
      );
      if (ok) files.push({ id: m.id, filename: m.filename, mime: m.mime, file });
    }
    const manifest = {
      format: ORG_BACKUP_FORMAT,
      version: 1,
      createdAt: new Date().toISOString(),
      organization: { name: org.name },
      brand: {
        primary: org.brand_primary,
        accent: org.brand_accent,
        logo: org.logo_media_id,
        style: org.slide_style ?? {},
        font_heading: org.font_heading,
        font_body: org.font_body,
        font_regular: org.font_regular_media_id,
        font_bold: org.font_bold_media_id,
      },
      presentations: pres.map((p) => ({
        name: p.name,
        default_duration_s: p.default_duration_s,
        orientation: p.orientation,
        clock_enabled: p.clock_enabled,
        clock_position: p.clock_position,
        transition: p.transition,
        slides: slides.filter((s) => s.presentation_id === p.id).map(({ presentation_id: _, ...s }) => s),
      })),
      menu: cats.map((c) => ({
        name: c.name,
        note: c.note,
        price_labels: c.price_labels,
        position: c.position,
        items: items.filter((i) => i.category_id === c.id).map(({ category_id: _, ...i }) => i),
      })),
      media: files,
    };
    await fs.writeFile(path.join(work, "organisatie.json"), JSON.stringify(manifest, null, 2));
    const safe = String(org.name).replace(/[^\w\- ]+/g, "").trim().replace(/\s+/g, "-").toLowerCase() || "organisatie";
    const name = `${safe}-backup-${new Date().toISOString().slice(0, 10)}.tar.gz`;
    const file = path.join(dir, `${crypto.randomUUID()}.tar.gz`);
    await tar(["-czf", file, "-C", work, "organisatie.json", "media"]);
    return { file, name };
  } finally {
    await fs.rm(work, { recursive: true, force: true });
  }
}

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().default(null);
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d(:\d\d)?$/).nullable().default(null);
const id = z.string().uuid();

const manifestSchema = z.object({
  format: z.literal(ORG_BACKUP_FORMAT),
  version: z.literal(1),
  brand: z.object({
    primary: z.string().regex(/^#[0-9a-fA-F]{6}$/),
    accent: z.string().regex(/^#[0-9a-fA-F]{6}$/),
    logo: id.nullable(),
    style: z.record(z.string().max(100), z.string().max(200)),
    font_heading: z.string().max(50),
    font_body: z.string().max(50),
    font_regular: id.nullable(),
    font_bold: id.nullable(),
  }),
  presentations: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(100),
        default_duration_s: z.number().int().min(3).max(600),
        orientation: z.enum(ORIENTATIONS),
        // Klok; ontbreekt in oudere backups (dan uit).
        clock_enabled: z.boolean().default(false),
        clock_position: z.enum(CLOCK_POSITIONS.map(([v]) => v) as [string, ...string[]]).default("footer"),
        // Overgang tussen dia's; ontbreekt in oudere bestanden (dan via zwart).
        transition: z.enum(TRANSITIONS.map(([v]) => v) as [string, ...string[]]).default("fade"),
        slides: z
          .array(
            z.object({
              label: z.string().trim().min(1).max(100),
              template: z.string().max(50),
              fields: z.record(z.string().max(100), z.string().max(MAX_LAYOUT)),
              enabled: z.boolean(),
              show_from: date,
              show_until: date,
              duration_s: z.number().int().min(3).max(600).nullable(),
              show_days: z.array(z.number().int().min(1).max(7)).max(7).nullable().default(null),
              show_time_from: time,
              show_time_until: time,
              show_clock: z.boolean().default(true),
              // Dezelfde dia in meerdere presentaties; ontbreekt in oudere backups (dan los).
              shared: id.nullable().default(null),
            }),
          )
          .max(500),
      }),
    )
    .max(200),
  menu: z
    .array(
      z.object({
        name: z.string().max(200),
        note: z.string().max(500),
        price_labels: z.array(z.string().max(50)).max(10),
        position: z.number().int(),
        items: z
          .array(
            z.object({
              name: z.string().max(200),
              description: z.string().max(1000),
              prices: z.array(z.number().int().min(0)).max(10),
              badge: z.string().max(50),
              sold_out: z.boolean(),
              hidden: z.boolean(),
              position: z.number().int(),
            }),
          )
          .max(500),
      }),
    )
    .max(100),
  media: z
    .array(z.object({ id, filename: z.string().max(200), mime: z.string().max(100), file: z.string().regex(/^media\/[0-9a-f-]{36}\.[a-z0-9]{2,5}$/) }))
    .max(5000),
});

export type RestoreResult = { presentations: number; slides: number; media: number; skipped: string[] };

/**
 * Zet een backup van een organisatie terug in `orgId`. De presentaties komen erbij (bestaande
 * blijven staan); met `brand` en `menu` worden huisstijl en menukaart vervangen.
 */
export async function restoreOrgBackup(db: Db, orgId: string, archive: string, opts: { brand: boolean; menu: boolean }): Promise<RestoreResult> {
  const work = path.join(path.dirname(archive), `terug-${crypto.randomUUID()}`);
  await fs.mkdir(work, { recursive: true });
  const written: string[] = [];
  try {
    // Alleen de bestanden die we verwachten; tar weigert zelf al paden met .. of een / vooraan.
    await tar(["-xzf", archive, "-C", work, "--no-same-owner", "--no-same-permissions", "organisatie.json", "media"]).catch(() =>
      tar(["-xzf", archive, "-C", work, "--no-same-owner", "--no-same-permissions", "organisatie.json"]),
    ).catch(() => {
      throw new Error("Dit is geen backup van een organisatie (organisatie.json ontbreekt of het bestand is beschadigd).");
    });
    let data: z.infer<typeof manifestSchema>;
    try {
      data = manifestSchema.parse(JSON.parse(await fs.readFile(path.join(work, "organisatie.json"), "utf8")));
    } catch {
      throw new Error("Dit is geen geldige backup van een organisatie.");
    }

    // Eerst alle media controleren en opslaan (buiten de transactie: dat kan even duren).
    const skipped: string[] = [];
    const stored: Array<{ oldId: string; filename: string; s: Awaited<ReturnType<typeof storeUpload>> }> = [];
    for (const m of data.media) {
      const file = path.join(work, m.file);
      const st = await fs.lstat(file).catch(() => null);
      if (!st?.isFile()) {
        skipped.push(m.filename);
        continue;
      }
      try {
        const s = await storeUpload(createReadStream(file), m.filename, () => false);
        written.push(s.storedName);
        stored.push({ oldId: m.id, filename: m.filename, s });
      } catch {
        skipped.push(m.filename);
      }
    }

    const client = await db.connect();
    try {
      await client.query("BEGIN");
      const ids = new Map<string, string>();
      for (const m of stored) {
        const { rows } = await client.query(
          "INSERT INTO media (org_id, filename, stored_name, mime, sha256, duration_ms) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id",
          [orgId, m.filename.slice(0, 200), m.s.storedName, m.s.mime, m.s.sha256, m.s.durationMs],
        );
        ids.set(m.oldId, rows[0].id);
      }
      // Verwijzingen naar media (in dia-velden en de opmaak) omzetten naar de nieuwe id's; een
      // verwijzing naar iets dat niet terugkwam, vervalt.
      const remap = (fields: Record<string, string>) => {
        const out: Record<string, string> = {};
        for (const [k, v] of Object.entries(fields)) {
          if (id.safeParse(v).success && data.media.some((m) => m.id === v)) {
            const n = ids.get(v);
            if (n) out[k] = n;
          } else out[k] = v;
        }
        return out;
      };

      // Gedeelde dia's blijven onderling gekoppeld, maar niet aan dia's die er al stonden.
      const sharedIds = new Map<string, string>();
      let slideCount = 0;
      for (const p of data.presentations) {
        const { rows } = await client.query("INSERT INTO presentations (org_id, name, default_duration_s, orientation, clock_enabled, clock_position, transition) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id",
          [orgId, p.name, p.default_duration_s, p.orientation, p.clock_enabled, p.clock_position, p.transition],
        );
        let pos = 0;
        const inPresentation = new Set<string>();
        for (const s of p.slides) {
          if (!templates[s.template]) {
            skipped.push(`dia "${s.label}" (onbekend sjabloon)`);
            continue;
          }
          const days = s.show_days?.length ? [...new Set(s.show_days)].sort() : null;
          let shared: string | null = null;
          if (s.shared && !inPresentation.has(s.shared)) {
            inPresentation.add(s.shared);
            shared = sharedIds.get(s.shared) ?? crypto.randomUUID();
            sharedIds.set(s.shared, shared);
          }
          await client.query(
            `INSERT INTO slides (org_id, presentation_id, position, label, template, fields, enabled, show_from, show_until, duration_s,
                                 show_days, show_time_from, show_time_until, show_clock, shared_id)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
            [orgId, rows[0].id, pos++, s.label, s.template, remap(s.fields), s.enabled, s.show_from, s.show_until, s.duration_s,
             days && days.length < 7 ? days : null, s.show_time_from, s.show_time_until, s.show_clock, shared],
          );
          slideCount++;
        }
      }

      if (opts.brand) {
        const font = (f: string) => (FONT_CHOICES.some(([v]) => v === f) ? f : "inter");
        const media = (old: string | null) => (old ? (ids.get(old) ?? null) : null);
        await client.query(
          `UPDATE organizations SET brand_primary = $2, brand_accent = $3, logo_media_id = $4, slide_style = $5,
                  font_heading = $6, font_body = $7, font_regular_media_id = $8, font_bold_media_id = $9 WHERE id = $1`,
          [orgId, data.brand.primary.toLowerCase(), data.brand.accent.toLowerCase(), media(data.brand.logo), remap(data.brand.style),
           font(data.brand.font_heading), font(data.brand.font_body), media(data.brand.font_regular), media(data.brand.font_bold)],
        );
      }
      if (opts.menu) {
        await client.query("DELETE FROM menu_categories WHERE org_id = $1", [orgId]);
        for (const c of data.menu) {
          const { rows } = await client.query("INSERT INTO menu_categories (org_id, name, note, price_labels, position) VALUES ($1, $2, $3, $4, $5) RETURNING id", [
            orgId,
            c.name,
            c.note,
            c.price_labels,
            c.position,
          ]);
          for (const i of c.items) {
            await client.query(
              "INSERT INTO menu_items (org_id, category_id, name, description, prices, badge, sold_out, hidden, position) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)",
              [orgId, rows[0].id, i.name, i.description, i.prices, i.badge, i.sold_out, i.hidden, i.position],
            );
          }
        }
      }
      // Alles (opnieuw) laten maken: nieuwe dia's, en bij een andere huisstijl of menukaart ook de bestaande.
      await client.query(
        `UPDATE slides SET render_status = 'pending', updated_at = now() WHERE org_id = $1 AND (render_status <> 'pending') AND ($2 OR ($3 AND template = 'menu'))`,
        [orgId, opts.brand, opts.menu],
      );
      await client.query("COMMIT");
      return { presentations: data.presentations.length, slides: slideCount, media: stored.length, skipped };
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  } catch (err) {
    await Promise.all(written.map((f) => fs.rm(mediaPath(f), { force: true })));
    throw err;
  } finally {
    await fs.rm(work, { recursive: true, force: true });
  }
}
