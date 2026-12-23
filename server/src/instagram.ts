/**
 * Berichten van Instagram voor de Instagram-dia, via de officiële "Instagram API with Instagram
 * Login" van Meta. Per organisatie is er één gekoppeld zakelijk of creator-account; koppelen gaat
 * via Instellingen > Koppelingen, met de knop (als de platformbeheerder een Meta-app heeft
 * ingevuld) of met een toegangscode uit het dashboard van Meta.
 */
import crypto from "node:crypto";
import fs from "node:fs/promises";
import { config } from "./config.js";
import type { Db } from "./db.js";
import { FetchError, cached, fetchImage } from "./news.js";
import { localNow } from "./playlist.js";
import type { InstagramSettings } from "./settings.js";
import { previewPath } from "./storage.js";
import type { InstagramData, SlideFields } from "./templates.js";
import { removeUnusedClips } from "./worker.js";

/** Sjabloon-id van de Instagram-dia. */
export const INSTAGRAM_TEMPLATE = "instagram";

const VERSION = "v26.0";
const TIMEOUT_MS = 15_000;
/** Zoveel dagen is een toegangscode geldig. */
const TOKEN_DAYS = 60;
/** Zoveel van de nieuwste berichten bekijken we als er op een hashtag wordt gekozen. */
const LOOK_BACK = 50;

// Alleen de tests wijzen deze adressen naar een nagemaakte server.
const graphUrl = () => process.env.INSTAGRAM_GRAPH_URL ?? "https://graph.instagram.com";
const apiUrl = () => process.env.INSTAGRAM_API_URL ?? "https://api.instagram.com";

/** Meta accepteert de toegangscode niet (meer): verlopen, ingetrokken of niet goed overgenomen. */
export class TokenError extends FetchError {}

type Json = Record<string, unknown>;

async function call(url: string, init?: RequestInit): Promise<Json> {
  let res: Response;
  try {
    res = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    // De oorspronkelijke fout niet doorgeven: daar kan het adres met de toegangscode in staan.
    throw new FetchError("Instagram is niet bereikbaar.");
  }
  const body = (await res.json().catch(() => ({}))) as Json;
  if (res.ok) return body;
  const error = body.error as { code?: number; message?: string } | undefined;
  if (error?.code === 190) throw new TokenError("Instagram accepteert de koppeling niet meer. Koppel het account opnieuw bij Instellingen > Koppelingen.");
  if (error?.code === 4 || error?.code === 17 || res.status === 429) throw new FetchError("Instagram staat even geen verzoeken meer toe; later lukt het weer.");
  throw new FetchError(`Instagram antwoordde met een fout: ${String(error?.message ?? body.error_message ?? `code ${res.status}`).slice(0, 200)}`);
}

const get = (path: string, params: Record<string, string>) => call(`${graphUrl()}/${path}?${new URLSearchParams(params)}`);

/** Meta zet het antwoord soms in een lijst `data` met één onderdeel. */
const single = (body: Json): Json => (Array.isArray(body.data) ? ((body.data[0] as Json) ?? {}) : body);

// ---------- Koppelen ----------

export type InstagramAccount = {
  org_id: string;
  ig_user_id: string;
  username: string;
  access_token: string;
  expires_at: Date;
  renewed_at: Date;
  error: string | null;
};

export async function instagramAccount(db: Db, orgId: string): Promise<InstagramAccount | null> {
  return (await db.query("SELECT * FROM instagram_accounts WHERE org_id = $1", [orgId])).rows[0] ?? null;
}

/** Bewaart de koppeling nadat het account is opgevraagd, en maakt de Instagram-dia's opnieuw. Geeft de gebruikersnaam terug. */
export async function connectInstagram(db: Db, orgId: string, token: string, expiresInS = TOKEN_DAYS * 86_400): Promise<string> {
  const me = single(await get(`${VERSION}/me`, { fields: "id,user_id,username", access_token: token }));
  const username = String(me.username ?? "");
  const userId = String(me.user_id ?? me.id ?? "");
  if (!username || !userId) throw new FetchError("Instagram gaf geen account terug bij deze toegangscode.");
  const previous = await instagramAccount(db, orgId);
  // Een ander account: de berichten van het vorige mogen niet blijven staan.
  if (previous && previous.ig_user_id !== userId) await disconnectInstagram(db, orgId);
  await db.query(
    `INSERT INTO instagram_accounts (org_id, ig_user_id, app_user_id, username, access_token, expires_at)
     VALUES ($1, $2, $3, $4, $5, now() + make_interval(secs => $6))
     ON CONFLICT (org_id) DO UPDATE SET ig_user_id = EXCLUDED.ig_user_id, app_user_id = EXCLUDED.app_user_id, username = EXCLUDED.username,
       access_token = EXCLUDED.access_token, expires_at = EXCLUDED.expires_at, renewed_at = now(), checked_at = now(), error = NULL, connected_at = now()`,
    [orgId, userId, String(me.id ?? userId), username, token, expiresInS],
  );
  await requeue(db, orgId);
  return username;
}

async function requeue(db: Db, orgId: string): Promise<void> {
  await db.query("UPDATE slides SET render_status = 'pending', updated_at = now() WHERE org_id = $1 AND template = $2", [orgId, INSTAGRAM_TEMPLATE]);
}

/**
 * Haalt de koppeling weg, met alles wat we van Instagram bewaarden: de toegangscode, en de clips en
 * voorbeelden van de Instagram-dia's. Die dia's verdwijnen dus van het scherm.
 */
export async function disconnectInstagram(db: Db, orgId: string): Promise<void> {
  await db.query("DELETE FROM instagram_accounts WHERE org_id = $1", [orgId]);
  const { rows } = await db.query("SELECT id, clip_sha FROM slides WHERE org_id = $1 AND template = $2", [orgId, INSTAGRAM_TEMPLATE]);
  await db.query("UPDATE slides SET clip_sha = NULL, render_hash = NULL WHERE org_id = $1 AND template = $2", [orgId, INSTAGRAM_TEMPLATE]);
  await requeue(db, orgId);
  await removeUnusedClips(db, rows.map((r) => r.clip_sha).filter(Boolean));
  for (const r of rows) await fs.rm(previewPath(r.id), { force: true });
}

/** Adres waar Meta de gebruiker na het inloggen naar terugstuurt; moet precies zo in de Meta-app staan. */
export const redirectUri = () => `${config.publicUrl}/integrations/instagram/callback`;

/** Kan een beheerder met de knop koppelen? Daarvoor zijn een Meta-app en het openbare adres van de server nodig. */
export const canLogin = (app: InstagramSettings | null): app is InstagramSettings => !!app && config.publicUrl.startsWith("https://");

export function loginUrl(app: InstagramSettings, state: string): string {
  const params = new URLSearchParams({ client_id: app.appId, redirect_uri: redirectUri(), response_type: "code", scope: "instagram_business_basic", state });
  return `https://www.instagram.com/oauth/authorize?${params}`;
}

/** Wisselt de code uit de doorverwijzing om voor een toegangscode die 60 dagen geldig is. */
export async function tokenFromCode(app: InstagramSettings, code: string): Promise<{ token: string; expiresInS: number }> {
  const short = single(
    await call(`${apiUrl()}/oauth/access_token`, {
      method: "POST",
      body: new URLSearchParams({ client_id: app.appId, client_secret: app.appSecret, grant_type: "authorization_code", redirect_uri: redirectUri(), code: code.replace(/#_$/, "") }),
    }),
  );
  const long = await get("access_token", { grant_type: "ig_exchange_token", client_secret: app.appSecret, access_token: String(short.access_token ?? "") });
  if (!long.access_token) throw new FetchError("Instagram gaf geen toegangscode.");
  return { token: String(long.access_token), expiresInS: Number(long.expires_in) || TOKEN_DAYS * 86_400 };
}

/** Verlengt de toegangscodes. Dat mag pas als een code 24 uur oud is; daarom na twee dagen, met elke 6 uur een nieuwe poging. */
export async function renewTokens(db: Db): Promise<void> {
  const { rows } = await db.query(
    `UPDATE instagram_accounts SET checked_at = now()
      WHERE renewed_at < now() - interval '2 days' AND checked_at < now() - interval '6 hours' AND expires_at > now() RETURNING org_id, access_token`,
  );
  for (const a of rows) {
    try {
      const res = await get("refresh_access_token", { grant_type: "ig_refresh_token", access_token: a.access_token });
      if (!res.access_token) throw new FetchError("Instagram gaf geen nieuwe toegangscode.");
      await db.query(
        "UPDATE instagram_accounts SET access_token = $2, expires_at = now() + make_interval(secs => $3), renewed_at = now(), error = NULL WHERE org_id = $1 AND access_token = $4",
        [a.org_id, res.access_token, Number(res.expires_in) || TOKEN_DAYS * 86_400, a.access_token],
      );
    } catch (err) {
      await db.query("UPDATE instagram_accounts SET error = $2 WHERE org_id = $1 AND access_token = $3", [a.org_id, (err as Error).message.slice(0, 300), a.access_token]);
    }
  }
}

/**
 * Leest het ondertekende bericht dat Meta stuurt als iemand de app verwijdert of om verwijdering
 * van gegevens vraagt. Geeft het gebruikers-id, of null als de handtekening niet klopt.
 */
export function parseSignedRequest(raw: string, appSecret: string): string | null {
  const [signature, payload] = raw.split(".");
  if (!signature || !payload || !appSecret) return null;
  const expected = crypto.createHmac("sha256", appSecret).update(payload).digest();
  const given = Buffer.from(signature, "base64url");
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;
  try {
    const id = (JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Json).user_id;
    return id ? String(id) : null;
  } catch {
    return null;
  }
}

/** Haalt alle koppelingen van een Instagram-gebruiker weg (op verzoek van Meta). */
export async function forgetInstagramUser(db: Db, userId: string): Promise<void> {
  const { rows } = await db.query("SELECT org_id FROM instagram_accounts WHERE ig_user_id = $1 OR app_user_id = $1", [userId]);
  for (const r of rows) await disconnectInstagram(db, r.org_id);
}

// ---------- Voor de dia ----------

type Media = { id: string; caption?: string; media_type?: string; media_url?: string; thumbnail_url?: string; timestamp?: string };

/**
 * Bijschrift voor op de tv: zonder emoji (die zitten niet in de lettertypen) en zonder de rij
 * hashtags waar veel berichten mee eindigen.
 */
export function cleanCaption(raw: string, max = 280): string {
  const text = raw
    .replace(/[\p{Extended_Pictographic}\p{Regional_Indicator}\u{1F3FB}-\u{1F3FF}\u200d\ufe0f\u20e3]/gu, "")
    .replace(/(?:\s*#[\p{L}\p{N}_]+)+\s*$/u, "")
    .split(/\n/)
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter((l) => /[\p{L}\p{N}]/u.test(l))
    .join("\n");
  if (text.length <= max) return text;
  return `${text.slice(0, max).replace(/\s+\S*$/, "").replace(/[\s,.;:–-]+$/, "")}…`;
}

const hasTag = (caption: string, tag: string) => (caption.match(/#[\p{L}\p{N}_]+/gu) ?? []).some((t) => t.slice(1).toLowerCase() === tag);

function longDate(timestamp: string | undefined): string {
  // Meta schrijft de tijdzone als +0000, zonder dubbele punt.
  const d = new Date((timestamp ?? "").replace(/([+-]\d{2})(\d{2})$/, "$1:$2"));
  if (Number.isNaN(d.getTime())) return "";
  const sameYear = localNow(config.timezone, d).date.slice(0, 4) === localNow(config.timezone).date.slice(0, 4);
  return new Intl.DateTimeFormat("nl-NL", { timeZone: config.timezone, day: "numeric", month: "long", ...(sameYear ? {} : { year: "numeric" }) }).format(d);
}

/** De nieuwste berichten van het gekoppelde account, met foto (bij een video of reel het omslagbeeld). */
export async function loadInstagram(db: Db, orgId: string, fields: SlideFields): Promise<InstagramData> {
  const account = await instagramAccount(db, orgId);
  if (!account) throw new FetchError("Er is nog geen Instagram-account gekoppeld. Een beheerder doet dat bij Instellingen > Koppelingen.");
  const tag = (fields.hashtag ?? "").trim().replace(/^#/, "").toLowerCase();
  const count = Math.min(Math.max(Number(fields.count) || 6, 1), 8);
  const media = await cached(`instagram:${account.access_token}`, async () => {
    const res = await get(`${VERSION}/${account.ig_user_id}/media`, {
      fields: "id,caption,media_type,media_url,thumbnail_url,timestamp",
      limit: String(LOOK_BACK),
      access_token: account.access_token,
    });
    return (Array.isArray(res.data) ? res.data : []) as Media[];
  }, 60_000);

  const posts: InstagramData["posts"] = [];
  for (const m of media) {
    if (posts.length >= count) break;
    if (tag && !hasTag(m.caption ?? "", tag)) continue;
    // Bij muziek met auteursrecht ontbreekt media_url; het omslagbeeld is er dan nog wel.
    const video = m.media_type === "VIDEO";
    const url = video ? m.thumbnail_url : m.media_url;
    if (!url) continue;
    try {
      const image = await fetchImage(url);
      posts.push({ id: m.id, caption: cleanCaption(m.caption ?? ""), date: longDate(m.timestamp), video, image: image.uri });
    } catch {
      // Eén foto die niet lukt, houdt de rest niet tegen.
    }
  }
  if (!posts.length) throw new FetchError(tag ? `Geen berichten met #${tag} gevonden bij de nieuwste ${LOOK_BACK}.` : "Dit account heeft nog geen berichten met een foto.");
  return { username: account.username, posts };
}
