import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { randomToken } from "../auth.js";
import { config } from "../config.js";
import type { Db } from "../db.js";
import {
  canLogin,
  connectInstagram,
  disconnectInstagram,
  forgetInstagramUser,
  instagramAccount,
  loginUrl,
  parseSignedRequest,
  tokenFromCode,
} from "../instagram.js";
import { FetchError } from "../news.js";
import { instagramSettings } from "../settings.js";
import { html, raw, type Raw } from "../views.js";
import { go } from "./common.js";

const PAGE = "/integrations#instagram";
const STATE_COOKIE = "instagram_state";
const cookiePath = { path: "/integrations/instagram" };

/** Het onderdeel Instagram op de pagina Koppelingen. */
export async function instagramCard(db: Db, orgId: string): Promise<Raw> {
  const account = await instagramAccount(db, orgId);
  const button = canLogin(await instagramSettings(db));
  const day = (d: Date) => new Date(d).toLocaleDateString("nl-NL", { timeZone: config.timezone, day: "numeric", month: "long", year: "numeric" });
  const expired = account && new Date(account.expires_at) < new Date();
  const connect = html`${button
      ? html`<p><a class="btn" href="/integrations/instagram/login">${account ? "Opnieuw koppelen" : "Instagram koppelen"}</a></p>
          <div class="help">Je logt in bij Instagram en geeft toestemming om je berichten te lezen. Dialoop kan niets plaatsen of wijzigen.</div>`
      : ""}
    <details class="opts" ${!button && !account ? raw("open") : ""}><summary>Koppelen met een toegangscode</summary>
      <form method="post" action="/integrations/instagram/token">
        <label for="ig-token">Toegangscode</label><input id="ig-token" type="password" name="token" required maxlength="1000" autocomplete="off">
        <div class="help">Die maak je in het dashboard van Meta, bij <em>API setup with Instagram login</em> &gt; <em>Generate token</em>. In de <a href="/handleiding#instagram">handleiding</a> staat hoe.</div>
        <p><button type="submit">Koppelen</button></p></form></details>`;
  return html`<h2 id="instagram">Instagram</h2>
    <div class="card">${account
      ? html`<div class="row"><div class="grow"><strong>@${account.username}</strong> <span class="badge ${expired || account.error ? "err" : "ok"}">${expired ? "verlopen" : account.error ? "let op" : "gekoppeld"}</span>
            <div class="muted">${expired ? "Koppel het account opnieuw." : `Geldig tot ${day(account.expires_at)}; dat wordt vanzelf verlengd.`}</div>
            ${account.error && !expired ? html`<div class="muted">Verlengen lukte niet: ${account.error}</div>` : ""}</div>
          <form class="inline" method="post" action="/integrations/instagram/disconnect" onsubmit="return confirm('Instagram ontkoppelen? De Instagram-dia\\'s verdwijnen dan van de schermen.')"><button class="danger" type="submit">Ontkoppelen</button></form></div>
          <p class="muted">Voeg aan een presentatie een dia van de soort Instagram toe om de berichten te tonen.</p>`
      : html`<p>Toon de nieuwste berichten van je eigen account op de schermen. Dat kan alleen met een zakelijk account of creator-account op Instagram, niet met een privéaccount.</p>`}
      ${connect}</div>`;
}

/** Koppelen en ontkoppelen; valt onder /integrations en is dus alleen voor beheerders. */
export async function instagramRoutes(app: FastifyInstance, { db }: { db: Db }) {
  const connect = async (req: FastifyRequest, reply: FastifyReply, load: () => Promise<{ token: string; expiresInS?: number }>) => {
    try {
      const { token, expiresInS } = await load();
      const username = await connectInstagram(db, req.user!.orgId, token, expiresInS);
      return go(reply, PAGE, `@${username} is gekoppeld.`);
    } catch (err) {
      if (!(err instanceof FetchError)) throw err;
      return go(reply, PAGE, `Koppelen mislukt: ${err.message}`);
    }
  };

  app.get("/integrations/instagram/login", async (req, reply) => {
    const meta = await instagramSettings(db);
    if (!canLogin(meta)) return go(reply, PAGE, "Koppelen met de knop is op deze server nog niet ingesteld.");
    // De organisatie hoort bij de state: wie intussen van organisatie wisselt, koppelt niet per ongeluk de verkeerde.
    const state = `${randomToken()}.${req.user!.orgId}`;
    reply.setCookie(STATE_COOKIE, state, { ...cookiePath, httpOnly: true, sameSite: "lax", secure: config.secureCookies, maxAge: 900 });
    return reply.redirect(loginUrl(meta, state), 303);
  });

  app.get<{ Querystring: { code?: string; state?: string; error?: string } }>("/integrations/instagram/callback", async (req, reply) => {
    const { code, state, error } = req.query;
    const expected = req.cookies[STATE_COOKIE];
    reply.clearCookie(STATE_COOKIE, cookiePath);
    if (error) return go(reply, PAGE, "Koppelen is afgebroken bij Instagram.");
    const meta = await instagramSettings(db);
    if (!canLogin(meta) || typeof code !== "string" || !state || state !== expected || !state.endsWith(`.${req.user!.orgId}`)) return go(reply, PAGE, "Koppelen mislukt. Probeer het opnieuw.");
    return connect(req, reply, () => tokenFromCode(meta, code));
  });

  app.post("/integrations/instagram/token", async (req, reply) => {
    const body = z.object({ token: z.string().trim().regex(/^[\w.|-]{20,1000}$/) }).safeParse(req.body);
    if (!body.success) return go(reply, PAGE, "Dit is geen toegangscode. Kopieer hem in zijn geheel uit het dashboard van Meta.");
    return connect(req, reply, async () => ({ token: body.data.token }));
  });

  app.post("/integrations/instagram/disconnect", async (req, reply) => {
    await disconnectInstagram(db, req.user!.orgId);
    return go(reply, PAGE, "Instagram is ontkoppeld.");
  });
}

/**
 * Adressen die Meta zelf aanroept als iemand de app bij Instagram verwijdert of vraagt om zijn
 * gegevens te wissen. In beide gevallen wissen we de koppeling met alles wat erbij hoort.
 */
export async function instagramPublicRoutes(app: FastifyInstance, { db }: { db: Db }) {
  app.post("/instagram/afmelden", async (req, reply) => {
    const meta = await instagramSettings(db);
    const signed = (req.body as Record<string, unknown> | undefined)?.signed_request;
    const userId = meta && typeof signed === "string" ? parseSignedRequest(signed, meta.appSecret) : null;
    if (!userId) return reply.code(400).send({ error: "Ongeldig verzoek" });
    await forgetInstagramUser(db, userId);
    return { url: `${config.publicUrl}/instagram/afgemeld`, confirmation_code: randomToken().slice(0, 16) };
  });

  app.get("/instagram/afgemeld", async (_req, reply) =>
    reply.type("text/plain; charset=utf-8").send("Je Instagram-koppeling met Dialoop is gewist, met de berichten die op de schermen stonden."),
  );
}
