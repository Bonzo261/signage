import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { sha256 } from "./auth.js";
import { config } from "./config.js";
import { countdownDays } from "./countdown.js";
import { createPool, type Db } from "./db.js";
import { resolveFonts, type BrandFonts } from "./fonts.js";
import { pagesThatFit, parsePages, pdfPageCount, pdfPagePng } from "./pdf.js";
import { todayIn } from "./playlist.js";
import { usesClip } from "./presentation-playlist.js";
import { composeClip, fitSmall, joinClips, planTicker, pngToClip, probeVideo, renderHash, renderSlidePng, tickerPng, tickerSeconds, tickerWidth, videoFrame, videoInFrameClip, videoToClip, type ClipShape, type Rotation, type VideoFit } from "./render.js";
import { clipPath, ensureDirs, mediaPath, mimeLike, previewPath, writeAtomic } from "./storage.js";
import { loadNews } from "./news.js";
import { HEIGHT, SMALL_OUT, SMALL_WIDTHS, WIDTH, canvas, getTemplate, oneByOne, pick, resolveFields, templates, type Brand, type LiveData, type ResolvedImages, type SlideFields, type TemplateDef } from "./templates.js";
import { checkPlayers } from "./monitor.js";
import { autoBilling } from "./billing.js";
import { loadWeather } from "./weather.js";
import { loadAgenda } from "./agenda.js";
import { snapshot, waitOf, zoomOf } from "./webpage.js";
import { loadMenu } from "./menu.js";
import { loadInstagram, renewTokens } from "./instagram.js";
import { autoBackup } from "./backup.js";
import { runRestore } from "./backup-restore.js";

type MediaRow = { id: string; stored_name: string; mime: string; sha256: string; duration_ms: number | null };

/** Langste video-dia in seconden. */
export const MAX_VIDEO_S = 600;

export async function loadMedia(db: Db, orgId: string, id: string | null | undefined, kind = "image"): Promise<MediaRow | null> {
  if (!id) return null;
  const { rows } = await db.query(
    "SELECT id, stored_name, mime, sha256, duration_ms FROM media WHERE id = $1 AND org_id = $2 AND mime LIKE $3",
    [id, orgId, mimeLike(kind)],
  );
  return rows[0] ?? null;
}

export async function dataUri(m: MediaRow): Promise<string> {
  const buf = await fs.readFile(mediaPath(m.stored_name));
  return `data:${m.mime};base64,${buf.toString("base64")}`;
}

export type Orientation = "liggend" | "staand-rechtsom" | "staand-linksom" | "klein";
/** Schermen waarvoor een presentatie gemaakt kan worden (presentations.orientation). */
export const ORIENTATIONS = ["liggend", "staand-rechtsom", "staand-linksom", "klein"] as const satisfies readonly Orientation[];
export const isPortrait = (orientation: string | null | undefined) => !!orientation?.startsWith("staand");

/**
 * Clipvorm bij een stand: staand = 1080x1920 opmaken en gedraaid in een liggende clip zetten; klein scherm =
 * opmaken op het vlak uit `small` (zie fitSmall) en verkleinen naar de maat van het scherm.
 */
export function clipShape(orientation: Orientation | string | null | undefined, small: number = SMALL_WIDTHS[0]): ClipShape {
  if (orientation === "klein") return { ...canvas({ small }), rotation: null, out: SMALL_OUT };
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
 * Huisstijl om een dia mee te maken: kleuren, logo, lettertypen en of het scherm staand of klein is.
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
    portrait: isPortrait(orientation),
    ...(orientation === "klein" ? { small: SMALL_WIDTHS[0] } : {}),
  };
  return { brand, fonts, logoSha: logo?.sha256 ?? null };
}

/**
 * Haalt het nieuws, weer of de agenda van een dia op, maakt een momentopname van de webpagina
 * (alleen met `shape`: in het voorbeeld in de editor niet, dat zou te lang duren), of leest de
 * menukaart van de organisatie. Voor een aftel-dia is dat de dag van vandaag. Gooit een fout als
 * dat niet lukt.
 */
export async function loadLive(def: TemplateDef, fields: SlideFields, shape?: ClipShape, ctx?: { db: Db; orgId: string }): Promise<LiveData | undefined> {
  if (def.daily) return { today: todayIn(config.timezone) };
  if (def.feedFor) {
    const own = def.feedFor(fields);
    if (!own) return undefined;
    if (own.feed === "news") return { news: await loadNews(own.fields) };
    return own.feed === "weather" ? { weather: await loadWeather(own.fields) } : { agenda: await loadAgenda(own.fields) };
  }
  if (def.feed === "menu") return ctx ? { menu: await loadMenu(ctx.db, ctx.orgId, fields.categories) } : undefined;
  if (def.feed === "instagram") return ctx ? { instagram: await loadInstagram(ctx.db, ctx.orgId, fields) } : undefined;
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
    // De foto's zelf niet: bij een bericht hoort altijd dezelfde foto.
    instagram: live?.instagram && { username: live.instagram.username, posts: live.instagram.posts.map(({ image: _, ...p }) => p) },
  };
}

const FEED_NAMES: Record<NonNullable<TemplateDef["feed"]>, string> = { news: "Nieuws ophalen", weather: "Weer ophalen", agenda: "Agenda ophalen", web: "Momentopname maken", menu: "Menukaart lezen", instagram: "Instagram ophalen" };

async function saveClip(clip: Buffer): Promise<string> {
  const sha = sha256(clip);
  await writeAtomic(clipPath(sha), clip);
  return sha;
}

/** Gooit clips weg die geen enkele dia meer gebruikt. */
export async function removeUnusedClips(db: Db, shas: string[]): Promise<void> {
  for (const sha of new Set(shas)) {
    const used = await db.query(`SELECT 1 FROM slides WHERE ${usesClip(1)} LIMIT 1`, [sha]);
    if (!used.rowCount) await fs.rm(clipPath(sha), { force: true });
  }
}

/**
 * Maakt voor één dia die elke dag anders is de clip van een van de komende dagen, zodat hij klaarstaat
 * voordat het middernacht is. Geeft false als alle clips er al zijn. Met `orgId` alleen die organisatie.
 */
export async function renderNextDay(db: Db, orgId?: string): Promise<boolean> {
  const { rows } = await db.query(
    `SELECT s.*, o.slide_style, p.orientation, p.transition
       FROM slides s JOIN organizations o ON o.id = s.org_id JOIN presentations p ON p.id = s.presentation_id
      WHERE s.template = ANY($1) AND s.enabled AND s.render_status = 'done' AND s.clip_duration_ms IS NOT NULL AND ($2::uuid IS NULL OR s.org_id = $2)
      ORDER BY s.updated_at`,
    [DAILY_TEMPLATES, orgId ?? null],
  );
  for (const slide of rows) {
    const def = getTemplate(slide.template);
    const fields = resolveFields(def, slide.slide_style ?? {}, slide.fields);
    const day = countdownDays(fields, todayIn(config.timezone)).find((d) => !slide.day_clips[d]);
    if (!day) continue;
    const org = (await db.query("SELECT * FROM organizations WHERE id = $1", [slide.org_id])).rows[0];
    const { brand: base, fonts } = await loadBrand(db, org, slide.orientation);
    const images: ResolvedImages = {};
    for (const f of def.fields.filter((f) => f.kind === "image")) {
      const m = await loadMedia(db, slide.org_id, fields[f.name]);
      images[f.name] = m ? await dataUri(m) : null;
    }
    const brand = await fitSmall(slide.template, fields, images, base, { today: day }, fonts.files);
    const png = await renderSlidePng(slide.template, fields, images, brand, { today: day }, fonts.files);
    const sha = await saveClip(await pngToClip(png, slide.clip_duration_ms / 1000, { shape: clipShape(slide.orientation, brand.small), fade: slide.transition !== "direct" }));
    // Niet als de dia intussen is gewijzigd: dan hoort deze clip bij de oude versie.
    const saved = await db.query(
      "UPDATE slides SET day_clips = day_clips || jsonb_build_object($2::text, $3::text) WHERE id = $1 AND render_status = 'done' AND render_hash = $4",
      [slide.id, day, sha, slide.render_hash],
    );
    if (!saved.rowCount) await removeUnusedClips(db, [sha]);
    return true;
  }
  return false;
}

/** Na middernacht: aftel-dia's die nog op gisteren staan opnieuw langs de worker, voor het voorbeeld en de clip van vandaag. */
export async function queueNewDay(db: Db, orgId?: string): Promise<number> {
  const res = await db.query(
    `UPDATE slides SET render_status = 'pending'
      WHERE template = ANY($1) AND render_status = 'done' AND ($2::uuid IS NULL OR org_id = $2)
        AND (enabled OR id IN (SELECT urgent_slide_id FROM presentations WHERE urgent_slide_id IS NOT NULL))
        AND clip_sha IS DISTINCT FROM day_clips->>$3`,
    [DAILY_TEMPLATES, orgId ?? null, todayIn(config.timezone)],
  );
  return res.rowCount ?? 0;
}

const DAILY_TEMPLATES = Object.values(templates).filter((t) => t.daily).map((t) => t.id);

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
    const orgRes = await db.query("SELECT o.*, p.default_duration_s, p.orientation, p.transition, p.clock_enabled, p.clock_position FROM organizations o JOIN presentations p ON p.id = $2 WHERE o.id = $1", [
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

    let { brand, fonts, logoSha } = await loadBrand(db, org, org.orientation);
    let shape = clipShape(org.orientation);
    const images: ResolvedImages = {};
    const imageShas: Record<string, string | null> = {};
    for (const field of def.fields.filter((f) => f.kind === "image")) {
      const m = await loadMedia(db, slide.org_id, fields[field.name]);
      images[field.name] = m ? await dataUri(m) : null;
      imageShas[field.name] = m?.sha256 ?? null;
    }
    // Pdf: elke gekozen pagina staat `durationS` seconden in beeld, samen hoogstens MAX_VIDEO_S.
    const pdf = def.pdf ? await loadMedia(db, slide.org_id, fields.pdf, "pdf") : null;
    let pages: number[] = [];
    let pageNote: string | null = null;
    const pageS = durationS;
    if (pdf) {
      const chosen = parsePages(fields.pages, await pdfPageCount(mediaPath(pdf.stored_name)));
      pages = chosen.slice(0, pagesThatFit(pageS, MAX_VIDEO_S));
      if (pages.length < chosen.length) pageNote = `Alleen de eerste ${pages.length} van ${chosen.length} pagina's passen in deze dia. Kies minder pagina's of maak een tweede dia voor de rest.`;
      durationS = pageS * pages.length;
      imageShas.pdf = pdf.sha256;
    }
    // Lichtkrant: zonder eigen duur en zonder video duurt de dia minstens zo lang dat de hele tekst voorbijkomt.
    const clock: string | null = def.clockSpot && org.clock_enabled && slide.show_clock ? org.clock_position : null;
    const ticker = def.ticker?.(fields, brand, clock) ?? null;
    const tickerW = ticker ? await tickerWidth(ticker, fonts.files) : 0;
    if (ticker && !video && !slide.duration_s) durationS = Math.min(Math.max(durationS, tickerSeconds(tickerW)), MAX_VIDEO_S);
    const plan = ticker ? planTicker(tickerW, ticker.box.w, durationS) : null;
    if (plan?.tooLong) pageNote = "De lichtkrant is te lang: het einde komt niet in beeld. Maak de tekst korter of de dia langer.";
    const clipExists = slide.clip_sha && (await fs.stat(clipPath(slide.clip_sha)).catch(() => null));

    // Nieuws, weer, agenda of webpagina: de gegevens ophalen. Lukt dat niet, dan blijft de vorige versie op de tv staan.
    let live: LiveData | undefined;
    let placeholder = false;
    const feed = def.feed ?? def.feedFor?.(fields)?.feed;
    if (feed || def.daily) {
      try {
        live = await loadLive(def, fields, shape, { db, orgId: slide.org_id });
      } catch (err) {
        const reason = `${FEED_NAMES[feed!]} mislukt (${(err as Error).message})`;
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

    if (def.clockSpot) live = { ...live, clock };
    // Instagram met de berichten na elkaar: elk bericht staat `durationS` seconden in beeld.
    let postCount = 1;
    if (live?.instagram && oneByOne(fields)) {
      postCount = Math.min(live.instagram.posts.length, pagesThatFit(pageS, MAX_VIDEO_S));
      durationS = pageS * postCount;
    }

    const hash = renderHash({
      template: slide.template,
      fields,
      durationS,
      brand: { orgName: brand.orgName, primary: brand.primary, accent: brand.accent, logoSha },
      imageShas: video ? { ...imageShas, [videoField!.name]: video.sha256 } : imageShas,
      ...liveHash(live),
      webError: live?.webError,
      ...(clock ? { clock } : {}),
      fonts: fonts.key,
      orientation: org.orientation,
      ...(org.transition === "direct" ? { transition: "direct" } : {}),
    });

    if (brand.small) {
      brand = await fitSmall(slide.template, fields, images, brand, live, fonts.files);
      shape = clipShape(org.orientation, brand.small);
    }
    const renderError = live?.webError ?? pageNote;
    if (def.daily) {
      // De clips voor de komende dagen maakt renderNextDay, als er verder niets te doen is.
      const today = live!.today!;
      const days: Record<string, string> = hash === slide.render_hash ? { ...slide.day_clips } : {};
      const png = await renderSlidePng(slide.template, fields, images, brand, live, fonts.files);
      await writeAtomic(previewPath(slide.id), png);
      if (!days[today] || !(await fs.stat(clipPath(days[today]!)).catch(() => null))) days[today] = await saveClip(await pngToClip(png, durationS, { shape, fade: org.transition !== "direct" }));
      for (const d of Object.keys(days)) if (d < today) delete days[d];
      await db.query(
        `UPDATE slides SET render_status = 'done', render_error = NULL, render_hash = $2, clip_sha = $3, clip_duration_ms = $4,
                day_clips = $5, data_refreshed_at = now(), clip_placeholder = false
          WHERE id = $1 AND render_status = 'rendering'`,
        [slide.id, hash, days[today], Math.round(durationS * 1000), days],
      );
      await removeUnusedClips(db, Object.values(slide.day_clips as Record<string, string>));
      return true;
    }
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
      await writeAtomic(previewPath(slide.id), await videoFrame(input, videoMs, { ...opts, portrait: brand.portrait, small: brand.small }));
      clip = await videoToClip(input, durationS, { ...opts, shape, fade });
    } else if (def.ticker) {
      // Scherm in vakken: de opgemaakte dia, met de video in zijn vak en de lichtkrant eroverheen.
      const input = video && mediaPath(video.stored_name);
      if (input) images[videoField!.name] = `data:image/png;base64,${(await videoFrame(input, videoMs)).toString("base64")}`;
      const png = await renderSlidePng(slide.template, fields, images, brand, live, fonts.files);
      await writeAtomic(previewPath(slide.id), png);
      clip = await composeClip(png, durationS, {
        video: input ? { input, box: def.videoFrame!(fields, brand), fit: fit === "passend" ? "kleur" : "vullen", color: brand.primary } : undefined,
        ticker: ticker && plan ? { png: await tickerPng(ticker, plan, fonts.files), box: ticker.box, plan } : undefined,
        shape,
        fade,
      });
    } else if (video && def.videoFrame) {
      // Video in een kader: de dia met een beeld uit de video als voorbeeld, en de video speelt
      // in de clip precies binnen de rand van het kader.
      const input = mediaPath(video.stored_name);
      const frame = await videoFrame(input, videoMs);
      images[videoField!.name] = `data:image/png;base64,${frame.toString("base64")}`;
      const png = await renderSlidePng(slide.template, fields, images, brand, undefined, fonts.files);
      await writeAtomic(previewPath(slide.id), png);
      clip = await videoInFrameClip(png, input, def.videoFrame(fields, brand), durationS, {
        fit: fit === "passend" ? "kleur" : "vullen",
        color: brand.primary,
        shape,
        fade,
      });
    } else if (pdf) {
      const clips: Buffer[] = [];
      for (const [i, page] of pages.entries()) {
        const data = await pdfPagePng(mediaPath(pdf.stored_name), page);
        const png = await renderSlidePng(slide.template, fields, { ...images, pdf: `data:image/png;base64,${data.toString("base64")}` }, brand, undefined, fonts.files);
        if (i === 0) await writeAtomic(previewPath(slide.id), png);
        clips.push(await pngToClip(png, pageS, { shape, fade }));
      }
      clip = await joinClips(clips);
    } else if (live?.web) {
      // Momentopname van een webpagina: al precies op schermformaat.
      await writeAtomic(previewPath(slide.id), live.web.png);
      clip = await pngToClip(live.web.png, durationS, { shape, fade });
    } else if (postCount > 1) {
      const clips: Buffer[] = [];
      for (let show = 0; show < postCount; show++) {
        const png = await renderSlidePng(slide.template, fields, images, brand, { instagram: { ...live!.instagram!, show } }, fonts.files);
        if (show === 0) await writeAtomic(previewPath(slide.id), png);
        clips.push(await pngToClip(png, pageS, { shape, fade }));
      }
      clip = await joinClips(clips);
    } else {
      const png = await renderSlidePng(slide.template, fields, images, brand, live, fonts.files);
      await writeAtomic(previewPath(slide.id), png);
      clip = await pngToClip(png, durationS, { kenBurns: def.kenBurns, shape, fade });
    }
    const clipSha = await saveClip(clip);

    // Alleen opslaan als de dia intussen niet opnieuw is gewijzigd (dan staat hij weer op 'pending').
    await db.query(
      `UPDATE slides SET render_status = 'done', render_error = $5, render_hash = $2, clip_sha = $3, clip_duration_ms = $4,
              data_refreshed_at = now(), clip_placeholder = $6
        WHERE id = $1 AND render_status = 'rendering'`,
      [slide.id, hash, clipSha, Math.round(durationS * 1000), renderError, placeholder],
    );
    // Een lange video die elk half uur opnieuw gemaakt wordt, zou de schijf anders snel vullen.
    if (def.feedFor && slide.clip_sha) await removeUnusedClips(db, [slide.clip_sha]);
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
    if ((!t.feed && !t.feedFor) || t.feed === "menu") continue;
    const refresh = t.fields.find((f) => f.name === "refresh");
    defaults[t.id] = Number(refresh?.options?.[0]?.[0] ?? 15);
  }
  const res = await db.query(
    `UPDATE slides SET render_status = 'pending'
      WHERE template = ANY($1) AND enabled AND render_status IN ('done', 'error')
        AND ($2::uuid IS NULL OR org_id = $2)
        -- Scherm in vakken met eigen tekst: er valt niets op te halen.
        AND NOT (template = 'vakken' AND fields->>'side' IS NOT DISTINCT FROM 'tekst')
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
      await queueNewDay(db).catch((err) => console.error("Aftel-dia's bijwerken mislukt:", err));
      await renewTokens(db).catch((err) => console.error("Instagram-koppelingen verlengen mislukt:", err));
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
    const worked = await renderNext(db)
      .then((done) => done || renderNextDay(db))
      .catch((err) => {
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
