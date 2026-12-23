import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { canvaLink } from "../src/canva.js";
import { config } from "../src/config.js";
import type { Db } from "../src/db.js";
import { cleanCaption, parseSignedRequest, renewTokens } from "../src/instagram.js";
import { clearNewsCache } from "../src/news.js";
import { currentPlaylist } from "../src/presentation-playlist.js";
import { clipPath } from "../src/storage.js";
import { queueFeedRefresh, renderNext } from "../src/worker.js";
import { login, post, setupTestApp, signup } from "./helpers.js";

describe("canva-links", () => {
  const embed = "https://www.canva.com/design/DAGi7rMbwQI/DL_b2qdGHZhErapcUnzRlQ/view?embed";
  it("maakt van elke bruikbare link het adres van alleen het ontwerp", () => {
    expect(canvaLink(embed)).toEqual({ url: embed });
    expect(canvaLink("www.canva.com/design/DAGi7rMbwQI/DL_b2qdGHZhErapcUnzRlQ/view?utm_content=x&utm_medium=link")).toEqual({ url: embed });
    expect(canvaLink(`<div style="x"><iframe loading="lazy" src="${embed}&amp;meta"></iframe></div><a href="https://www.canva.com/">x</a>`)).toEqual({ url: embed });
    expect(canvaLink("https://www.canva.com/design/DAF1/abc/watch?embed")).toEqual({ url: "https://www.canva.com/design/DAF1/abc/watch?embed" });
  });
  it("weigert andere links met uitleg", () => {
    expect(canvaLink("https://www.canva.com/design/DAF1/abc/edit")).toMatchObject({ error: expect.stringContaining("bewerken") });
    expect(canvaLink("https://canva.link/abc")).toMatchObject({ error: expect.stringContaining("Korte links") });
    for (const bad of ["", "hallo", "https://canva.com.evil.nl/design/DAF1/abc/view", "https://evil.nl/?u=https://www.canva.com/design/DAF1/abc/view", "https://www.canva.com/templates"])
      expect(canvaLink(bad), bad).toHaveProperty("error");
  });
});

describe("bijschrift", () => {
  it("haalt emoji en de rij hashtags aan het eind weg", () => {
    expect(cleanCaption("Nieuwe les! 🏊‍♀️🇳🇱\n.\n.\nKom #kijken in het bad.\n#zwemles #drunen")).toBe("Nieuwe les!\nKom #kijken in het bad.");
    expect(cleanCaption("#a #b")).toBe("");
    expect(cleanCaption("woord ".repeat(100)).length).toBeLessThanOrEqual(281);
  });
});

describe("instagram", () => {
  let db: Db;
  let app: FastifyInstance;
  let server: http.Server;
  let base = "";
  let cookie = "";
  let orgId = "";
  let presId = "";
  let slideId = "";
  const publicUrl = config.publicUrl;
  const TOKEN = "IGTOKEN_abcdefghijklmnop";
  type Post = { id: string; caption?: string; media_type: string; media_url?: string; thumbnail_url?: string; timestamp: string };
  let posts: Post[] = [];
  let valid = new Set<string>();
  let exchange: Record<string, string> = {};
  const jpg = execFileSync("ffmpeg", ["-loglevel", "error", "-f", "lavfi", "-i", "color=c=0x3399cc:s=640x800", "-frames:v", "1", "-f", "image2pipe", "-c:v", "mjpeg", "-"]);
  const photo = (id: string, caption: string, extra: Partial<Post> = {}): Post => ({ id, caption, media_type: "IMAGE", media_url: `${base}/${id}.jpg`, timestamp: "2026-12-20T10:00:00+0000", ...extra });

  beforeAll(async () => {
    process.env.FEED_ALLOW_PRIVATE = "true";
    ({ db, app } = await setupTestApp());
    server = http.createServer(async (req, res) => {
      const url = new URL(req.url!, "http://x");
      const json = (code: number, body: unknown) => res.writeHead(code, { "content-type": "application/json" }).end(JSON.stringify(body));
      if (url.pathname.endsWith(".jpg")) return res.writeHead(200, { "content-type": "image/jpeg" }).end(jpg);
      if (url.pathname === "/oauth/access_token") {
        let body = "";
        for await (const c of req) body += c;
        exchange = Object.fromEntries(new URLSearchParams(body));
        return json(200, { data: [{ access_token: "kort", user_id: "app-1", permissions: "instagram_business_basic" }] });
      }
      if (url.pathname === "/access_token") return json(200, { access_token: TOKEN, token_type: "bearer", expires_in: 5_184_000 });
      if (!valid.has(url.searchParams.get("access_token") ?? "")) return json(400, { error: { code: 190, message: "Invalid OAuth access token" } });
      if (url.pathname === "/refresh_access_token") {
        valid.add("IGTOKEN_verlengd_abcdefgh");
        return json(200, { access_token: "IGTOKEN_verlengd_abcdefgh", expires_in: 5_184_000 });
      }
      if (url.pathname === "/v26.0/me") return json(200, { id: "app-1", user_id: "178", username: "zwembad" });
      if (url.pathname === "/v26.0/178/media") return json(200, { data: posts });
      return json(404, {});
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    process.env.INSTAGRAM_GRAPH_URL = base;
    process.env.INSTAGRAM_API_URL = base;
    cookie = await signup(app, "Insta", "insta@test.nl");
    const { rows } = await db.query("SELECT p.id, p.org_id FROM presentations p JOIN organizations o ON o.id = p.org_id WHERE o.name = 'Insta'");
    presId = rows[0].id;
    orgId = rows[0].org_id;
    await db.query("DELETE FROM slides WHERE org_id = $1", [orgId]);
    const created = await post(app, cookie, `/presentations/${presId}/slides`, { template: "instagram", label: "Insta" });
    slideId = /\/slides\/([0-9a-f-]+)/.exec(String(created.headers.location))![1]!;
  });
  beforeEach(() => {
    clearNewsCache();
    valid = new Set([TOKEN]);
    config.publicUrl = "https://signage.test";
    posts = [photo("p1", "Eerste"), photo("p2", "Tweede #opdetv"), { id: "v1", caption: "Reel", media_type: "VIDEO", thumbnail_url: `${base}/v1.jpg`, timestamp: "2026-12-18T10:00:00+0000" }, photo("p3", "Zonder foto", { media_url: undefined })];
  });
  afterAll(async () => {
    config.publicUrl = publicUrl;
    for (const k of ["FEED_ALLOW_PRIVATE", "INSTAGRAM_GRAPH_URL", "INSTAGRAM_API_URL"]) delete process.env[k];
    server.close();
    await app.close();
    await db.end();
  });

  const msg = (res: { headers: Record<string, unknown> }) => decodeURIComponent(String(res.headers.location));
  const renderAll = async () => {
    while (await renderNext(db, orgId));
    return (await db.query("SELECT * FROM slides WHERE id = $1", [slideId])).rows[0];
  };
  const connect = () => post(app, cookie, "/integrations/instagram/token", { token: TOKEN });

  it("zegt op de dia dat er nog geen account is", async () => {
    const s = await renderAll();
    expect(s.render_status).toBe("error");
    expect(s.render_error).toContain("nog geen Instagram-account gekoppeld");
  });

  it("weigert een onjuiste toegangscode en koppelt met een goede", async () => {
    expect(msg(await post(app, cookie, "/integrations/instagram/token", { token: "te kort" }))).toContain("geen toegangscode");
    expect(msg(await post(app, cookie, "/integrations/instagram/token", { token: "IGTOKEN_fout_abcdefghijk" }))).toContain("Koppelen mislukt");
    expect((await db.query("SELECT 1 FROM instagram_accounts")).rowCount).toBe(0);
    expect(msg(await connect())).toContain("@zwembad is gekoppeld");
    const page = await app.inject({ method: "GET", url: "/integrations", headers: { cookie } });
    expect(page.body).toContain("@zwembad");
    expect(page.body).not.toContain(TOKEN);
  });

  it("zet de berichten na elkaar en maakt alleen bij nieuwe berichten een nieuwe clip", async () => {
    await post(app, cookie, `/slides/${slideId}`, { label: "Insta", enabled: "1", duration_s: "3", f_title: "Volg ons" });
    const first = await renderAll();
    expect(first.render_error).toBeNull();
    // Drie berichten met beeld (de reel met zijn omslag), elk 3 seconden.
    expect(first.clip_duration_ms).toBe(9000);
    const age = () => db.query("UPDATE slides SET data_refreshed_at = now() - interval '61 minutes' WHERE id = $1", [slideId]);

    await age();
    clearNewsCache();
    // Meta geeft elke keer andere adressen voor dezelfde foto.
    posts = posts.map((p) => (p.media_url ? { ...p, media_url: `${p.media_url}?sig=2` } : p));
    expect(await queueFeedRefresh(db, orgId)).toBe(1);
    expect((await renderAll()).clip_sha).toBe(first.clip_sha);

    await age();
    clearNewsCache();
    posts = posts.slice(1);
    await queueFeedRefresh(db, orgId);
    const second = await renderAll();
    expect(second.clip_sha).not.toBe(first.clip_sha);
    expect(second.clip_duration_ms).toBe(6000);
  });

  it("toont een raster, en alleen berichten met de hashtag", async () => {
    await post(app, cookie, `/slides/${slideId}`, { label: "Insta", enabled: "1", duration_s: "3", f_layout: "raster" });
    expect((await renderAll()).clip_duration_ms).toBe(3000);
    await post(app, cookie, `/slides/${slideId}`, { label: "Insta", enabled: "1", duration_s: "3", f_hashtag: "#OpDeTv" });
    expect((await renderAll()).clip_duration_ms).toBe(3000);
    await post(app, cookie, `/slides/${slideId}`, { label: "Insta", enabled: "1", duration_s: "3", f_hashtag: "opde" });
    expect((await renderAll()).render_error).toContain("Geen berichten met #opde");
  });

  it("houdt de vorige versie als Meta de koppeling weigert", async () => {
    const before = (await db.query("SELECT clip_sha FROM slides WHERE id = $1", [slideId])).rows[0].clip_sha;
    valid.clear();
    await post(app, cookie, `/slides/${slideId}`, { label: "Insta", enabled: "1", duration_s: "3" });
    const s = await renderAll();
    expect(s.render_status).toBe("done");
    expect(s.clip_sha).toBe(before);
    expect(s.render_error).toContain("Koppel het account opnieuw");
  });

  it("verlengt de toegangscode na twee dagen", async () => {
    await renewTokens(db);
    const token = async () => (await db.query("SELECT access_token, error FROM instagram_accounts WHERE org_id = $1", [orgId])).rows[0];
    expect((await token()).access_token).toBe(TOKEN);
    const old = () => db.query("UPDATE instagram_accounts SET renewed_at = now() - interval '3 days', checked_at = now() - interval '7 hours'");
    await old();
    valid.clear();
    await renewTokens(db);
    expect(await token()).toMatchObject({ access_token: TOKEN, error: expect.stringContaining("accepteert") });
    await old();
    valid.add(TOKEN);
    await renewTokens(db);
    expect(await token()).toEqual({ access_token: "IGTOKEN_verlengd_abcdefgh", error: null });
  });

  it("wist bij ontkoppelen ook de clip, zodat de berichten van het scherm gaan", async () => {
    await connect();
    const s = await renderAll();
    expect(fs.existsSync(clipPath(s.clip_sha))).toBe(true);
    await post(app, cookie, "/integrations/instagram/disconnect", {});
    expect(fs.existsSync(clipPath(s.clip_sha))).toBe(false);
    expect((await renderAll()).clip_sha).toBeNull();
    expect((await currentPlaylist(db, presId, orgId, "Europe/Amsterdam")).slides).toHaveLength(0);
  });

  it("koppelt met de knop via Instagram, en alleen met de juiste state", async () => {
    const admin = await signup(app, "Platform", "platform@beheer.nl");
    expect(msg(await app.inject({ method: "GET", url: "/integrations/instagram/login", headers: { cookie } }))).toContain("nog niet ingesteld");
    expect((await post(app, cookie, "/platform/instellingen/instagram", { app_id: "123", app_secret: "geheim" })).statusCode).toBe(404);
    await post(app, admin, "/platform/instellingen/instagram", { app_id: "123", app_secret: "geheim" });
    expect((await app.inject({ method: "GET", url: "/platform/instellingen", headers: { cookie: admin } })).body).not.toContain("geheim");

    const start = await app.inject({ method: "GET", url: "/integrations/instagram/login", headers: { cookie } });
    const to = new URL(String(start.headers.location));
    expect(to.origin + to.pathname).toBe("https://www.instagram.com/oauth/authorize");
    expect(to.searchParams.get("redirect_uri")).toBe("https://signage.test/integrations/instagram/callback");
    const state = to.searchParams.get("state")!;
    const back = (s: string) =>
      app.inject({ method: "GET", url: `/integrations/instagram/callback?code=abc&state=${encodeURIComponent(s)}`, headers: { cookie: `${cookie}; instagram_state=${encodeURIComponent(state)}` } });
    expect(msg(await back("anders"))).toContain("Koppelen mislukt");
    expect(msg(await back(state))).toContain("@zwembad is gekoppeld");
    expect(exchange).toMatchObject({ client_id: "123", client_secret: "geheim", code: "abc", grant_type: "authorization_code" });
  });

  it("wist de koppeling als Meta een afmelding stuurt met de juiste handtekening", async () => {
    const sign = (secret: string) => {
      const payload = Buffer.from(JSON.stringify({ user_id: "app-1", algorithm: "HMAC-SHA256" })).toString("base64url");
      return `${crypto.createHmac("sha256", secret).update(payload).digest("base64url")}.${payload}`;
    };
    expect(parseSignedRequest(sign("geheim"), "geheim")).toBe("app-1");
    expect((await post(app, "", "/instagram/afmelden", { signed_request: sign("fout") })).statusCode).toBe(400);
    expect((await db.query("SELECT 1 FROM instagram_accounts")).rowCount).toBe(1);
    const ok = await post(app, "", "/instagram/afmelden", { signed_request: sign("geheim") });
    expect(ok.json().confirmation_code).toBeTruthy();
    expect((await db.query("SELECT 1 FROM instagram_accounts")).rowCount).toBe(0);
  });

  it("laat een redacteur niet koppelen", async () => {
    await db.query("UPDATE memberships SET role = 'editor' WHERE org_id = $1", [orgId]);
    const editor = await login(app, "insta@test.nl", "geheim-wachtwoord");
    expect((await post(app, editor!, "/integrations/instagram/token", { token: TOKEN })).statusCode).toBe(403);
    expect((await app.inject({ method: "GET", url: "/integrations/instagram/login", headers: { cookie: editor! } })).statusCode).toBe(403);
  });

  it("slaat een canva-dia op als webpagina van alleen het ontwerp", async () => {
    const created = await post(app, cookie, `/presentations/${presId}/slides`, { template: "canva", label: "Canva" });
    const id = /\/slides\/([0-9a-f-]+)/.exec(String(created.headers.location))![1]!;
    const fields = async () => (await db.query("SELECT fields FROM slides WHERE id = $1", [id])).rows[0].fields;
    await post(app, cookie, `/slides/${id}`, { label: "Canva", enabled: "1", f_url: "https://www.canva.com/design/DAF1/abc/edit" });
    expect(await fields()).toMatchObject({ url: "", link_error: expect.stringContaining("bewerken") });
    await post(app, cookie, `/slides/${id}`, { label: "Canva", enabled: "1", f_url: "https://www.canva.com/design/DAF1/abc/view" });
    expect(await fields()).toEqual({ url: "https://www.canva.com/design/DAF1/abc/view?embed" });
  });
});
