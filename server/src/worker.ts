import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { sha256 } from "./auth.js";
import { createPool, type Db } from "./db.js";
import { resolveFonts, type BrandFonts } from "./fonts.js";
import { pngToClip, probeVideo, renderHash, renderSlidePng, videoFrame, videoInFrameClip, videoToClip, type ClipShape, type Rotation, type VideoFit } from "./render.js";
import { clipPath, ensureDirs, mediaPath, previewPath, writeAtomic } from "./storage.js";
import { loadNews } from "./news.js";
import { HEIGHT, WIDTH, getTemplate, pick, resolveFields, templates, type Brand, type LiveData, type ResolvedImages, type SlideFields, type TemplateDef } from "./templates.js";
import { checkPlayers } from "./monitor.js";
import { autoBilling } from "./billing.js";
import { loadWeather } from "./weather.js";
import { loadAgenda } from "./agenda.js";
import { snapshot, waitOf, zoomOf } from "./webpage.js";
import { loadMenu } from "./menu.js";
import { autoBackup } from "./backup.js";
import { runRestore } from "./backup-restore.js";

type MediaRow = { id: string; stored_name: string; mime: string; sha256: string; duration_ms: number | null };

/** Langste video-dia in seconden. */
export const MAX_VIDEO_S = 600;

export async function loadMedia(db: Db, orgId: string, id: string | null | undefined, kind = "image"): Promise<MediaRow | null> {
  if (!id) return null;
  const { rows } = await db.query(
    "SELECT id, stored_name, mime, sha256, duration_ms FROM media WHERE id = $1 AND org_id = $2 AND mime LIKE $3",
    [id, orgId, `${kind}/%`],
  );
  return rows[0] ?? null;
}

export async function dataUri(m: MediaRow): Promise<string> {
  const buf = await fs.readFile(mediaPath(m.stored_name));
  return `data:${m.mime};base64,${buf.toString("base64")}`;
}

export type Orientation = "liggend" | "staand-rechtsom" | "staand-linksom";

/** Clipvorm bij een stand: staand = 1080x1920 opmaken en gedraaid in een liggende clip zetten. */
export function clipShape(orientation: Orientation | string | null | undefined): ClipShape {
  const rotation: Rotation = orientation === "staand-rechtsom" ? "rechtsom" : orientation === "staand-linksom" ? "linksom" : null;
  return rotation ? { w: HEIGHT, h: WIDTH, rotation } : { w: WIDTH, h: HEIGHT, rotation: null };
}

export type OrgRow = {
  id: string;
  name: string;
  brand_primary: string;
  brand_accent: string;
  logo_media_id: string | null;
  font_heading: string;
  font_body: string;
  font_regular_media_id: string | null;
  font_bold_media_id: string | null;
};

/**
 * Huisstijl om een dia mee te maken: kleuren, logo, lettertypen en of het scherm staand is.
 * `logoSha` en `fonts.key` gaan in de render-hash.
 */
export async function loadBrand(db: Db, org: OrgRow, orientation?: string | null): Promise<{ brand: Brand; fonts: BrandFonts; logoSha: string | null }> {
  const logo = await loadMedia(db, org.id, org.logo_media_id);
  const fontFile = async (id: string | null) => {
    const m = await loadMedia(db, org.id, id, "font");
    return m ? { data: await fs.readFile(mediaPath(m.stored_name)), sha: m.sha256 } : null;
  };
  const fonts = await resolveFonts(org.font_heading, org.font_body, {
    regular: await fontFile(org.font_regular_media_id),
    bold: await fontFile(org.font_bold_media_id),
  });
  const brand: Brand = {
    orgName: org.name,
    primary: org.brand_primary,
    accent: org.brand_accent,
    logo: logo ? await dataUri(logo) : null,
    fonts: { heading: fonts.heading, body: fonts.body },
    portrait: clipShape(orientation).rotation !== null,
  };
  return { brand, fonts, logoSha: logo?.sha256 ?? null };
}

/**
 * Haalt het nieuws, weer of de agenda van een dia op, maakt een momentopname van de webpagina
 * (alleen met `shape`: in het voorbeeld in de editor niet, dat zou te lang duren), of leest de
 * menukaart van de organisatie. Gooit een fout als dat niet lukt.
 */
export async function loadLive(def: TemplateDef, fields: SlideFields, shape?: ClipShape, ctx?: { db: Db; orgId: string }): Promise<LiveData | undefined> {
  if (def.feed === "menu") return ctx ? { menu: await loadMenu(ctx.db, ctx.orgId, fields.categories) } : undefined;
  if (def.feed === "news") return { news: await loadNews(fields) };
  if (def.feed === "weather") return { weather: await loadWeather(fields) };
  if (def.feed === "agenda") return { agenda: await loadAgenda(fields) };
  if (def.feed === "web" && shape) return { web: await snapshot(fields.url ?? "", { w: shape.w, h: shape.h, zoom: zoomOf(fields), waitS: waitOf(fields) }) };
  return undefined;
}

/** Wat er in de render-hash komt van het opgehaalde nieuws, weer, de agenda of de momentopname. */
function liveHash(live: LiveData | undefined) {
  return {
    news: live?.news && { source: live.news.source, items: live.news.items, imageSha: live.news.imageSha },
    weather: live?.weather,
    agenda: live?.agenda,
    web: live?.web?.sha,
    menu: live?.menu,
  };
}

const FEED_NAMES: Record<NonNullable<TemplateDef["feed"]>, string> = { news: "Nieuws ophalen", weather: "Weer ophalen", agenda: "Agenda ophalen", web: "Momentopname maken", menu: "Menukaart lezen" };

/**
 * Pakt één dia die gerenderd moet worden. Geeft false als er niets te doen is.
 * Met `orgId` alleen dia's van die organisatie (gebruikt door de tests).
 */
export async function renderNext(db: Db, orgId?: string): Promise<boolean> {
  // Dia's die langer dan 10 minuten op 'rendering' staan (bijv. na een crash) opnieuw oppakken.
  const claim = await db.query(
    `UPDATE slides SET render_status = 'rendering', updated_at = now()
      WHERE id = (
        SELECT id FROM slides
         WHERE (render_status = 'pending' OR (render_status = 'rendering' AND updated_at < now() - interval '10 minutes'))
           AND ($1::uuid IS NULL OR org_id = $1)
         ORDER BY updated_at LIMIT 1 FOR UPDATE SKIP LOCKED)
      RETURNING *`,
    [orgId ?? null],
  );
  const slide = claim.rows[0];
  if (!slide) return false;

  try {
    const orgRes = await db.query("SELECT o.*, p.default_duration_s, p.orientation, p.transition FROM organizations o JOIN presentations p ON p.id = $2 WHERE o.id = $1", [
      slide.org_id,
      slide.presentation_id,
    ]);
    const org = orgRes.rows[0];
    const def = getTemplate(slide.template);
    // Opmaak die de dia niet zelf kiest, komt uit de huisstijl.
    const fields = resolveFields(def, org.slide_style ?? {}, slide.fields);
    let durationS: number = slide.duration_s ?? org.default_duration_s;

    // Dia met video (over het hele scherm of in een kader): standaard zo lang als die video.
    const videoField = def.fields.find((f) => f.kind === "video");
    const video = videoField ? await loadMedia(db, slide.org_id, fields[videoField.name], "video") : null;
    let videoMs = 0;
    if (video) {
      videoMs = video.duration_ms ?? (await probeVideo(mediaPath(video.stored_name)))?.durationMs ?? 0;
      if (!videoMs) throw new Error("De video kan niet worden gelezen.");
      const wanted = slide.duration_s ?? videoMs / 1000;
      durationS = Math.min(Math.max(1, Math.round(wanted * 10) / 10), MAX_VIDEO_S);
    }

    const { brand, fonts, logoSha } = await loadBrand(db, org, org.orientation);
    const shape = clipShape(org.orientation);
    const images: ResolvedImages = {};
    const imageShas: Record<string, string | null> = {};
    for (const field of def.fields.filter((f) => f.kind === "image")) {
      const m = await loadMedia(db, slide.org_id, fields[field.name]);
      images[field.name] = m ? await dataUri(m) : null;
      imageShas[field.name] = m?.sha256 ?? null;
    }
    const clipExists = slide.clip_sha && (await fs.stat(clipPath(slide.clip_sha)).catch(() => null));

    // Nieuws, weer, agenda of webpagina: de gegevens ophalen. Lukt dat niet, dan blijft de vorige versie op de tv staan.
    let live: LiveData | undefined;
    let placeholder = false;
    if (def.feed) {
      try {
        live = await loadLive(def, fields, shape, { db, orgId: slide.org_id });
      } catch (err) {
        const reason = `${FEED_NAMES[def.feed]} mislukt (${(err as Error).message})`;
        if (clipExists && !slide.clip_placeholder) {
          await db.query(
            "UPDATE slides SET render_status = 'done', render_error = $2, data_refreshed_at = now() WHERE id = $1 AND render_status = 'rendering'",
            [slide.id, `${reason}; de vorige versie blijft staan.`.slice(0, 500)],
          );
          return true;
        }
        if (def.feed !== "web") throw err;
        // Webpagina zonder momentopname: een plaatshouder, zodat spelers met een browser hem toch
        // live kunnen tonen. Spelers zonder browser slaan hem over.
        live = { webError: `${reason.replace(/\.\)$/, ")")}. Spelers zonder browser slaan deze dia over.` };
        placeholder = true;
      }
    }

    const hash = renderHash({
      template: slide.template,
      fields,
      durationS,
      brand: { orgName: brand.orgName, primary: brand.primary, accent: brand.accent, logoSha },
      imageShas: video ? { ...imageShas, [videoField!.name]: video.sha256 } : imageShas,
      ...liveHash(live),
      webError: live?.webError,
      fonts: fonts.key,
      orientation: org.orientation,
      ...(org.transition === "direct" ? { transition: "direct" } : {}),
    });

    const renderError = live?.webError ?? null;
    if (hash === slide.render_hash && clipExists) {
      await db.query("UPDATE slides SET render_status = 'done', render_error = $2, data_refreshed_at = now() WHERE id = $1 AND render_status = 'rendering'", [slide.id, renderError]);
      return true;
    }

    let clip: Buffer;
    const fade = org.transition !== "direct";
    const fitField = def.fields.find((f) => f.name === "fit" && f.kind === "select");
    const fit = def.videoFit ? def.videoFit(fields) : fitField ? pick(fields, fitField) : "vullen";
    if (video && def.video) {
      const input = mediaPath(video.stored_name);
      const opts = { fit: fit as VideoFit, color: brand.primary };
      await writeAtomic(previewPath(slide.id), await videoFrame(input, videoMs, { ...opts, portrait: brand.portrait }));
      clip = await videoToClip(input, durationS, { ...opts, shape, fade });
    } else if (video && def.videoFrame) {
      // Video in een kader: de dia met een beeld uit de video als voorbeeld, en de video speelt
      // in de clip precies binnen de rand van het kader.
      const input = mediaPath(video.stored_name);
      const frame = await videoFrame(input, videoMs);
      images[videoField!.name] = `data:image/png;base64,${frame.toString("base64")}`;
      const png = await renderSlidePng(slide.template, fields, images, brand, undefined, fonts.files);
      await writeAtomic(previewPath(slide.id), png);
      clip = await videoInFrameClip(png, input, def.videoFrame(fields, brand.portrait), durationS, {
        fit: fit === "passend" ? "kleur" : "vullen",
        color: brand.primary,
        shape,
        fade,
      });
    } else if (live?.web) {
      // Momentopname van een webpagina: al precies op schermformaat.
      await writeAtomic(previewPath(slide.id), live.web.png);
      clip = await pngToClip(live.web.png, durationS, { shape, fade });
    } else {
      const png = await renderSlidePng(slide.template, fields, images, brand, live, fonts.files);
      await writeAtomic(previewPath(slide.id), png);
      clip = await pngToClip(png, durationS, { kenBurns: def.kenBurns, shape, fade });
    }
    const clipSha = sha256(clip);
    await writeAtomic(clipPath(clipSha), clip);

    // Alleen opslaan als de dia intussen niet opnieuw is gewijzigd (dan staat hij weer op 'pending').
    await db.query(
      `UPDATE slides SET render_status = 'done', render_error = $5, render_hash = $2, clip_sha = $3, clip_duration_ms = $4,
              data_refreshed_at = now(), clip_placeholder = $6
        WHERE id = $1 AND render_status = 'rendering'`,
      [slide.id, hash, clipSha, Math.round(durationS * 1000), renderError, placeholder],
    );
  } catch (err) {
    console.error(`Renderen van dia ${slide.id} mislukt:`, err);
    await db.query("UPDATE slides SET render_status = 'error', render_error = $2 WHERE id = $1 AND render_status = 'rendering'", [
      slide.id,
      String((err as Error).message ?? err).slice(0, 500),
    ]);
  }
  return true;
}

/**
 * Zet nieuwsdia's die aan staan en waarvan de feed langer geleden is opgehaald dan hun
 * ververstijd weer in de rij, zodat de worker het nieuws opnieuw ophaalt. Alleen als er
 * nieuwe berichten zijn, krijgt de dia een nieuwe clip (en downloadt de speler die).
 */
export async function queueFeedRefresh(db: Db, orgId?: string): Promise<number> {
  // Per sjabloon de standaard ververstijd (de eerste keuze), voor dia's die de standaard niet opslaan.
  const defaults: Record<string, number> = {};
  for (const t of Object.values(templates)) {
    // De menudia ververst niet op tijd: hij wordt opnieuw gemaakt als de menukaart verandert.
    if (!t.feed || t.feed === "menu") continue;
    const refresh = t.fields.find((f) => f.name === "refresh");
    defaults[t.id] = Number(refresh?.options?.[0]?.[0] ?? 15);
  }
  const res = await db.query(
    `UPDATE slides SET render_status = 'pending'
      WHERE template = ANY($1) AND enabled AND render_status IN ('done', 'error')
        AND ($2::uuid IS NULL OR org_id = $2)
        AND (data_refreshed_at IS NULL OR data_refreshed_at < now() - make_interval(mins =>
              CASE WHEN fields->>'refresh' ~ '^[0-9]{1,4}$' THEN (fields->>'refresh')::int ELSE ($3::jsonb->>template)::int END))`,
    [Object.keys(defaults), orgId ?? null, JSON.stringify(defaults)],
  );
  return res.rowCount ?? 0;
}

export async function runWorker(db: Db, signal?: AbortSignal): Promise<void> {
  await ensureDirs();
  let lastRefresh = 0;
  // De backup loopt naast het renderen, zodat de schermen er niet op hoeven te wachten.
  let backupRunning: Promise<void> | null = null;
  while (!signal?.aborted) {
    if (Date.now() - lastRefresh > 60_000) {
      lastRefresh = Date.now();
      await queueFeedRefresh(db).catch((err) => console.error("Nieuws en weer verversen mislukt:", err));
      // Mail als een scherm offline is (of weer online).
      await checkPlayers(db).catch((err) => console.error("Schermen controleren mislukt:", err));
      // Op de 1e van de maand de facturen van de vorige maand (als dat aanstaat).
      await autoBilling(db).catch((err) => console.error("Facturen aanmaken mislukt:", err));
      // Automatische backup volgens het schema, en backups die met "Nu een backup maken" in de wachtrij staan.
      backupRunning ??= autoBackup(db)
        .catch((err) => console.error("Backup mislukt:", err))
        .finally(() => (backupRunning = null));
    }
    // Een backup terugzetten (vanuit Platformbeheer > Backups): niets renderen tot dat klaar is.
    if (await runRestore(db).catch((err) => (console.error("Terugzetten mislukt:", err), false))) continue;
    const worked = await renderNext(db).catch((err) => {
      console.error("Worker-fout:", err);
      return false;
    });
    if (!worked) await new Promise((r) => setTimeout(r, 2000));
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const db = createPool();
  console.log("Render-worker gestart");
  const ac = new AbortController();
  for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => ac.abort());
  runWorker(db, ac.signal).finally(() => db.end());
}
