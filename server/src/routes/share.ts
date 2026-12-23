import crypto from "node:crypto";
import fs from "node:fs";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { BRAND, LOGO_MARK_SVG } from "../brand.js";
import { config } from "../config.js";
import type { Db } from "../db.js";
import { currentPlaylist, usesClip } from "../presentation-playlist.js";
import { clipPath } from "../storage.js";
import { escapeHtml, html, raw, type Raw } from "../views.js";
import { go, uuid } from "./common.js";
import { playerPage, previewClips, sendClip, type ReviewComment } from "./preview.js";

/**
 * Deellinks voor review: wie de link heeft, ziet de presentatie in de browser zoals op de tv,
 * zonder in te loggen, en kan per dia een opmerking achterlaten. De link hoort bij één
 * presentatie van één organisatie; alles wordt via de link zelf opgezocht.
 */

/** Hoe lang een nieuwe link geldig is. */
export const SHARE_DURATIONS: ReadonlyArray<[string, string, number | null]> = [
  ["7d", "7 dagen", 7],
  ["1d", "1 dag", 1],
  ["30d", "30 dagen", 30],
  ["nooit", "Tot ik hem intrek", null],
];

/** Wat de kijker ziet. */
export const SHARE_SCOPES: ReadonlyArray<[string, string]> = [
  ["tv", "Wat nu op de tv staat"],
  ["alles", "Alle dia's, ook die uit staan of nog niet aan de beurt zijn"],
];

/** Hoeveel opmerkingen er via één link per uur en in totaal bij kunnen (tegen misbruik). */
const COMMENTS_PER_HOUR = 60;
const COMMENTS_MAX = 1000;

const TOKEN = /^[A-Za-z0-9_-]{20,64}$/;

export const serverUrl = (req: FastifyRequest) => config.publicUrl || `${req.protocol}://${req.headers.host ?? "localhost"}`;
export const shareUrl = (req: FastifyRequest, token: string) => `${serverUrl(req)}/bekijk/${token}`;

const fmt = (d: Date | string) =>
  new Date(d).toLocaleString("nl-NL", { timeZone: config.timezone, day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

type ShareRow = {
  id: string;
  org_id: string;
  presentation_id: string;
  token: string;
  label: string;
  scope: "tv" | "alles";
  expires_at: Date | null;
  revoked_at: Date | null;
  presentation_name: string;
  org_name: string;
};

/** Opent de link nog? Ingetrokken of verlopen links geven niets meer prijs. */
const isOpen = (s: { revoked_at: Date | null; expires_at: Date | null }) => !s.revoked_at && (!s.expires_at || new Date(s.expires_at) > new Date());

/** Pagina die een kijker ziet als de link niet (meer) werkt. */
function closedPage(reply: FastifyReply, code: number, text: string) {
  return reply
    .code(code)
    .header("x-robots-tag", "noindex")
    .type("text/html; charset=utf-8")
    .send(`<!doctype html><html lang="nl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>${BRAND.name}</title><style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#f5f6fa;color:#1c2033;font:17px/1.5 system-ui,sans-serif;padding:16px;box-sizing:border-box}
div{background:#fff;border:1px solid #e1e4ee;border-radius:12px;padding:28px 32px;max-width:440px;text-align:center}svg{width:56px;height:56px}</style></head>
<body><div>${LOGO_MARK_SVG}<h1 style="font-size:22px">${escapeHtml(text)}</h1><p>Vraag degene die je de link stuurde om een nieuwe.</p></div></body></html>`);
}

/** De publieke kant: /bekijk/<token>. Staat buiten de beheeromgeving (geen inlog). */
export async function sharePublicRoutes(app: FastifyInstance, { db }: { db: Db }) {
  async function load(token: string): Promise<ShareRow | null> {
    if (!TOKEN.test(token)) return null;
    const { rows } = await db.query(
      `SELECT sh.id, sh.org_id, sh.presentation_id, sh.token, sh.label, sh.scope, sh.expires_at, sh.revoked_at, p.name AS presentation_name, o.name AS org_name
         FROM presentation_shares sh JOIN presentations p ON p.id = sh.presentation_id AND p.org_id = sh.org_id JOIN organizations o ON o.id = sh.org_id
        WHERE sh.token = $1`,
      [token],
    );
    return rows[0] ?? null;
  }

  async function playlist(share: ShareRow) {
    const list = await currentPlaylist(db, share.presentation_id, share.org_id, config.timezone, { everything: share.scope === "alles" });
    return { clips: previewClips(list.slides, (sha) => `/bekijk/${share.token}/clips/${sha}.mp4`), screen: list.orientation, clock: list.clock };
  }

  async function comments(share: ShareRow): Promise<ReviewComment[]> {
    const { rows } = await db.query("SELECT slide_id, author_name, body, created_at FROM share_comments WHERE share_id = $1 ORDER BY created_at", [share.id]);
    return rows.map((r) => ({ slideId: r.slide_id, name: r.author_name, text: r.body, at: new Date(r.created_at).toISOString() }));
  }

  // Geen zoekmachines, geen token in de Referer naar andere sites, en niet bewaren in een gedeelde cache.
  const privateHeaders = (reply: FastifyReply) =>
    reply.header("x-robots-tag", "noindex, nofollow").header("referrer-policy", "no-referrer").header("cache-control", "private, no-store");

  app.get<{ Params: { token: string } }>("/bekijk/:token", async (req, reply) => {
    const share = await load(req.params.token);
    if (!share) return closedPage(reply, 404, "Deze link bestaat niet");
    if (!isOpen(share)) return closedPage(reply, 410, share.revoked_at ? "Deze link is ingetrokken" : "Deze link is verlopen");
    const list = await playlist(share);
    privateHeaders(reply);
    return reply.type("text/html; charset=utf-8").send(
      playerPage({
        title: `${share.presentation_name} · ${share.org_name}`,
        playlistUrl: `/bekijk/${share.token}/playlist.json`,
        clips: list.clips,
        clock: list.clock.enabled ? list.clock.position : null,
        screen: list.screen,
        back: null,
        review: { orgName: share.org_name, presentationName: share.presentation_name, commentUrl: `/bekijk/${share.token}/opmerkingen`, comments: await comments(share) },
      }),
    );
  });

  app.get<{ Params: { token: string } }>("/bekijk/:token/playlist.json", async (req, reply) => {
    const share = await load(req.params.token);
    if (!share || !isOpen(share)) return reply.code(410).send({ error: "Deze link werkt niet meer." });
    privateHeaders(reply);
    return { clips: (await playlist(share)).clips };
  });

  app.get<{ Params: { token: string; sha: string } }>("/bekijk/:token/clips/:sha.mp4", async (req, reply) => {
    const sha = req.params.sha;
    if (!/^[a-f0-9]{64}$/.test(sha)) return reply.code(400).send("Ongeldige clip");
    const share = await load(req.params.token);
    if (!share || !isOpen(share)) return reply.code(410).send("Deze link werkt niet meer.");
    // Alleen clips van dia's in de gedeelde presentatie.
    const own = await db.query(`SELECT 1 FROM slides WHERE presentation_id = $2 AND org_id = $3 AND ${usesClip(1)} LIMIT 1`, [sha, share.presentation_id, share.org_id]);
    const file = clipPath(sha);
    if (!own.rowCount || !fs.existsSync(file)) return reply.code(404).send("Niet gevonden");
    return sendClip(req, reply, file, "private, max-age=86400");
  });

  app.post<{ Params: { token: string } }>("/bekijk/:token/opmerkingen", async (req, reply) => {
    const share = await load(req.params.token);
    if (!share || !isOpen(share)) return reply.code(410).send({ error: "Deze link werkt niet meer; je opmerking is niet verstuurd." });
    const body = z
      .object({ slideId: uuid, name: z.string().trim().min(1).max(80), text: z.string().trim().min(1).max(2000) })
      .safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "Vul je naam en een opmerking in (hooguit 2000 tekens)." });
    const slide = await db.query("SELECT id, label FROM slides WHERE id = $1 AND presentation_id = $2 AND org_id = $3", [body.data.slideId, share.presentation_id, share.org_id]);
    if (!slide.rows[0]) return reply.code(400).send({ error: "Deze dia bestaat niet meer. Ververs de pagina." });
    const { rows: counts } = await db.query(
      "SELECT count(*)::int AS total, count(*) FILTER (WHERE created_at > now() - interval '1 hour')::int AS hour FROM share_comments WHERE share_id = $1",
      [share.id],
    );
    if (counts[0].hour >= COMMENTS_PER_HOUR || counts[0].total >= COMMENTS_MAX)
      return reply.code(429).send({ error: "Er zijn via deze link te veel opmerkingen verstuurd. Probeer het later nog eens." });
    const { rows } = await db.query(
      `INSERT INTO share_comments (org_id, presentation_id, share_id, slide_id, slide_label, author_name, body)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING created_at`,
      [share.org_id, share.presentation_id, share.id, slide.rows[0].id, slide.rows[0].label, body.data.name, body.data.text],
    );
    const comment: ReviewComment = { slideId: slide.rows[0].id, name: body.data.name, text: body.data.text, at: new Date(rows[0].created_at).toISOString() };
    return reply.code(201).header("cache-control", "no-store").send({ comment });
  });
}

/** De beheerkant: links maken en intrekken, opmerkingen afhandelen. Draait achter het inloggen. */
export async function shareAdminRoutes(app: FastifyInstance, { db }: { db: Db }) {
  const ownShare = async (req: FastifyRequest, id: string) => {
    if (!uuid.safeParse(id).success) return null;
    const { rows } = await db.query("SELECT id, presentation_id FROM presentation_shares WHERE id = $1 AND org_id = $2", [id, req.user!.orgId]);
    return rows[0] ?? null;
  };

  app.post<{ Params: { id: string } }>("/presentations/:id/shares", async (req, reply) => {
    if (!uuid.safeParse(req.params.id).success) return reply.code(404).send("Niet gevonden");
    const pres = await db.query("SELECT id FROM presentations WHERE id = $1 AND org_id = $2", [req.params.id, req.user!.orgId]);
    if (!pres.rows[0]) return reply.code(404).send("Niet gevonden");
    const b = (req.body ?? {}) as Record<string, string>;
    const label = String(b.label ?? "").trim().slice(0, 100);
    const days = (SHARE_DURATIONS.find(([v]) => v === b.duration) ?? SHARE_DURATIONS[0]!)[2];
    const scope = SHARE_SCOPES.some(([v]) => v === b.scope) ? b.scope : "tv";
    const token = crypto.randomBytes(18).toString("base64url");
    await db.query(
      `INSERT INTO presentation_shares (org_id, presentation_id, token, label, scope, created_by, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, CASE WHEN $7::int IS NULL THEN NULL ELSE now() + make_interval(days => $7::int) END)`,
      [req.user!.orgId, req.params.id, token, label, scope, req.user!.id, days],
    );
    return go(reply, `/presentations/${req.params.id}#delen`, "Deellink gemaakt. Kopieer hem en stuur hem naar wie moet meekijken.");
  });

  app.post<{ Params: { id: string } }>("/shares/:id/revoke", async (req, reply) => {
    const share = await ownShare(req, req.params.id);
    if (!share) return reply.code(404).send("Niet gevonden");
    await db.query("UPDATE presentation_shares SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL", [share.id]);
    return go(reply, `/presentations/${share.presentation_id}#delen`, "Link ingetrokken. Wie hem opent, ziet de presentatie niet meer.");
  });

  app.post<{ Params: { id: string } }>("/shares/:id/delete", async (req, reply) => {
    const share = await ownShare(req, req.params.id);
    if (!share) return reply.code(404).send("Niet gevonden");
    // De opmerkingen blijven bij de presentatie staan.
    await db.query("DELETE FROM presentation_shares WHERE id = $1", [share.id]);
    return go(reply, `/presentations/${share.presentation_id}#delen`, "Link verwijderd. De opmerkingen blijven staan.");
  });

  app.post<{ Params: { id: string } }>("/comments/:id/resolve", async (req, reply) => {
    if (!uuid.safeParse(req.params.id).success) return reply.code(404).send("Niet gevonden");
    const reopen = (req.body as Record<string, string> | undefined)?.reopen === "1";
    const { rows } = await db.query(
      `UPDATE share_comments SET resolved_at = CASE WHEN $3 THEN NULL ELSE now() END WHERE id = $1 AND org_id = $2 RETURNING presentation_id`,
      [req.params.id, req.user!.orgId, reopen],
    );
    if (!rows[0]) return reply.code(404).send("Niet gevonden");
    return go(reply, `/presentations/${rows[0].presentation_id}#opmerkingen`, reopen ? "Opmerking staat weer open." : "Opmerking afgehandeld.");
  });
}

/** Aantal open opmerkingen per dia van een presentatie, voor de dialijst. */
export async function openCommentCounts(db: Db, presentationId: string, orgId: string): Promise<Map<string, number>> {
  const { rows } = await db.query(
    "SELECT slide_id, count(*)::int AS n FROM share_comments WHERE presentation_id = $1 AND org_id = $2 AND resolved_at IS NULL AND slide_id IS NOT NULL GROUP BY slide_id",
    [presentationId, orgId],
  );
  return new Map(rows.map((r) => [r.slide_id as string, r.n as number]));
}

const COPY_SCRIPT = `document.addEventListener("click", async (e) => {
  const b = e.target.closest("button[data-copy]");
  if (!b) return;
  const input = document.getElementById(b.dataset.copy);
  input.select();
  try { await navigator.clipboard.writeText(input.value); } catch { document.execCommand("copy"); }
  const t = b.textContent; b.textContent = "Gekopieerd"; setTimeout(() => (b.textContent = t), 1500);
});`;

/** Onderdelen voor de presentatiepagina: de opmerkingen van kijkers en de deellinks. */
export async function shareSections(db: Db, req: FastifyRequest, presentationId: string): Promise<{ comments: Raw; shares: Raw }> {
  const orgId = req.user!.orgId;
  const { rows: comments } = await db.query(
    `SELECT c.id, c.slide_id, c.slide_label, c.author_name, c.body, c.created_at, c.resolved_at, sh.label AS share_label, s.position
       FROM share_comments c LEFT JOIN presentation_shares sh ON sh.id = c.share_id LEFT JOIN slides s ON s.id = c.slide_id
      WHERE c.presentation_id = $1 AND c.org_id = $2
      ORDER BY c.resolved_at IS NOT NULL, c.resolved_at DESC NULLS FIRST, s.position NULLS LAST, c.created_at`,
    [presentationId, orgId],
  );
  const { rows: shares } = await db.query(
    `SELECT sh.id, sh.token, sh.label, sh.scope, sh.created_at, sh.expires_at, sh.revoked_at, u.name AS created_by,
            (SELECT count(*)::int FROM share_comments c WHERE c.share_id = sh.id) AS comments
       FROM presentation_shares sh LEFT JOIN users u ON u.id = sh.created_by
      WHERE sh.presentation_id = $1 AND sh.org_id = $2 ORDER BY sh.created_at DESC`,
    [presentationId, orgId],
  );

  const comment = (c: Record<string, any>) => html`<div class="card row comment ${c.resolved_at ? "off" : ""}">
    <div class="grow"><div>${c.slide_id ? html`<a href="/slides/${c.slide_id}"><strong>${c.slide_label}</strong></a>` : html`<strong>${c.slide_label}</strong> <span class="badge">Dia verwijderd</span>`}
      <span class="muted"> · ${c.author_name} · ${fmt(c.created_at)}${c.share_label ? html` · via link "${c.share_label}"` : ""}</span></div>
      <div style="white-space:pre-wrap;overflow-wrap:anywhere;margin-top:4px">${c.body}</div></div>
    <form class="inline" method="post" action="/comments/${c.id}/resolve">${c.resolved_at ? html`<input type="hidden" name="reopen" value="1"><button class="secondary" type="submit">Weer openzetten</button>` : html`<button class="secondary" type="submit">Afgehandeld</button>`}</form></div>`;
  const open = comments.filter((c) => !c.resolved_at);
  const done = comments.filter((c) => c.resolved_at);
  const commentsHtml = comments.length
    ? html`<h2 id="opmerkingen">Opmerkingen van kijkers${open.length ? html` <span class="badge warn">${open.length} open</span>` : ""}</h2>
      ${open.length ? open.map(comment) : html`<p class="muted">Alle opmerkingen zijn afgehandeld.</p>`}
      ${done.length ? html`<details class="card"><summary>Afgehandeld (${done.length})</summary><div style="margin-top:12px">${done.slice(0, 50).map(comment)}</div></details>` : ""}`
    : html``;

  const state = (s: Record<string, any>) =>
    s.revoked_at
      ? html`<span class="badge err">Ingetrokken</span>`
      : s.expires_at && new Date(s.expires_at) <= new Date()
        ? html`<span class="badge">Verlopen</span>`
        : html`<span class="badge ok">Werkt</span>`;
  const sharesHtml = html`<h2 id="delen">Delen voor review</h2>
    <p class="muted">Maak een link waarmee iemand deze presentatie in de browser bekijkt, zonder in te loggen en zonder speler. De kijker kan bij elke dia een opmerking achterlaten; die zie je hier.</p>
    ${shares.map(
      (s) => html`<div class="card"><div class="row"><div class="grow"><strong>${s.label || "Deellink"}</strong> ${state(s)}
        <div class="muted">${SHARE_SCOPES.find(([v]) => v === s.scope)?.[1] ?? ""} · gemaakt ${fmt(s.created_at)}${s.created_by ? html` door ${s.created_by}` : ""} ·
          ${s.revoked_at ? html`ingetrokken ${fmt(s.revoked_at)}` : s.expires_at ? html`${new Date(s.expires_at) > new Date() ? "geldig tot" : "verlopen op"} ${fmt(s.expires_at)}` : "geldig tot je hem intrekt"}
          · ${s.comments === 1 ? "1 opmerking" : `${s.comments} opmerkingen`}</div></div>
        ${isOpen(s) ? html`<form class="inline" method="post" action="/shares/${s.id}/revoke" onsubmit="return confirm('Link intrekken? Wie hem heeft, kan de presentatie dan niet meer bekijken.')"><button class="secondary" type="submit">Intrekken</button></form>` : html`<form class="inline" method="post" action="/shares/${s.id}/delete"><button class="secondary" type="submit">Verwijderen</button></form>`}</div>
        ${isOpen(s) ? html`<div class="row" style="margin-top:8px"><input class="grow" id="share-${s.id}" type="text" readonly value="${shareUrl(req, s.token)}" style="width:auto" onfocus="this.select()">
          <button type="button" data-copy="share-${s.id}">Kopiëren</button><a class="btn secondary" href="/bekijk/${s.token}" target="_blank" rel="noopener">Openen</a></div>` : ""}</div>`,
    )}
    <form class="card" method="post" action="/presentations/${presentationId}/shares">
      <label for="sh-label">Voor wie (alleen voor jezelf)</label><input id="sh-label" type="text" name="label" maxlength="100" placeholder="Bijvoorbeeld Directie of Marketing">
      <div class="row"><div class="grow"><label for="sh-dur">Geldig</label><select id="sh-dur" name="duration">${SHARE_DURATIONS.map(([v, l]) => html`<option value="${v}">${l}</option>`)}</select></div>
        <div class="grow"><label for="sh-scope">Wat de kijker ziet</label><select id="sh-scope" name="scope">${SHARE_SCOPES.map(([v, l]) => html`<option value="${v}">${l}</option>`)}</select></div></div>
      <div class="help">Iedereen met de link kan meekijken; stuur hem alleen naar wie het moet zien. Je kunt hem altijd intrekken.</div>
      <p><button type="submit">Deellink maken</button></p></form>
    <script>${raw(COPY_SCRIPT)}</script>`;
  return { comments: commentsHtml, shares: sharesHtml };
}
