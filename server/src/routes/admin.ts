import crypto from "node:crypto";
import fs from "node:fs";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { BRAND, LOGO_MARK_SVG } from "../brand.js";
import { z } from "zod";
import { DUMMY_HASH, SESSION_COOKIE, createSession, deleteSession, getSessionUser, isPlatformAdmin, sha256, switchSessionOrg, verifyPassword, type SessionUser } from "../auth.js";
import { config } from "../config.js";
import type { Db } from "../db.js";
import { waitText } from "../login-guard.js";
import { createOrganization } from "../orgs.js";
import { generateSettingsPin, normalizePairingCode } from "../pairing.js";
import { todayIn } from "../playlist.js";
import { isDay } from "../countdown.js";
import { parsePages, pdfPageCount, pdfPagePng } from "../pdf.js";
import { MAX_VIDEO_BYTES, storeUpload } from "../media.js";
import { mediaPath, mimeLike, previewPath, screenshotPath } from "../storage.js";
import { mailConfigured, parseEmails, sendMail } from "../mail.js";
import { API_SLIDE_LABEL } from "./api.js";
import { PLAYER_COMMANDS, type PlayerCommand } from "./player.js";
import { STYLE_FIELDS, freeStage, getTemplate, isStyleField, oneByOne, pick, resolveFields, templates, type FieldDef, type FieldGroup, type LiveData, type TemplateDef } from "../templates.js";
import { CLOCK_POSITIONS, TRANSITIONS, webMode, webSlide } from "../presentation-playlist.js";
import { branchPicker, html, raw } from "../views.js";
import { applyBranch, getBranch } from "../branches.js";
import { fitSmall, renderSlidePng, videoFrame, type VideoFit } from "../render.js";
import { BUILTIN_FONTS, CUSTOM_FONT, FONT_CHOICES, builtinFont } from "../fonts.js";
import { MAX_LAYOUT, itemsFor, parseLayout } from "../free.js";
import { CONVERTIBLE, toFree } from "../free-convert.js";
import { VRIJ_EDITOR_URL, editorRoutes, freeEditor } from "./free-editor.js";
import { ORIENTATIONS, dataUri, isPortrait, loadBrand, loadLive, loadMedia, removeUnusedClips, type Orientation } from "../worker.js";
import { menuCategories } from "../menu.js";
import { menuRoutes } from "./menu.js";
import { ADMIN_ONLY_PREFIXES, go, send, uuid } from "./common.js";
import { previewRoutes } from "./preview.js";
import { transferRoutes } from "./transfer.js";
import { platformRoutes, signupOpen } from "./platform.js";
import { userRoutes } from "./users.js";
import { integrationRoutes } from "./integrations.js";
import { billingRoutes } from "./billing.js";
import { backupRoutes } from "./backup.js";
import { openCommentCounts, shareAdminRoutes, shareSections } from "./share.js";
import { groupOptions, groupedPlayers, groupsSection, loadGroups, ownGroup, playerGroupRoutes } from "./player-groups.js";
import { planningLine, planningRoutes } from "./planning.js";
import { reportRoutes } from "./report.js";
import { PLAYS_PRESENTATION, loadWindows, windowsFor } from "../planning.js";
import { existingSlideForm, sharedCard, sharedSlideRoutes, sharedUses, useNames, type SharedUse } from "./shared-slides.js";
import { reportsSection, supportAdminRoutes } from "./support.js";

declare module "fastify" {
  interface FastifyRequest {
    user: SessionUser | null;
  }
}

const DAY_NAMES = ["ma", "di", "wo", "do", "vr", "za", "zo"];

/** Knoppen voor opdrachten op afstand, met wat er gebeurt. */
const COMMAND_LABELS: Record<PlayerCommand, { button: string; done: string; confirm?: string }> = {
  screenshot: { button: "Schermafbeelding maken", done: "Schermafbeelding gemaakt" },
  "tv-on": { button: "Tv nu aan", done: "Tv aangezet" },
  "tv-off": { button: "Tv nu uit", done: "Tv uitgezet", confirm: "Tv uitzetten? Hij gaat weer aan bij het volgende aan-moment van het schema, of met Tv nu aan." },
  "clear-cache": { button: "Clips opnieuw downloaden", done: "Clips gewist en opnieuw gedownload" },
  restart: { button: "Speler herstarten", done: "Speler herstart" },
  reboot: { button: "Apparaat opnieuw opstarten", done: "Apparaat opnieuw opgestart", confirm: "Het apparaat opnieuw opstarten? Het scherm is dan ongeveer een minuut zwart." },
};

/** Stand van het scherm bij een presentatie (zie migratie 009). */
const ORIENTATION_LABELS: Array<[Orientation, string]> = [
  ["liggend", "Liggend (gewoon)"],
  ["staand-rechtsom", "Staand: tv een kwartslag rechtsom gedraaid"],
  ["staand-linksom", "Staand: tv een kwartslag linksom gedraaid"],
  ["klein", "Klein scherm van 4 tot 5 inch (zoals een Lenovo Smart Clock)"],
];

/** Stand van het apparaat per speler (zie migratie 016); alleen de Android-speler doet hier iets mee. */
const ROTATIONS: Array<[string, string]> = [
  ["auto", "Automatisch (volgens de standsensor)"],
  ["normaal", "Liggend"],
  ["omgekeerd", "Liggend, op z'n kop (180 graden gedraaid)"],
];

/**
 * Werkt het voorbeeld bij terwijl je typt of iets kiest, zonder op te slaan: het formulier gaat
 * (na een korte pauze) naar data-live-url, en het plaatje dat terugkomt vervangt het voorbeeld.
 */
const LIVE_SCRIPT = `document.addEventListener("DOMContentLoaded", () => {
  const form = document.querySelector("form[data-live-url]");
  if (!form) return;
  const img = document.getElementById("live-img");
  const note = document.getElementById("live-note");
  let timer, seq = 0, url;
  const update = async () => {
    const n = ++seq;
    note.textContent = "Voorbeeld bijwerken…";
    try {
      const res = await fetch(form.dataset.liveUrl, { method: "POST", body: new URLSearchParams(new FormData(form)) });
      if (n !== seq) return;
      if (!res.ok) { note.textContent = "Voorbeeld kon niet worden gemaakt."; return; }
      const blob = await res.blob();
      if (url) URL.revokeObjectURL(url);
      url = URL.createObjectURL(blob);
      img.src = url;
      note.textContent = form.dataset.liveNote;
    } catch { if (n === seq) note.textContent = "Geen verbinding met de server."; }
  };
  const later = () => { clearTimeout(timer); timer = setTimeout(update, 350); };
  form.addEventListener("input", later);
  form.addEventListener("change", later);
  if (form.dataset.liveNow) update();
});`;

/** Verbergt opties die bij de huidige keuze niet van toepassing zijn (bijv. kleuren bij een foto als achtergrond). */
const SHOW_IF_SCRIPT = `(() => {
  const els = [...document.querySelectorAll("[data-show-field]")];
  const update = () => {
    for (const el of els) {
      // Zichtbaar als een van de genoemde velden (komma-gescheiden) een van de waarden heeft.
      const values = el.dataset.showValues.split(",");
      el.hidden = !el.dataset.showField.split(",").some((id) => {
        const src = document.getElementById(id);
        return !!src && !src.closest(".field[hidden]") && values.includes(src.value);
      });
    }
  };
  // Twee keer, voor opties die afhangen van een optie die zelf verborgen kan zijn.
  const run = () => { update(); update(); };
  document.addEventListener("change", run);
  run();
})();`;


const optDate = z.preprocess((v) => (v === "" || v === undefined ? null : v), z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable());
const optInt = (min: number, max: number) => z.preprocess((v) => (v === "" || v === undefined ? null : Number(v)), z.number().int().min(min).max(max).nullable());
/** Groep bij een speler; leeg of afwezig (er zijn nog geen groepen) = geen groep. */
const groupField = z.preprocess((v) => v || null, uuid.nullable());
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/);

type MediaOption = { id: string; filename: string; mime: string };

/**
 * Invoerveld voor een dia- of opmaakveld. Met `inherit` (de omschrijving van de keuze bij
 * Huisstijl) krijgt een keuzelijst bovenaan "Zoals bij Huisstijl", met lege waarde.
 */
function fieldInput(f: FieldDef, value: string, media: MediaOption[], inherit: string | null = null, cats: Array<{ id: string; name: string; items: number }> = []) {
  const id = `f_${f.name}`;
  if (f.kind === "categories") {
    const on = new Set(value.split(","));
    return html`<fieldset class="field cats"><legend>${f.label}</legend>${cats.length
      ? cats.map(
          (c) => html`<label><input type="checkbox" name="${id}" value="${c.id}" ${on.has(c.id) ? raw("checked") : ""}> ${c.name} <span class="muted">(${c.items})</span></label>`,
        )
      : html`<p class="muted">De menukaart is nog leeg.</p>`}
      <div class="help">${f.help} Producten en prijzen wijzig je bij <a href="/menu">Menukaart</a>.</div></fieldset>`;
  }
  const input =
    f.kind === "text"
      ? html`<input id="${id}" type="text" name="${id}" value="${value}" ${f.placeholder ? html`placeholder="${f.placeholder}"` : ""} ${f.required ? raw("required") : ""}>`
      : f.kind === "date"
        ? html`<input id="${id}" type="date" name="${id}" value="${value}" ${f.required ? raw("required") : ""}>`
      : f.kind === "select"
        ? html`<select id="${id}" name="${id}">${inherit !== null ? html`<option value="" ${value ? "" : raw("selected")}>Zoals bij Huisstijl (${inherit})</option>` : ""}${f.options!.map(
            ([v, l]) => html`<option value="${v}" ${(inherit !== null ? v === value : v === pick({ [f.name]: value }, f)) ? raw("selected") : ""}>${l}</option>`,
          )}</select>`
        : f.kind === "color"
          ? html`<input id="${id}" type="color" name="${id}" value="${/^#[0-9a-fA-F]{6}$/.test(value) ? value : f.default}" style="width:80px;height:40px;padding:2px">`
          : f.kind === "image" || f.kind === "video" || f.kind === "pdf"
            ? html`<select id="${id}" name="${id}"><option value="">Geen</option>${media
                .filter((m) => m.mime.startsWith(mimeLike(f.kind).replace("%", "")))
                .map((m) => html`<option value="${m.id}" ${m.id === value ? raw("selected") : ""}>${m.filename}</option>`)}</select>
                <div class="help">Nieuwe ${{ video: "video's", pdf: "pdf's", image: "foto's" }[f.kind]} upload je bij <a href="/media">Media</a>.</div>`
            : html`<textarea id="${id}" name="${id}">${value}</textarea>`;
  const cond = f.showIf ? raw(` data-show-field="f_${f.showIf.field}" data-show-values="${f.showIf.values.join(",")}"`) : "";
  return html`<div class="field"${cond}><label for="${id}">${f.label}</label>${input}${f.help ? html`<div class="help">${f.help}</div>` : ""}</div>`;
}

/** Knop om een dia te verwijderen, met een bevestiging die de naam van de dia noemt. */
function deleteSlideForm(s: { id: string; label: string }, uses: SharedUse[] = [], text = "Verwijderen") {
  const question = uses.length
    ? `Dia “${s.label}” uit deze presentatie verwijderen? In ${useNames(uses)} blijft hij staan.`
    : `Dia “${s.label}” verwijderen? Dit kun je niet ongedaan maken. Wil je hem alleen tijdelijk van het scherm halen, zet hem dan uit.`;
  return html`<form class="inline" method="post" action="/slides/${s.id}/delete" data-confirm="${question}" onsubmit="return confirm(this.dataset.confirm)"><button class="danger" type="submit">${text}</button></form>`;
}

function slideState(s: { template: string; fields: Record<string, string>; enabled: boolean; show_from: string | null; show_until: string | null; render_status: string }, today: string) {
  if (!s.enabled) return html`<span class="badge">Uit</span>`;
  if (getTemplate(s.template).daily && !isDay(s.fields.date)) return html`<span class="badge warn">Nog geen datum</span>`;
  if (getTemplate(s.template).daily && s.fields.date! < today) return html`<span class="badge warn">Verlopen</span>`;
  if (s.show_until && s.show_until < today) return html`<span class="badge warn">Verlopen</span>`;
  if (s.show_from && s.show_from > today) return html`<span class="badge warn">Vanaf ${s.show_from}</span>`;
  if (s.render_status === "error") return html`<span class="badge err">Fout bij renderen</span>`;
  if (s.render_status !== "done") return html`<span class="badge warn">Wordt gemaakt…</span>`;
  return html`<span class="badge ok">Op het scherm</span>`;
}

export async function adminRoutes(app: FastifyInstance, { db }: { db: Db }) {
  app.decorateRequest("user", null);

  app.addHook("preHandler", async (req, reply) => {
    req.user = await getSessionUser(db, req.cookies[SESSION_COOKIE]);
    const open = ["/login", "/signup"].includes(req.routeOptions.url ?? "");
    if (!req.user && !open) return go(reply, "/login");
    const url = req.routeOptions.url ?? "";
    if (req.user?.role === "editor" && ADMIN_ONLY_PREFIXES.some((p) => url === p || url.startsWith(`${p}/`))) {
      return reply.code(403).type("text/html; charset=utf-8").send("Alleen een beheerder kan dit onderdeel gebruiken.");
    }
  });

  await previewRoutes(app, { db });
  await sharedSlideRoutes(app, { db });
  await editorRoutes(app);
  await userRoutes(app, { db });
  await billingRoutes(app, { db });
  await transferRoutes(app, { db });
  await platformRoutes(app, { db });
  await backupRoutes(app, { db });
  await integrationRoutes(app, { db });
  await menuRoutes(app, { db });
  await shareAdminRoutes(app, { db });
  await supportAdminRoutes(app, { db });
  await playerGroupRoutes(app, { db });
  await planningRoutes(app, { db });
  await reportRoutes(app, { db });

  const setSessionCookie = (reply: FastifyReply, token: string) =>
    reply.setCookie(SESSION_COOKIE, token, { path: "/", httpOnly: true, sameSite: "lax", secure: config.secureCookies, maxAge: 30 * 86400 });

  // ---------- Inloggen en aanmelden ----------

  const loginPage = async (req: FastifyRequest, reply: FastifyReply, error = "") =>
    send(
      reply,
      req,
      "Inloggen",
      html`<div class="login-mark">${raw(LOGO_MARK_SVG)}</div><div class="card" style="max-width:420px;margin:0 auto 40px"><h1>Inloggen bij ${BRAND.name}</h1>
      ${error ? html`<div class="flash" role="alert">${error}</div>` : ""}
      <form method="post" action="/login"><label for="email">E-mailadres</label><input id="email" type="email" name="email" required autofocus>
      <label for="password">Wachtwoord</label><input id="password" type="password" name="password" required>
      <p><button type="submit">Inloggen</button></p></form>
      <p><a href="/wachtwoord-vergeten">Wachtwoord vergeten?</a></p>
      ${(await signupOpen(db)) ? html`<p class="muted">Nog geen account? <a href="/signup">Maak een organisatie aan</a>.</p>` : ""}</div>`,
    );

  app.get("/login", async (req, reply) => {
    if (req.user) return go(reply, "/presentations");
    return loginPage(req, reply);
  });

  app.post("/login", async (req, reply) => {
    const body = z.object({ email: z.string(), password: z.string() }).safeParse(req.body);
    if (!body.success) return go(reply, "/login", "Vul je e-mailadres en wachtwoord in.");
    const { rows } = await db.query("SELECT id, password_hash FROM users WHERE email = lower($1)", [body.data.email.trim()]);
    // Een onbekend e-mailadres telt net zo mee, zodat de rem niet verraadt welke accounts bestaan.
    const account = rows[0]?.id ?? sha256(body.data.email.trim().toLowerCase());
    const wait = app.loginGuard.attempt(account, req.ip);
    if (wait) {
      req.log.warn({ ip: req.ip }, "Inloggen geweigerd: te veel mislukte pogingen");
      reply.code(429).header("retry-after", wait);
      return loginPage(req, reply, `Er is te vaak een verkeerd wachtwoord ingevuld. Wacht ${waitText(wait)} en probeer het opnieuw, of klik hieronder op Wachtwoord vergeten.`);
    }
    // Altijd een hash vergelijken, ook als de gebruiker niet bestaat, zodat de responstijd niets verraadt.
    const ok = await verifyPassword(body.data.password, rows[0]?.password_hash ?? DUMMY_HASH);
    if (!rows[0] || !ok) return go(reply, "/login", "E-mailadres of wachtwoord klopt niet.");
    app.loginGuard.success(account, req.ip);
    const member = await db.query("SELECT 1 FROM memberships WHERE user_id = $1", [rows[0].id]);
    if (!member.rowCount && !isPlatformAdmin(body.data.email.trim())) return go(reply, "/login", "Je account hoort niet (meer) bij een organisatie. Vraag een beheerder om je toe te voegen.");
    setSessionCookie(reply, await createSession(db, rows[0].id));
    return go(reply, "/presentations");
  });

  app.post("/logout", async (req, reply) => {
    await deleteSession(db, req.cookies[SESSION_COOKIE]);
    reply.clearCookie(SESSION_COOKIE, { path: "/" });
    return go(reply, "/login");
  });

  app.get("/signup", async (req, reply) => {
    if (!(await signupOpen(db))) return reply.code(404).send("Aanmelden staat uit");
    return send(
      reply,
      req,
      "Organisatie aanmaken",
      html`<div class="card" style="max-width:760px;margin:40px auto"><h1>Organisatie aanmaken</h1>
      <form method="post" action="/signup">
      <label for="orgName">Naam van de organisatie</label><input id="orgName" type="text" name="orgName" required placeholder="Zwemschool De Golf">
      <label for="userName">Jouw naam</label><input id="userName" type="text" name="userName" required>
      <label for="email">E-mailadres</label><input id="email" type="email" name="email" required>
      <label for="password">Wachtwoord</label><input id="password" type="password" name="password" required minlength="10">
      <div class="help">Minstens 10 tekens.</div>
      <label>Waar begin je mee?</label>
      <div class="help">Je krijgt een presentatie met voorbeelddia's en een huisstijl die bij je branche past. De dia's staan uit tot je de tekst hebt aangepast. Alles kun je later veranderen.</div>
      ${branchPicker()}
      <p><button type="submit">Aanmaken</button></p></form></div>`,
    );
  });

  app.post("/signup", async (req, reply) => {
    if (!(await signupOpen(db))) return reply.code(404).send("Aanmelden staat uit");
    const body = z
      .object({ orgName: z.string().trim().min(2).max(100), userName: z.string().trim().min(1).max(100), email: z.string().trim().email(), password: z.string().min(10).max(200), branch: z.string().max(40).optional() })
      .safeParse(req.body);
    if (!body.success) return go(reply, "/signup", "Controleer de velden; het wachtwoord moet minstens 10 tekens hebben.");
    const exists = await db.query("SELECT 1 FROM users WHERE email = lower($1)", [body.data.email]);
    if (exists.rowCount) return go(reply, "/signup", "Er bestaat al een account met dit e-mailadres.");
    const { userId, presentationId } = await createOrganization(db, body.data);
    setSessionCookie(reply, await createSession(db, userId));
    return go(reply, `/presentations/${presentationId}`, "Welkom! Je organisatie heeft voorbeelddia's gekregen. Pas de tekst aan en zet ze aan.");
  });

  // Bedrijfskiezer: wisselen tussen de organisaties waar je bij hoort.
  app.post("/switch-org", async (req, reply) => {
    const orgId = uuid.safeParse((req.body as Record<string, string>)?.org_id);
    if (!orgId.success || !(await switchSessionOrg(db, req.cookies[SESSION_COOKIE], req.user!, orgId.data)))
      return go(reply, "/presentations", "Je hebt geen toegang tot die organisatie.");
    const org = req.user!.orgs.find((o) => o.id === orgId.data);
    return go(reply, "/presentations", `Je werkt nu in ${org?.name ?? "de gekozen organisatie"}.`);
  });

  // ---------- Presentaties ----------

  app.get("/presentations", async (req, reply) => {
    const { rows } = await db.query(
      `SELECT p.id, p.name, p.default_duration_s, p.orientation, count(s.id)::int AS slides, count(s.id) FILTER (WHERE s.enabled)::int AS enabled
         FROM presentations p LEFT JOIN slides s ON s.presentation_id = p.id
        WHERE p.org_id = $1 GROUP BY p.id ORDER BY p.created_at`,
      [req.user!.orgId],
    );
    return send(
      reply,
      req,
      "Presentaties",
      html`<h1>Presentaties</h1>
      ${rows.map(
        (p) => html`<div class="card row"><div class="grow"><a href="/presentations/${p.id}"><strong>${p.name}</strong></a>
          <div class="muted">${p.enabled} van ${p.slides} dia's aan · ${p.default_duration_s} seconden per dia${isPortrait(p.orientation) ? " · staand scherm" : p.orientation === "klein" ? " · klein scherm" : ""}</div></div>
          <a class="btn secondary" href="/presentations/${p.id}">Openen</a></div>`,
      )}
      <h2>Nieuwe presentatie</h2>
      <form class="card row" method="post" action="/presentations"><input class="grow" type="text" name="name" required placeholder="Naam, bijvoorbeeld Diplomadag" style="width:auto">
      <button type="submit">Aanmaken</button></form>
      <details class="card"><summary><strong>Of begin met voorbeelddia's voor je branche</strong></summary>
        <form method="post" action="/presentations/branch">
        <div class="help">Maakt een nieuwe presentatie met voorbeelddia's (die staan uit tot je ze aanzet). Bij horeca komen de voorbeeldproducten op de menukaart, behalve categorieën die je al hebt. Je huisstijl blijft zoals hij is.</div>
        ${branchPicker("")}
        <p><button type="submit">Presentatie maken</button></p></form></details>
      <h2>PowerPoint importeren</h2>
      <form class="card" method="post" action="/presentations/import-pptx" enctype="multipart/form-data">
        <label for="pptx">PowerPoint-bestand (.pptx)</label><input id="pptx" type="file" name="file" accept=".pptx,.ppsx,.potx,.pptm,application/vnd.openxmlformats-officedocument.presentationml.presentation" required>
        <div class="help">Je krijgt een nieuwe presentatie waarin je teksten, foto's en vlakken gewoon kunt aanpassen. Kleuren en plekken blijven zoals in de PowerPoint, lettertypen komen uit je huisstijl. Animaties en grafieken gaan niet mee. Een groot bestand kan een minuut duren.</div>
        <p><button type="submit">PowerPoint importeren</button></p></form>
      <h2>Presentatie importeren</h2>
      <form class="card" method="post" action="/presentations/import" enctype="multipart/form-data">
        <label for="imp">Exportbestand (.json)</label><input id="imp" type="file" name="file" accept="application/json,.json" required>
        ${req.user!.role === "admin" ? html`<label><input type="checkbox" name="applyBrand" value="1"> Ook de huisstijl (kleuren en logo) uit het bestand overnemen</label>` : ""}
        <p><button type="submit">Importeren</button></p></form>`,
    );
  });

  app.post("/presentations", async (req, reply) => {
    const body = z.object({ name: z.string().trim().min(1).max(100) }).safeParse(req.body);
    if (!body.success) return go(reply, "/presentations", "Geef de presentatie een naam.");
    const { rows } = await db.query("INSERT INTO presentations (org_id, name) VALUES ($1, $2) RETURNING id", [req.user!.orgId, body.data.name]);
    return go(reply, `/presentations/${rows[0].id}`);
  });

  app.post("/presentations/branch", async (req, reply) => {
    const branch = getBranch((req.body as Record<string, string>)?.branch);
    if (!branch) return go(reply, "/presentations", "Kies een branche.");
    const org = (await db.query("SELECT name FROM organizations WHERE id = $1", [req.user!.orgId])).rows[0];
    const client = await db.connect();
    try {
      await client.query("BEGIN");
      const id = await applyBranch(client, req.user!.orgId, branch, { orgName: org.name, brand: false });
      await client.query("COMMIT");
      return go(reply, `/presentations/${id}`, `Presentatie met voorbeelddia's voor ${branch.label.toLowerCase()} gemaakt. Pas de tekst aan en zet de dia's aan.`);
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  });

  async function loadPresentation(req: FastifyRequest, id: string) {
    if (!uuid.safeParse(id).success) return null;
    const { rows } = await db.query("SELECT * FROM presentations WHERE id = $1 AND org_id = $2", [id, req.user!.orgId]);
    return rows[0] ?? null;
  }

  app.get<{ Params: { id: string } }>("/presentations/:id", async (req, reply) => {
    const pres = await loadPresentation(req, req.params.id);
    if (!pres)
      return send(reply.code(404), req, "Niet gevonden", html`<h1>Presentatie niet gevonden</h1>
      <p>Deze presentatie bestaat niet meer, of hoort bij een andere organisatie.</p>
      <p><a class="btn" href="/presentations">Naar Presentaties</a></p>`);
    const { rows: slides } = await db.query("SELECT * FROM slides WHERE presentation_id = $1 ORDER BY position", [pres.id]);
    const today = todayIn(config.timezone);
    const busy = slides.some((s) => s.render_status === "pending" || s.render_status === "rendering");
    const urgentActive = pres.urgent_slide_id && (!pres.urgent_until || new Date(pres.urgent_until) > new Date());
    const urgent = urgentActive ? slides.find((s) => s.id === pres.urgent_slide_id) : null;
    // Webpagina-dia's: per speler met deze presentatie of hij de pagina live toont, een momentopname of niets.
    const { rows: presPlayers } = slides.some((s) => webSlide(s.template, s.fields))
      ? await db.query(`SELECT pl.name, pl.capabilities FROM players pl WHERE ${PLAYS_PRESENTATION} AND pl.org_id = $2 ORDER BY pl.name`, [pres.id, pres.org_id])
      : { rows: [] };
    // Schermen met deze presentatie waar de klok uit staat (bij Spelers).
    const { rows: noClock } = await db.query(`SELECT pl.name FROM players pl WHERE ${PLAYS_PRESENTATION} AND pl.org_id = $2 AND NOT pl.clock_enabled ORDER BY pl.name`, [pres.id, pres.org_id]);
    // Deellinks en opmerkingen van kijkers.
    const review = await shareSections(db, req, pres.id);
    const openComments = await openCommentCounts(db, pres.id, pres.org_id);
    // Dia's die ook in andere presentaties staan, en dia's die je hier kunt hergebruiken.
    const shared = await sharedUses(db, pres.org_id, pres.id);
    const existing = await existingSlideForm(db, pres.org_id, pres.id);
    const webNote = (s: Record<string, any>) => {
      const web = webSlide(s.template, s.fields);
      if (!web) return "";
      if (!presPlayers.length) return html`<div class="muted">Live webpagina · nog geen speler met deze presentatie</div>`;
      const by: Record<string, string[]> = { live: [], clip: [], overslaan: [] };
      for (const pl of presPlayers) by[webMode({ web, clip_placeholder: s.clip_placeholder }, pl.capabilities ?? ["video"], pres.orientation)]!.push(pl.name);
      const part = (label: string, names: string[]) => (names.length ? html`<span>${label}: ${names.join(", ")}</span>` : "");
      return html`<div class="webnote">${part("Live op", by.live!)}${part("Momentopname op", by.clip!)}${by.overslaan!.length
        ? html`<span class="warn">Overgeslagen op ${by.overslaan!.join(", ")} (${s.clip_placeholder ? "geen momentopname" : "geen browser"})</span>`
        : ""}${isPortrait(pres.orientation) && presPlayers.some((pl: { capabilities?: string[] }) => pl.capabilities?.includes("web"))
        ? html`<span class="muted">Staand scherm: ook spelers met browser tonen de momentopname</span>`
        : ""}</div>`;
    };
    return send(
      reply,
      req,
      pres.name,
      html`<p><a href="/presentations">← Presentaties</a></p><h1>${pres.name}</h1>
      <p class="row"><a class="btn" href="/presentations/${pres.id}/play" target="_blank">Voorbeeld afspelen</a>
        <a class="btn secondary" href="#instellingen">Naam en instellingen</a>
        <a class="btn secondary" href="#delen">Delen voor review</a>
        <a class="btn secondary" href="/presentations/${pres.id}/export.json">Exporteren</a>
        <form class="inline" method="post" action="/presentations/${pres.id}/duplicate" data-confirm="Presentatie “${pres.name}” dupliceren? Je krijgt een losse kopie met alle dia's." onsubmit="return confirm(this.dataset.confirm)"><button class="secondary" type="submit" title="Maakt een losse kopie met alle dia's, bijvoorbeeld voor een ander soort scherm">Dupliceren</button></form></p>
      ${busy ? html`<p class="muted">Dia's worden gemaakt; deze pagina ververst vanzelf.</p>` : ""}
      ${urgent
        ? html`<form class="card row" method="post" action="/presentations/${pres.id}/urgent/stop" style="border:2px solid #d93025">
            <div class="grow"><strong>Spoedmelding actief:</strong> alle schermen tonen alleen "${urgent.label}"
              <div class="muted">${pres.urgent_until ? html`tot ${new Date(pres.urgent_until).toLocaleString("nl-NL", { timeZone: config.timezone, weekday: "short", hour: "2-digit", minute: "2-digit" })}` : "tot je hem stopt"}${urgent.clip_sha ? "" : " · de dia wordt nog gemaakt; tot dan draaien de gewone dia's"}</div></div>
            <button class="danger" type="submit">Spoedmelding stoppen</button></form>`
        : ""}
      ${slides.map(
        (s, i) => html`<div class="card row slide ${s.enabled ? "" : "off"}">
          <a href="/slides/${s.id}"><img class="thumb" src="/slides/${s.id}/preview.png?v=${s.render_hash ?? "none"}" alt=""></a>
          <div class="grow"><a href="/slides/${s.id}"><strong>${s.label}</strong></a> ${slideState(s, today)}
            ${openComments.get(s.id) ? html` <a class="badge warn" href="#opmerkingen">${openComments.get(s.id) === 1 ? "1 opmerking" : `${openComments.get(s.id)} opmerkingen`}</a>` : ""}
            <div class="muted">${getTemplate(s.template).label} · ${(getTemplate(s.template).pdf && s.clip_duration_ms ? Math.round(s.clip_duration_ms / 1000) : s.duration_s) ?? (getTemplate(s.template).video || (getTemplate(s.template).videoFrame && s.fields.video) ? (s.clip_duration_ms ? Math.round(s.clip_duration_ms / 1000) : "?") : pres.default_duration_s)} s
            ${s.show_from || s.show_until ? html` · tonen ${s.show_from ? html`vanaf ${s.show_from} ` : ""}${s.show_until ? html`t/m ${s.show_until}` : ""}` : ""}
            ${s.show_days?.length ? html` · alleen ${s.show_days.map((d: number) => DAY_NAMES[d - 1]).join(", ")}` : ""}
            ${s.show_time_from || s.show_time_until ? html` · ${s.show_time_from ?? "00:00"}-${s.show_time_until ?? "24:00"}` : ""}
            ${pres.clock_enabled && !s.show_clock ? " · zonder klok" : ""}</div>
            ${shared.has(s.id) ? html`<div class="muted">Staat ook in ${useNames(shared.get(s.id)!)}</div>` : ""}
            ${webNote(s)}
            ${s.render_error ? html`<div class="help">${s.render_error}</div>` : ""}</div>
          <form class="inline" method="post" action="/slides/${s.id}/toggle"><button class="secondary" type="submit">${s.enabled ? "Uitzetten" : "Aanzetten"}</button></form>
          <form class="inline" method="post" action="/slides/${s.id}/move"><input type="hidden" name="dir" value="up"><button class="secondary" type="submit" ${i === 0 ? raw("disabled") : ""} aria-label="Omhoog">↑</button></form>
          <form class="inline" method="post" action="/slides/${s.id}/move"><input type="hidden" name="dir" value="down"><button class="secondary" type="submit" ${i === slides.length - 1 ? raw("disabled") : ""} aria-label="Omlaag">↓</button></form>
          ${deleteSlideForm(s, shared.get(s.id))}
        </div>`,
      )}
      ${review.comments}
      <h2>Klok</h2>
      <form class="card" method="post" action="/presentations/${pres.id}/clock">
        <label><input type="checkbox" name="clock_enabled" value="1" ${pres.clock_enabled ? raw("checked") : ""}> Klok tonen op alle dia's</label>
        <label for="clockpos">Plek</label><select id="clockpos" name="clock_position">${CLOCK_POSITIONS.map(
          ([v, l]) => html`<option value="${v}" ${v === pres.clock_position ? raw("selected") : ""}>${l}</option>`,
        )}</select>
        <div class="help">De klok staat op elk scherm met deze presentatie op dezelfde plek. Op een dia waar je hem niet wilt, zet je hem uit bij die dia (vinkje "Klok tonen op deze dia").</div>
        ${noClock.length ? html`<div class="help">Klok uitgezet op ${noClock.map((p: { name: string }) => p.name).join(", ")} (bij <a href="/players">Spelers</a>).</div>` : ""}
        <p><button type="submit">Opslaan</button></p></form>
      <h2>Spoedmelding</h2>
      <form class="card" method="post" action="/presentations/${pres.id}/urgent">
        <p class="muted">Toon met één klik één dia op alle schermen met deze presentatie, bijvoorbeeld "Bad vandaag gesloten".
          De schermen schakelen binnen een halve minuut om. Maak zo'n dia gewoon aan en laat hem uit staan; hij hoeft niet aan te staan.</p>
        <div class="row"><div class="grow"><label for="us">Dia</label><select id="us" name="slide_id">${slides.map((s) => html`<option value="${s.id}" ${s.id === pres.urgent_slide_id ? raw("selected") : ""}>${s.label}</option>`)}</select></div>
          <div><label for="uf">Hoe lang</label><select id="uf" name="for"><option value="1h">1 uur</option><option value="3h">3 uur</option><option value="today" selected>Rest van vandaag</option><option value="manual">Tot ik hem stop</option></select></div></div>
        <p><button type="submit" ${slides.length ? "" : raw("disabled")}>Spoedmelding tonen</button></p></form>
      ${review.shares}
      <h2>Dia toevoegen</h2>
      <form class="card" method="post" action="/presentations/${pres.id}/slides">
        <label for="template">Soort dia</label><select id="template" name="template">${Object.values(templates).map((t) => html`<option value="${t.id}">${t.label}: ${t.description}</option>`)}</select>
        <label for="label">Naam (alleen voor jezelf)</label><input id="label" type="text" name="label" required placeholder="Bijvoorbeeld Zomerrooster">
        <p><button type="submit">Toevoegen</button></p></form>
      ${existing}
      <h2 id="instellingen">Instellingen</h2>
      <form class="card" method="post" action="/presentations/${pres.id}">
        <label for="name">Naam</label><input id="name" type="text" name="name" value="${pres.name}" required>
        <label for="dur">Standaardduur per dia (seconden)</label><input id="dur" type="number" name="default_duration_s" min="3" max="600" value="${pres.default_duration_s}">
        <label for="orient">Scherm</label><select id="orient" name="orientation">${ORIENTATION_LABELS.map(
          ([v, l]) => html`<option value="${v}" ${v === pres.orientation ? raw("selected") : ""}>${l}</option>`,
        )}</select>
        <div class="help">Hangt de tv staand (portrait)? Kies dan aan welke kant hij gedraaid is. De dia's worden dan staand opgemaakt en gedraaid naar de tv gestuurd; de speler hoeft niets in te stellen. Bij <strong>klein scherm</strong> maakt de server grotere letters en kleine, lichte clips (800×450). Gebruik daarvoor een eigen presentatie met korte teksten; dia's uit een andere presentatie kun je er zo bij zetten.</div>
        <label for="transition">Overgang tussen dia's</label><select id="transition" name="transition">${TRANSITIONS.map(
          ([v, l]) => html`<option value="${v}" ${v === pres.transition ? raw("selected") : ""}>${l}</option>`,
        )}</select>
        <div class="help">Via zwart: elke dia komt in een halve seconde op uit zwart en zakt aan het eind weer weg. Direct: de volgende dia staat er meteen. Na wijzigen worden alle dia's opnieuw gemaakt.</div>
        <p><button type="submit">Opslaan</button></p></form>
      <form method="post" action="/presentations/${pres.id}/delete" data-confirm="Presentatie “${pres.name}” en alle dia's verwijderen? Dit kun je niet ongedaan maken." onsubmit="return confirm(this.dataset.confirm)"><button class="danger" type="submit">Presentatie verwijderen</button></form>`,
      busy ? 5 : undefined,
    );
  });

  app.post<{ Params: { id: string } }>("/presentations/:id", async (req, reply) => {
    const pres = await loadPresentation(req, req.params.id);
    if (!pres) return reply.code(404).send("Niet gevonden");
    const body = z
      .object({
        name: z.string().trim().min(1).max(100),
        default_duration_s: z.coerce.number().int().min(3).max(600),
        orientation: z.enum(ORIENTATIONS).default(pres.orientation),
        transition: z.enum(TRANSITIONS.map(([v]) => v) as [string, ...string[]]).default(pres.transition),
      })
      .safeParse(req.body);
    if (!body.success) return go(reply, `/presentations/${pres.id}`, "Controleer de naam en de duur (3 tot 600 seconden).");
    await db.query("UPDATE presentations SET name = $2, default_duration_s = $3, orientation = $4, transition = $5 WHERE id = $1", [
      pres.id,
      body.data.name,
      body.data.default_duration_s,
      body.data.orientation,
      body.data.transition,
    ]);
    if (body.data.orientation !== pres.orientation || body.data.transition !== pres.transition) {
      await db.query("UPDATE slides SET render_status = 'pending', updated_at = now() WHERE presentation_id = $1", [pres.id]);
      return go(
        reply,
        `/presentations/${pres.id}`,
        body.data.orientation !== pres.orientation
          ? "Opgeslagen. Alle dia's worden opnieuw gemaakt voor het andere scherm."
          : "Opgeslagen. Alle dia's worden opnieuw gemaakt met de nieuwe overgang.",
      );
    }
    if (body.data.default_duration_s !== pres.default_duration_s) {
      await db.query("UPDATE slides SET render_status = 'pending', updated_at = now() WHERE presentation_id = $1 AND duration_s IS NULL", [pres.id]);
    }
    return go(reply, `/presentations/${pres.id}`, "Opgeslagen.");
  });

  // Losse kopie met alle dia's en instellingen, voor bijvoorbeeld een ander soort scherm. Spelers, dagplanning, deellinks en
  // een lopende spoedmelding horen bij het origineel; de dia die de spoed-API zelf aanmaakt ook.
  app.post<{ Params: { id: string } }>("/presentations/:id/duplicate", async (req, reply) => {
    const pres = await loadPresentation(req, req.params.id);
    if (!pres) return reply.code(404).send("Niet gevonden");
    const { rows } = await db.query(
      `WITH copy AS (
         INSERT INTO presentations (org_id, name, default_duration_s, orientation, clock_enabled, clock_position, transition)
         SELECT org_id, left(name, 92) || ' (kopie)', default_duration_s, orientation, clock_enabled, clock_position, transition
           FROM presentations WHERE id = $1 RETURNING id, name
       ), copied AS (
         INSERT INTO slides (org_id, presentation_id, position, label, template, fields, enabled, show_from, show_until, duration_s,
                             show_days, show_time_from, show_time_until, show_clock)
         SELECT s.org_id, copy.id, s.position, s.label, s.template, s.fields, s.enabled, s.show_from, s.show_until, s.duration_s,
                s.show_days, s.show_time_from, s.show_time_until, s.show_clock
           FROM slides s, copy WHERE s.presentation_id = $1 AND s.label <> $2
       )
       SELECT name FROM copy`,
      [pres.id, API_SLIDE_LABEL],
    );
    return go(reply, "/presentations", `Kopie gemaakt: “${rows[0].name}”. Open hem en geef hem bij Naam en instellingen een eigen naam; kies daar ook het soort scherm. Wijzigingen in de kopie veranderen het origineel niet.`);
  });

  app.post<{ Params: { id: string } }>("/presentations/:id/clock", async (req, reply) => {
    const pres = await loadPresentation(req, req.params.id);
    if (!pres) return reply.code(404).send("Niet gevonden");
    const b = req.body as Record<string, string>;
    const position = CLOCK_POSITIONS.some(([v]) => v === b.clock_position) ? b.clock_position : pres.clock_position;
    await db.query("UPDATE presentations SET clock_enabled = $2, clock_position = $3 WHERE id = $1", [pres.id, b.clock_enabled === "1", position]);
    // Een scherm in vakken houdt ruimte vrij voor de klok.
    await db.query("UPDATE slides SET render_status = 'pending', updated_at = now() WHERE presentation_id = $1 AND template = ANY($2)", [
      pres.id,
      Object.values(templates).filter((t) => t.clockSpot).map((t) => t.id),
    ]);
    return go(reply, `/presentations/${pres.id}`, b.clock_enabled === "1" ? "Opgeslagen. De schermen tonen de klok binnen een minuut." : "Opgeslagen. De klok staat uit.");
  });

  app.post<{ Params: { id: string } }>("/presentations/:id/delete", async (req, reply) => {
    const pres = await loadPresentation(req, req.params.id);
    if (!pres) return go(reply, "/presentations", "Deze presentatie bestaat niet meer.");
    await db.query("DELETE FROM presentations WHERE id = $1", [pres.id]);
    return go(reply, "/presentations", `Presentatie “${pres.name}” verwijderd.`);
  });

  app.post<{ Params: { id: string } }>("/presentations/:id/slides", async (req, reply) => {
    const pres = await loadPresentation(req, req.params.id);
    if (!pres) return reply.code(404).send("Niet gevonden");
    const body = z.object({ template: z.enum(Object.keys(templates) as [string, ...string[]]), label: z.string().trim().min(1).max(100) }).safeParse(req.body);
    if (!body.success) return go(reply, `/presentations/${pres.id}`, "Kies een soort dia en geef hem een naam.");
    const def = getTemplate(body.data.template);
    const { rows } = await db.query(
      `INSERT INTO slides (org_id, presentation_id, position, label, template, fields, enabled)
       VALUES ($1, $2, (SELECT coalesce(max(position) + 1, 0) FROM slides WHERE presentation_id = $2), $3, $4, $5, false) RETURNING id`,
      [req.user!.orgId, pres.id, body.data.label, body.data.template, def.initialFor?.(isPortrait(pres.orientation)) ?? def.initial ?? {}],
    );
    return go(reply, `/slides/${rows[0].id}`, "Vul de dia in en zet hem aan.");
  });

  /**
   * Leest dia- of opmaakvelden uit een formulier. Ongeldige keuzes, kleuren en media van een
   * andere organisatie worden overgeslagen. Bij een dia blijft een lege opmaakkeuze leeg
   * (= zoals bij Huisstijl), en worden standaardkeuzes van gewone velden niet opgeslagen.
   */
  async function parseFields(defs: readonly FieldDef[], form: Record<string, string>, orgId: string, slide: boolean) {
    const fields: Record<string, string> = {};
    for (const f of defs) {
      const value = String(form[`f_${f.name}`] ?? "").slice(0, f.kind === "layout" ? MAX_LAYOUT : 4000);
      if ((f.kind === "image" || f.kind === "video" || f.kind === "pdf") && value) {
        if (!uuid.safeParse(value).success) continue;
        const own = await db.query("SELECT 1 FROM media WHERE id = $1 AND org_id = $2 AND mime LIKE $3", [value, orgId, mimeLike(f.kind)]);
        if (!own.rowCount) continue;
      }
      if (f.kind === "select" && !f.options!.some(([o]) => o === value)) continue;
      if (f.kind === "date" && value && !isDay(value)) continue;
      if (f.kind === "color" && !/^#[0-9a-fA-F]{6}$/.test(value)) continue;
      if (f.kind === "categories") {
        // Vinkjes komen als lijst binnen; alleen categorieën van deze organisatie bewaren, in de volgorde van de menukaart.
        const ids = ([] as unknown[]).concat(form[`f_${f.name}`] ?? []).map(String).filter((v) => uuid.safeParse(v).success);
        const { rows } = ids.length
          ? await db.query("SELECT id FROM menu_categories WHERE org_id = $1 AND id = ANY($2::uuid[]) ORDER BY position, created_at", [orgId, ids])
          : { rows: [] };
        if (rows.length) fields[f.name] = rows.map((r) => r.id).join(",");
        continue;
      }
      // Standaardkeuzes van gewone velden niet opslaan, zodat een latere andere standaard ook voor deze dia geldt.
      if (slide && f.kind === "select" && !isStyleField(f) && value === f.options![0]![0]) continue;
      if (value) fields[f.name] = f.kind === "text" ? value.trim() : value.replace(/\r\n/g, "\n");
    }
    return fields;
  }

  /** Velden van een dia uit het formulier van de editor. */
  async function slideFields(def: TemplateDef, form: Record<string, string>, orgId: string) {
    const fields = await parseFields(def.fields, form, orgId, true);
    return def.clean ? def.clean(fields) : fields;
  }

  /** Huisstijl, opgeloste velden en afbeeldingen waarmee een dia wordt gemaakt. */
  async function slideInput(orgId: string, template: string, own: Record<string, string>, opts: { style?: Record<string, string>; orientation?: string; org?: Record<string, unknown> } = {}) {
    const org = { ...(await db.query("SELECT * FROM organizations WHERE id = $1", [orgId])).rows[0], ...opts.org };
    const def = getTemplate(template);
    const fields = resolveFields(def, opts.style ?? org.slide_style, own);
    const { brand, fonts } = await loadBrand(db, org, opts.orientation);
    const images: Record<string, string | null> = {};
    for (const f of def.fields.filter((f) => f.kind === "image")) {
      const m = await loadMedia(db, orgId, fields[f.name]);
      images[f.name] = m ? await dataUri(m) : null;
    }
    return { def, fields, brand, fonts, images };
  }

  /**
   * Maakt een voorbeeld van een dia zonder iets op te slaan. `own` zijn de velden van de dia;
   * `style` de standaardopmaak (standaard die van de organisatie). Bij een video een beeld uit
   * die video, zoals de worker dat ook doet.
   */
  async function previewPng(
    orgId: string,
    template: string,
    own: Record<string, string>,
    opts: { style?: Record<string, string>; orientation?: string; org?: Record<string, unknown>; clock?: string | null } = {},
  ): Promise<Buffer> {
    const { def, fields, brand, fonts, images } = await slideInput(orgId, template, own, opts);
    const videoField = def.fields.find((f) => f.kind === "video");
    const video = videoField ? await loadMedia(db, orgId, fields[videoField.name], "video") : null;
    if (video) {
      const input = mediaPath(video.stored_name);
      const ms = video.duration_ms ?? 0;
      if (def.video) {
        const fitField = def.fields.find((f) => f.name === "fit");
        return videoFrame(input, ms, { fit: (fitField ? pick(fields, fitField) : "vullen") as VideoFit, color: brand.primary, portrait: brand.portrait, small: brand.small });
      }
      images[videoField!.name] = `data:image/png;base64,${(await videoFrame(input, ms)).toString("base64")}`;
    }
    const pdf = def.pdf ? await loadMedia(db, orgId, fields.pdf, "pdf") : null;
    if (pdf) {
      // De eerste gekozen pagina; bij een onjuiste keuze pagina 1. De fout komt na het opslaan bij de dia te staan.
      const file = mediaPath(pdf.stored_name);
      const count = await pdfPageCount(file);
      let page = 1;
      try {
        page = parsePages(fields.pages, count)[0]!;
      } catch {
        // Nog aan het typen.
      }
      images.pdf = `data:image/png;base64,${(await pdfPagePng(file, page)).toString("base64")}`;
    }
    // Nieuws- of weerdia: de echte gegevens tonen, of op de dia waarom het ophalen niet lukt.
    let live: LiveData | undefined;
    const feed = def.feed ?? def.feedFor?.(fields)?.feed;
    if (feed || def.daily) {
      live = await loadLive(def, fields, undefined, { db, orgId }).catch((err) => {
        const error = String((err as Error).message ?? err);
        return feed === "menu"
          ? { menu: { categories: [] } }
          : feed === "instagram"
          ? { instagram: { username: "", posts: [], error } }
          : feed === "weather"
          ? { weather: { place: "", now: { temp: 0, kind: "", night: false, label: "", wind: 0, rain: 0 }, hours: [], days: [], error } }
          : feed === "agenda"
            ? { agenda: { days: [], more: 0, error } }
            : { news: { source: "", items: [], image: null, imageSha: null, error } };
      });
    }
    if (def.clockSpot) live = { ...live, clock: opts.clock ?? null };
    return renderSlidePng(template, fields, images, await fitSmall(template, fields, images, brand, live, fonts.files), live, fonts.files);
  }

  const STYLE_SAMPLE = { title: "Voorbeeld", body: "Zo zien je dia's eruit met deze opmaak.\nPer dia kun je nog afwijken." };

  /** Lettertypekeuzes uit het formulier bij Huisstijl; ongeldige waarden worden overgeslagen. */
  function fontChoice(form: Record<string, string>): Record<string, string | null> {
    const out: Record<string, string | null> = {};
    for (const k of ["font_heading", "font_body"]) if (FONT_CHOICES.some(([v]) => v === form[k])) out[k] = form[k]!;
    for (const k of ["font_regular_media_id", "font_bold_media_id"]) {
      if (form[k] === "") out[k] = null;
      else if (uuid.safeParse(form[k]).success) out[k] = form[k]!;
    }
    return out;
  }

  app.post<{ Params: { id: string } }>("/slides/:id/live-preview.png", async (req, reply) => {
    const s = await loadSlide(req, req.params.id);
    if (!s) return reply.code(404).send("Niet gevonden");
    const own = await slideFields(getTemplate(s.template), req.body as Record<string, string>, req.user!.orgId);
    return reply.type("image/png").header("cache-control", "no-store").send(await previewPng(req.user!.orgId, s.template, own, { orientation: s.orientation, clock: s.clock_enabled && s.show_clock ? s.clock_position : null }));
  });

  // Vrije dia: de lege dia (achtergrond, streep en balk) en de kleuren, om er tijdens het slepen de onderdelen op te tekenen.
  app.post<{ Params: { id: string } }>("/slides/:id/stage.json", async (req, reply) => {
    const s = await loadSlide(req, req.params.id);
    if (!s || s.template !== "vrij") return reply.code(404).send({ error: "Niet gevonden" });
    const own = await slideFields(getTemplate(s.template), req.body as Record<string, string>, req.user!.orgId);
    delete own.layout;
    const { fields, brand, fonts, images } = await slideInput(req.user!.orgId, s.template, own, { orientation: s.orientation });
    const png = await renderSlidePng(s.template, fields, images, brand, undefined, fonts.files);
    return reply.header("cache-control", "no-store").send({ background: `data:image/png;base64,${png.toString("base64")}`, ...freeStage(fields, images, brand) });
  });

  // Meegeleverde lettertypen, zodat de tekst in de editor er tijdens het slepen uitziet als op de dia.
  app.get<{ Params: { key: string; weight: string } }>("/slide-fonts/:key/:weight.woff", async (req, reply) => {
    const file = Object.hasOwn(BUILTIN_FONTS, req.params.key) && (await builtinFont(req.params.key)).find((f) => String(f.weight) === req.params.weight);
    if (!file) return reply.code(404).send("Niet gevonden");
    return reply.type("font/woff").header("cache-control", "private, max-age=86400").send(file.data);
  });

  app.post("/settings/live-preview.png", async (req, reply) => {
    const style = await parseFields(STYLE_FIELDS, req.body as Record<string, string>, req.user!.orgId, false);
    return reply.type("image/png").header("cache-control", "no-store").send(await previewPng(req.user!.orgId, "info", STYLE_SAMPLE, { style, org: fontChoice(req.body as Record<string, string>) }));
  });

  // ---------- Dia's ----------

  async function loadSlide(req: FastifyRequest, id: string) {
    if (!uuid.safeParse(id).success) return null;
    const { rows } = await db.query(
      "SELECT s.*, p.default_duration_s, p.name AS presentation_name, p.orientation, p.clock_enabled, p.clock_position FROM slides s JOIN presentations p ON p.id = s.presentation_id WHERE s.id = $1 AND s.org_id = $2",
      [id, req.user!.orgId],
    );
    return rows[0] ?? null;
  }

  app.get<{ Params: { id: string } }>("/slides/:id", async (req, reply) => {
    const s = await loadSlide(req, req.params.id);
    if (!s) return reply.code(404).send("Niet gevonden");
    const def = getTemplate(s.template);
    const { rows: media } = await db.query("SELECT id, filename, mime FROM media WHERE org_id = $1 ORDER BY created_at DESC", [req.user!.orgId]);
    const org = (await db.query("SELECT * FROM organizations WHERE id = $1", [req.user!.orgId])).rows[0];
    const orgStyle = org.slide_style as Record<string, string>;
    const free = def.id === "vrij";
    // Opmaakkeuzes: leeg = zoals bij Huisstijl ingesteld.
    const cats = def.feed === "menu" ? await menuCategories(db, req.user!.orgId) : [];
    const field = (f: FieldDef) =>
      fieldInput(f, s.fields[f.name] ?? "", media, isStyleField(f) && f.kind === "select" ? (f.options!.find(([v]) => v === pick(orgStyle, f))?.[1] ?? "") : null, cats);
    const group = (g: FieldGroup) => def.fields.filter((f) => (f.group ?? "inhoud") === g);
    const section = (g: FieldGroup, title: string) =>
      group(g).length
        ? html`<details class="opts" ${group(g).some((f) => f.kind === "select" && s.fields[f.name]) ? raw("open") : ""}><summary>${title}</summary>
            ${isStyleField(group(g)[0]!) ? html`<div class="help">Standaard volgt een dia de opmaak die bij <a href="/settings">Huisstijl</a> staat. Kies hier alleen iets als deze dia moet afwijken.</div>` : ""}
            ${group(g).map(field)}</details>`
        : "";
    const uses = (await sharedUses(db, s.org_id, s.presentation_id)).get(s.id) ?? [];
    const shared = await sharedCard(db, s.org_id, s, uses);
    const portrait = isPortrait(s.orientation);
    const layout = free ? parseLayout(s.fields.layout) : null;
    const editor = free
      ? freeEditor({
          slideId: s.id,
          portrait,
          // De editor werkt met media-id's; bij het opslaan verdeelt hij die weer over de afbeeldingsvelden.
          items: itemsFor(s.fields.layout, portrait).map(({ src, ...i }) => ({ ...i, media: (i.type === "video" ? s.fields.video : src && s.fields[src]) || null })),
          otherOrientation: !!layout && layout.portrait !== portrait,
          media,
          org,
        })
      : null;
    return send(
      reply,
      req,
      s.label,
      html`<p><a href="/presentations/${s.presentation_id}">← ${s.presentation_name}</a></p><h1>${s.label}</h1>
      ${uses.length ? html`<p>Staat ook in <strong>${useNames(uses)}</strong>. Wat je opslaat, verandert daar mee. <a href="#presentaties">Meer hierover</a></p>` : ""}
      <div class="row" style="align-items:flex-start">
        <form class="card grow" method="post" action="/slides/${s.id}" data-live-url="/slides/${s.id}/live-preview.png" data-live-note="Voorbeeld van je wijzigingen. Klik op Opslaan om ze op de tv te zetten." ${s.render_status === "done" ? "" : raw("data-live-now")}>
          <label><input type="checkbox" name="enabled" value="1" ${s.enabled ? raw("checked") : ""}> ${uses.length ? `Deze dia staat aan in ${s.presentation_name}` : "Deze dia staat aan"}</label>
          <label for="label">Naam (alleen voor jezelf)</label><input id="label" type="text" name="label" value="${s.label}" required>
          ${free ? editor : group("inhoud").map(field)}
          ${section("achtergrond", "Achtergrond")}
          ${section("opmaak", "Kaders en opmaak")}
          <div class="row"><div class="grow"><label for="from">Tonen vanaf</label><input id="from" type="date" name="show_from" value="${s.show_from ?? ""}"></div>
            <div class="grow"><label for="until">Tonen tot en met</label><input id="until" type="date" name="show_until" value="${s.show_until ?? ""}"></div></div>
          <div class="help">Leeg laten = altijd tonen. Na de einddatum verdwijnt de dia vanzelf van het scherm.</div>
          <label>Alleen op deze dagen</label><div>${DAY_NAMES.map(
            (d, i) => html`<label style="display:inline;font-weight:400;margin-right:10px"><input type="checkbox" name="show_days" value="${i + 1}" ${s.show_days?.includes(i + 1) ? raw("checked") : ""}> ${d}</label>`,
          )}</div>
          <div class="row"><div><label for="tf">Tonen vanaf (tijd)</label><input id="tf" type="time" name="show_time_from" value="${s.show_time_from ?? ""}"></div>
            <div><label for="tu">Tonen tot (tijd)</label><input id="tu" type="time" name="show_time_until" value="${s.show_time_until ?? ""}"></div></div>
          <div class="help">Geen dagen aangevinkt = elke dag. Tijden leeg = de hele dag. Bijvoorbeeld: Aquavitaal alleen op ma en vr van 08:00 tot 11:00.</div>
          <label><input type="checkbox" name="show_clock" value="1" ${s.show_clock ? raw("checked") : ""}> Klok tonen op deze dia</label>
          <div class="help">${s.clock_enabled
            ? "Haal het vinkje weg als de klok op deze dia in de weg staat."
            : html`De klok staat nu uit voor de hele presentatie. Zet hem aan bij <a href="/presentations/${s.presentation_id}">${s.presentation_name}</a>, onder Klok.`}</div>
          <label for="dur">${def.pdf ? "Duur per pagina in seconden" : def.feed === "instagram" && oneByOne(s.fields) ? "Duur per bericht in seconden" : "Duur in seconden"}</label><input id="dur" type="number" name="duration_s" min="3" max="600" value="${s.duration_s ?? ""}" placeholder="${def.video ? "lengte van de video" : def.videoFrame && s.fields.video ? "lengte van de video" : `${s.default_duration_s} (standaard)`}">
          <p><button type="submit">Opslaan</button></p>
          <script>${raw(SHOW_IF_SCRIPT)}${free ? "" : raw(LIVE_SCRIPT)}</script>${free ? raw(`<script src="${VRIJ_EDITOR_URL}" defer></script>`) : ""}
        </form>
        ${free ? "" : html`<div class="card live-preview"><strong>Voorbeeld</strong><img id="live-img" src="/slides/${s.id}/preview.png?v=${s.render_hash ?? "none"}" alt="" style="width:100%;margin-top:8px;border-radius:6px;background:#dde3ea">
          <div class="muted" id="live-note">${s.render_status === "done" ? (s.render_error ? html`Let op: ${s.render_error}` : getTemplate(s.template).feed ? `Zo staat de dia nu op de tv. ${{ weather: "Het weer", agenda: "De agenda", web: "De momentopname", news: "Het nieuws", menu: "De menukaart", instagram: "Instagram" }[getTemplate(s.template).feed!]} ${getTemplate(s.template).feed === "menu" ? "wordt bijgewerkt zodra je hem wijzigt" : "ververst vanzelf"}.` : "Zo staat de dia nu op de tv. Wijzigingen zie je hier direct.") : s.render_status === "error" ? html`Fout: ${s.render_error}` : "De versie voor de tv wordt gemaakt…"}</div></div>`}
      </div>
      <p class="row"><form class="inline" method="post" action="/slides/${s.id}/duplicate"><button class="secondary" type="submit">Dupliceren</button></form>
        ${CONVERTIBLE.includes(s.template) ? html`<form class="inline" method="post" action="/slides/${s.id}/free"><button class="secondary" type="submit" title="Maakt een kopie van de opgeslagen dia, waarin je alle onderdelen kunt verslepen">Zelf indelen</button></form>` : ""}
        ${deleteSlideForm(s, uses, uses.length ? "Uit deze presentatie verwijderen" : "Dia verwijderen")}</p>
      ${shared}`,
    );
  });

  app.post<{ Params: { id: string } }>("/slides/:id", async (req, reply) => {
    const s = await loadSlide(req, req.params.id);
    if (!s) return reply.code(404).send("Niet gevonden");
    const def = getTemplate(s.template);
    const form = req.body as Record<string, string>;
    const optTime = z.preprocess((v) => (v === "" || v === undefined ? null : v), time.nullable());
    const parsed = z
      .object({
        label: z.string().trim().min(1).max(100),
        show_from: optDate,
        show_until: optDate,
        show_time_from: optTime,
        show_time_until: optTime,
        duration_s: optInt(3, 600),
      })
      .safeParse(form);
    if (!parsed.success) return go(reply, `/slides/${s.id}`, "Controleer de datums, tijden en de duur (3 tot 600 seconden).");
    const days = [...new Set(([] as unknown[]).concat((req.body as Record<string, unknown>).show_days ?? []).map(Number))]
      .filter((d) => d >= 1 && d <= 7)
      .sort();
    if (parsed.data.show_from && parsed.data.show_until && parsed.data.show_from > parsed.data.show_until)
      return go(reply, `/slides/${s.id}`, "De einddatum ligt vóór de begindatum.");
    const fields = await slideFields(def, form, req.user!.orgId);
    // Staat de dia in meer presentaties, dan veranderen die mee; aan of uit geldt alleen hier.
    await db.query(
      `UPDATE slides SET label = $2, fields = $3, enabled = CASE WHEN id = $1 THEN $4 ELSE enabled END, show_from = $5, show_until = $6, duration_s = $7,
              show_days = $8, show_time_from = $9, show_time_until = $10, show_clock = $11, render_status = 'pending', updated_at = now()
        WHERE org_id = $12 AND (id = $1 OR shared_id = (SELECT shared_id FROM slides WHERE id = $1))`,
      [
        s.id,
        parsed.data.label,
        fields,
        form.enabled === "1",
        parsed.data.show_from,
        parsed.data.show_until,
        parsed.data.duration_s,
        days.length && days.length < 7 ? days : null,
        parsed.data.show_time_from,
        parsed.data.show_time_until,
        form.show_clock === "1",
        req.user!.orgId,
      ],
    );
    const uses = (await sharedUses(db, s.org_id, s.presentation_id)).get(s.id);
    return go(reply, `/slides/${s.id}`, uses ? `Opgeslagen, ook voor ${useNames(uses)}. Het voorbeeld wordt bijgewerkt.` : "Opgeslagen. Het voorbeeld wordt bijgewerkt.");
  });

  app.post<{ Params: { id: string } }>("/slides/:id/toggle", async (req, reply) => {
    const s = await loadSlide(req, req.params.id);
    if (!s) return reply.code(404).send("Niet gevonden");
    await db.query("UPDATE slides SET enabled = NOT enabled WHERE id = $1", [s.id]);
    return go(reply, `/presentations/${s.presentation_id}`);
  });

  app.post<{ Params: { id: string } }>("/slides/:id/move", async (req, reply) => {
    const s = await loadSlide(req, req.params.id);
    if (!s) return reply.code(404).send("Niet gevonden");
    const up = (req.body as Record<string, string>)?.dir === "up";
    const { rows } = await db.query(
      `SELECT id, position FROM slides WHERE presentation_id = $1 AND position ${up ? "<" : ">"} $2 ORDER BY position ${up ? "DESC" : "ASC"} LIMIT 1`,
      [s.presentation_id, s.position],
    );
    if (rows[0]) {
      await db.query("UPDATE slides SET position = CASE WHEN id = $1 THEN $4::int ELSE $3::int END WHERE id IN ($1, $2)", [s.id, rows[0].id, s.position, rows[0].position]);
    }
    return go(reply, `/presentations/${s.presentation_id}`);
  });

  app.post<{ Params: { id: string } }>("/slides/:id/duplicate", async (req, reply) => {
    const s = await loadSlide(req, req.params.id);
    if (!s) return reply.code(404).send("Niet gevonden");
    // Kopie direct na het origineel, uitgezet, zodat je hem eerst kunt aanpassen.
    await db.query("UPDATE slides SET position = position + 1 WHERE presentation_id = $1 AND position > $2", [s.presentation_id, s.position]);
    const { rows } = await db.query(
      `INSERT INTO slides (org_id, presentation_id, position, label, template, fields, enabled, show_from, show_until, duration_s,
                           show_days, show_time_from, show_time_until, show_clock)
       SELECT org_id, presentation_id, position + 1, left(label || ' (kopie)', 100), template, fields, false, show_from, show_until, duration_s,
              show_days, show_time_from, show_time_until, show_clock
         FROM slides WHERE id = $1 RETURNING id`,
      [s.id],
    );
    return go(reply, `/slides/${rows[0].id}`, "Kopie gemaakt. Pas hem aan en zet hem aan.");
  });

  // Kopie van een dia als vrije dia, met alles op dezelfde plek. Het origineel blijft zoals het is.
  app.post<{ Params: { id: string } }>("/slides/:id/free", async (req, reply) => {
    const s = await loadSlide(req, req.params.id);
    if (!s) return reply.code(404).send("Niet gevonden");
    if (!CONVERTIBLE.includes(s.template)) return go(reply, `/slides/${s.id}`, "Deze soort dia kun je niet zelf indelen.");
    const { fields, brand, fonts, images } = await slideInput(req.user!.orgId, s.template, s.fields, { orientation: s.orientation });
    const free = await toFree(s.template, s.fields, fields, images, await fitSmall(s.template, fields, images, brand, undefined, fonts.files), fonts.files);
    await db.query("UPDATE slides SET position = position + 1 WHERE presentation_id = $1 AND position > $2", [s.presentation_id, s.position]);
    const { rows } = await db.query(
      `INSERT INTO slides (org_id, presentation_id, position, label, template, fields, enabled, show_from, show_until, duration_s,
                           show_days, show_time_from, show_time_until, show_clock)
       SELECT org_id, presentation_id, position + 1, left(label, 80) || ' (zelf ingedeeld)', 'vrij', $2, false, show_from, show_until, duration_s,
              show_days, show_time_from, show_time_until, show_clock
         FROM slides WHERE id = $1 RETURNING id`,
      [s.id, free],
    );
    return go(reply, `/slides/${rows[0].id}`, "Kopie gemaakt die je zelf kunt indelen. Je oude dia is niet veranderd. Zet de kopie aan als hij klaar is, en de oude uit.");
  });

  // ---------- Spoedmelding ----------

  app.post<{ Params: { id: string } }>("/presentations/:id/urgent", async (req, reply) => {
    const pres = await loadPresentation(req, req.params.id);
    if (!pres) return reply.code(404).send("Niet gevonden");
    const body = z.object({ slide_id: uuid, for: z.enum(["1h", "3h", "today", "manual"]) }).safeParse(req.body);
    if (!body.success) return go(reply, `/presentations/${pres.id}`, "Kies een dia en hoe lang.");
    const own = await db.query("SELECT label FROM slides WHERE id = $1 AND presentation_id = $2", [body.data.slide_id, pres.id]);
    if (!own.rowCount) return go(reply, `/presentations/${pres.id}`, "Kies een dia uit deze presentatie.");
    const until = {
      "1h": "now() + interval '1 hour'",
      "3h": "now() + interval '3 hours'",
      today: "(date_trunc('day', now() AT TIME ZONE $3) + interval '1 day') AT TIME ZONE $3",
      manual: "NULL",
    }[body.data.for];
    const params: unknown[] = [pres.id, body.data.slide_id];
    if (body.data.for === "today") params.push(config.timezone);
    await db.query(`UPDATE presentations SET urgent_slide_id = $2, urgent_until = ${until} WHERE id = $1`, params);
    return go(reply, `/presentations/${pres.id}`, `Spoedmelding staat aan: alle schermen met deze presentatie tonen nu alleen "${own.rows[0].label}".`);
  });

  app.post<{ Params: { id: string } }>("/presentations/:id/urgent/stop", async (req, reply) => {
    const pres = await loadPresentation(req, req.params.id);
    if (!pres) return reply.code(404).send("Niet gevonden");
    await db.query("UPDATE presentations SET urgent_slide_id = NULL, urgent_until = NULL WHERE id = $1", [pres.id]);
    return go(reply, `/presentations/${pres.id}`, "Spoedmelding gestopt. De gewone dia's draaien weer.");
  });

  app.post<{ Params: { id: string } }>("/slides/:id/delete", async (req, reply) => {
    const s = await loadSlide(req, req.params.id);
    if (!s) return reply.code(404).send("Niet gevonden");
    const client = await db.connect();
    try {
      await client.query("BEGIN");
      // Open opmerkingen van kijkers over deze dia gelden als afgehandeld; ze blijven bewaard met "Dia verwijderd".
      await client.query("UPDATE share_comments SET resolved_at = now() WHERE slide_id = $1 AND resolved_at IS NULL", [s.id]);
      await client.query("DELETE FROM slides WHERE id = $1", [s.id]);
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
    await fs.promises.rm(previewPath(s.id), { force: true }).catch(() => {});
    // Het filmpje is gedeeld tussen dia's met precies dezelfde inhoud; alleen weggooien als geen dia het meer gebruikt.
    await removeUnusedClips(db, [s.clip_sha, ...Object.values(s.day_clips as Record<string, string>)].filter(Boolean)).catch(() => {});
    return go(reply, `/presentations/${s.presentation_id}`, `Dia "${s.label}" verwijderd.`);
  });

  app.get<{ Params: { id: string } }>("/slides/:id/preview.png", async (req, reply) => {
    const s = await loadSlide(req, req.params.id);
    const file = s ? previewPath(s.id) : null;
    if (!file || !fs.existsSync(file)) {
      // Lege grijze 16:9-afbeelding zolang er nog geen voorbeeld is.
      return reply
        .type("image/svg+xml")
        .send('<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080"><rect width="100%" height="100%" fill="#dde3ea"/></svg>');
    }
    return reply.type("image/png").header("cache-control", "private, max-age=86400").send(fs.createReadStream(file));
  });

  // ---------- Media ----------

  app.get("/media", async (req, reply) => {
    const { rows } = await db.query("SELECT id, filename, mime, duration_ms FROM media WHERE org_id = $1 ORDER BY created_at DESC", [req.user!.orgId]);
    return send(
      reply,
      req,
      "Media",
      html`<h1>Media</h1>
      <form class="card" method="post" action="/media" enctype="multipart/form-data">
        <label for="file">Foto, logo, video, pdf of lettertype uploaden</label><input id="file" type="file" name="file" accept="image/png,image/jpeg,video/*,application/pdf,.ttf,.otf,.woff" required>
        <div class="help">Foto's: PNG of JPEG, maximaal 20 MB. Video's: MP4, MOV of WebM, maximaal 200 MB en 10 minuten; geluid wordt niet afgespeeld.
          Pdf's: maximaal 20 MB, zonder wachtwoord. Lettertypen: TTF, OTF of WOFF; kies ze daarna bij Huisstijl.</div>
        <p><button type="submit">Uploaden</button></p></form>
      <div class="grid">${rows.map(
        (m) => html`<div class="card">${m.mime.startsWith("video/")
            ? html`<video src="/media/${m.id}#t=1" preload="metadata" muted controls></video>`
            : m.mime.startsWith("font/")
              ? html`<div class="font-tile">Aa<span>Lettertype</span></div>`
            : m.mime === "application/pdf"
              ? html`<a class="font-tile" href="/media/${m.id}" target="_blank" style="text-decoration:none">Pdf<span>Openen</span></a>`
              : html`<img src="/media/${m.id}" alt="">`}<div class="muted" style="word-break:break-all">${m.filename}${m.duration_ms ? ` · ${Math.round(m.duration_ms / 1000)} s` : ""}</div>
          <form method="post" action="/media/${m.id}/delete"><button class="danger" type="submit">Verwijderen</button></form></div>`,
      )}</div>`,
    );
  });

  app.post("/media", async (req, reply) => {
    const file = await req.file({ limits: { fileSize: MAX_VIDEO_BYTES } });
    if (!file) return go(reply, "/media", "Kies een bestand.");
    let stored;
    try {
      stored = await storeUpload(file.file, file.filename, () => file.file.truncated);
    } catch (err) {
      return go(reply, "/media", (err as Error).message);
    }
    await db.query("INSERT INTO media (org_id, filename, stored_name, mime, sha256, duration_ms) VALUES ($1, $2, $3, $4, $5, $6)", [
      req.user!.orgId,
      file.filename.slice(0, 200),
      stored.storedName,
      stored.mime,
      stored.sha256,
      stored.durationMs,
    ]);
    return go(reply, "/media", "Geüpload.");
  });

  app.get<{ Params: { id: string } }>("/media/:id", async (req, reply) => {
    if (!uuid.safeParse(req.params.id).success) return reply.code(404).send("Niet gevonden");
    const { rows } = await db.query("SELECT stored_name, mime FROM media WHERE id = $1 AND org_id = $2", [req.params.id, req.user!.orgId]);
    if (!rows[0]) return reply.code(404).send("Niet gevonden");
    return reply.type(rows[0].mime).header("cache-control", "private, max-age=86400").send(fs.createReadStream(mediaPath(rows[0].stored_name)));
  });

  app.post<{ Params: { id: string } }>("/media/:id/delete", async (req, reply) => {
    if (!uuid.safeParse(req.params.id).success) return reply.code(404).send("Niet gevonden");
    const orgId = req.user!.orgId;
    const used = await db.query(
      `SELECT DISTINCT label FROM slides WHERE org_id = $1 AND EXISTS (SELECT 1 FROM jsonb_each_text(fields) WHERE value = $2)
       UNION ALL SELECT 'logo in de huisstijl' FROM organizations WHERE id = $1 AND logo_media_id = $2::uuid
       UNION ALL SELECT 'achtergrond in de huisstijl' FROM organizations WHERE id = $1 AND slide_style->>'bg_image' = $2
       UNION ALL SELECT 'lettertype in de huisstijl' FROM organizations WHERE id = $1 AND $2::uuid IN (font_regular_media_id, font_bold_media_id)`,
      [orgId, req.params.id],
    );
    if (used.rowCount) return go(reply, "/media", `Wordt nog gebruikt in: ${used.rows.map((r) => r.label).join(", ")}.`);
    const { rows } = await db.query("DELETE FROM media WHERE id = $1 AND org_id = $2 RETURNING stored_name", [req.params.id, orgId]);
    if (rows[0]) fs.rm(mediaPath(rows[0].stored_name), { force: true }, () => {});
    return go(reply, "/media", "Verwijderd.");
  });

  // ---------- Huisstijl ----------

  app.get("/settings", async (req, reply) => {
    const { rows } = await db.query("SELECT * FROM organizations WHERE id = $1", [req.user!.orgId]);
    const org = rows[0];
    const { rows: allMedia } = await db.query("SELECT id, filename, mime FROM media WHERE org_id = $1 AND (mime LIKE 'image/%' OR mime LIKE 'font/%') ORDER BY created_at DESC", [
      req.user!.orgId,
    ]);
    const media = allMedia.filter((m) => m.mime.startsWith("image/"));
    const fontFiles = allMedia.filter((m) => m.mime.startsWith("font/"));
    const fontSelect = (name: string, label: string, value: string) =>
      html`<div class="field"><label for="${name}">${label}</label><select id="${name}" name="${name}">${FONT_CHOICES.map(
        ([v, l]) => html`<option value="${v}" ${v === value ? raw("selected") : ""}>${l}</option>`,
      )}</select></div>`;
    const fontFileSelect = (name: string, label: string, value: string | null) =>
      html`<div class="field"><label for="${name}">${label}</label><select id="${name}" name="${name}"><option value="">Geen</option>${fontFiles.map(
        (m) => html`<option value="${m.id}" ${m.id === value ? raw("selected") : ""}>${m.filename}</option>`,
      )}</select></div>`;
    return send(
      reply,
      req,
      "Huisstijl",
      html`<h1>Huisstijl</h1><form class="card" method="post" action="/settings">
        <label for="name">Naam van de organisatie</label><input id="name" type="text" name="name" value="${org.name}" required>
        <div class="row"><div><label for="p">Hoofdkleur</label><input id="p" type="color" name="brand_primary" value="${org.brand_primary}"></div>
          <div><label for="a">Accentkleur</label><input id="a" type="color" name="brand_accent" value="${org.brand_accent}"></div></div>
        <label for="logo">Logo</label><select id="logo" name="logo_media_id"><option value="">Geen logo (naam tonen)</option>
          ${media.map((m) => html`<option value="${m.id}" ${m.id === org.logo_media_id ? raw("selected") : ""}>${m.filename}</option>`)}</select>
        <div class="help">Upload het logo eerst bij <a href="/media">Media</a>. Een liggend logo met transparante achtergrond werkt het best.</div>
        <p><button type="submit">Opslaan</button></p><p class="muted">Na opslaan worden alle dia's opnieuw gemaakt met de nieuwe huisstijl.</p></form>
      <h2>Opmaak van dia's</h2>
      <div class="row" style="align-items:flex-start">
        <form class="card grow" method="post" action="/settings/style" data-live-url="/settings/live-preview.png" data-live-note="Voorbeeld van je keuzes. Klik op Opmaak opslaan om ze te gebruiken.">
          <div class="help">Dit is de standaard voor alle dia's. Per dia kun je in de editor nog afwijken; staat een dia op "Zoals bij Huisstijl", dan volgt hij wat je hier kiest.</div>
          <details class="opts" open><summary>Achtergrond</summary>${STYLE_FIELDS.filter((f) => f.group === "achtergrond").map((f) => fieldInput(f, org.slide_style[f.name] ?? "", media))}</details>
          <details class="opts" open><summary>Kaders en opmaak</summary>${STYLE_FIELDS.filter((f) => f.group === "opmaak").map((f) => fieldInput(f, org.slide_style[f.name] ?? "", media))}</details>
          <details class="opts" open><summary>Lettertypen</summary>
            <div class="help">Geldt voor alle dia's; redacteuren kunnen per dia geen ander lettertype kiezen.</div>
            ${fontSelect("font_heading", "Lettertype voor koppen", org.font_heading)}
            ${fontSelect("font_body", "Lettertype voor tekst", org.font_body)}
            <div data-show-field="font_heading,font_body" data-show-values="${CUSTOM_FONT}">
              ${fontFileSelect("font_regular_media_id", "Eigen lettertype: normaal", org.font_regular_media_id)}
              ${fontFileSelect("font_bold_media_id", "Eigen lettertype: vet (optioneel)", org.font_bold_media_id)}
              <div class="help">Upload een TTF-, OTF- of WOFF-bestand bij <a href="/media">Media</a> (geen WOFF2). Zonder vet bestand wordt het normale ook voor vette tekst gebruikt. Controleer of je licentie gebruik op schermen toestaat.</div>
            </div>
          </details>
          <p><button type="submit">Opmaak opslaan</button></p>
          <script>${raw(SHOW_IF_SCRIPT)}${raw(LIVE_SCRIPT)}</script>
        </form>
        <div class="card live-preview"><strong>Voorbeeld</strong>
          <img id="live-img" src="/settings/style-preview.png?v=${sha256(JSON.stringify([org.slide_style, org.brand_primary, org.brand_accent, org.logo_media_id, org.name, org.font_heading, org.font_body, org.font_regular_media_id, org.font_bold_media_id]))}" alt="" style="width:100%;margin-top:8px;border-radius:6px;background:#dde3ea">
          <div class="muted" id="live-note">Een informatiedia met deze opmaak. Wijzigingen zie je hier direct.</div></div>
      </div>`,
    );
  });

  app.post("/settings", async (req, reply) => {
    const body = z
      .object({ name: z.string().trim().min(2).max(100), brand_primary: color, brand_accent: color, logo_media_id: z.preprocess((v) => (v === "" ? null : v), uuid.nullable()) })
      .safeParse(req.body);
    if (!body.success) return go(reply, "/settings", "Controleer de velden.");
    const orgId = req.user!.orgId;
    if (body.data.logo_media_id) {
      const own = await db.query("SELECT 1 FROM media WHERE id = $1 AND org_id = $2 AND mime LIKE 'image/%'", [body.data.logo_media_id, orgId]);
      if (!own.rowCount) return go(reply, "/settings", "Onbekend logo.");
    }
    await db.query("UPDATE organizations SET name = $2, brand_primary = $3, brand_accent = $4, logo_media_id = $5 WHERE id = $1", [
      orgId,
      body.data.name,
      body.data.brand_primary.toLowerCase(),
      body.data.brand_accent.toLowerCase(),
      body.data.logo_media_id,
    ]);
    await db.query("UPDATE slides SET render_status = 'pending', updated_at = now() WHERE org_id = $1", [orgId]);
    return go(reply, "/settings", "Opgeslagen. De dia's worden opnieuw gemaakt.");
  });

  app.post("/settings/style", async (req, reply) => {
    const orgId = req.user!.orgId;
    const form = req.body as Record<string, string>;
    const style = await parseFields(STYLE_FIELDS, form, orgId, false);
    await db.query("UPDATE organizations SET slide_style = $2 WHERE id = $1", [orgId, style]);
    const fonts = fontChoice(form);
    for (const k of ["font_regular_media_id", "font_bold_media_id"] as const) {
      if (!fonts[k]) continue;
      const own = await db.query("SELECT 1 FROM media WHERE id = $1 AND org_id = $2 AND mime LIKE 'font/%'", [fonts[k], orgId]);
      if (!own.rowCount) delete fonts[k];
    }
    // Alleen kolommen met een vaste naam (zie fontChoice), dus veilig in de SQL.
    const cols = Object.keys(fonts);
    if (cols.length) {
      await db.query(`UPDATE organizations SET ${cols.map((c, i) => `${c} = $${i + 2}`).join(", ")} WHERE id = $1`, [orgId, ...cols.map((c) => fonts[c])]);
    }
    await db.query("UPDATE slides SET render_status = 'pending', updated_at = now() WHERE org_id = $1", [orgId]);
    return go(reply, "/settings", "Opmaak opgeslagen. De dia's worden opnieuw gemaakt.");
  });

  app.get("/settings/style-preview.png", async (req, reply) => {
    const png = await previewPng(req.user!.orgId, "info", STYLE_SAMPLE);
    return reply.type("image/png").header("cache-control", "private, max-age=86400").send(png);
  });

  // ---------- Spelers ----------

  type Status = { tvOn?: boolean | null; cached?: number; total?: number; addresses?: string[]; setupPort?: number; uptimeS?: number; diskFreeMb?: number; error?: string | null };
  const playerStatus = (pl: { status: Status | null; current_slide_id: string | null; current_label: string | null; current_hash: string | null; agent_version: string | null; online: boolean }) => {
    const st = pl.status;
    if (!st) return "";
    const facts: string[] = [];
    if (st.tvOn === false) facts.push("tv uit volgens schema");
    else if (st.tvOn) facts.push("tv aan");
    if (st.total !== undefined && st.cached !== undefined && st.cached < st.total) facts.push(`clips binnenhalen: ${st.cached} van ${st.total}`);
    if (st.addresses?.length) facts.push(`adres ${st.addresses.join(", ")}${st.setupPort ? ` (instelpagina op poort ${st.setupPort})` : ""}`);
    if (st.diskFreeMb !== undefined && st.diskFreeMb < 500) facts.push(`nog ${st.diskFreeMb} MB vrij`);
    if (pl.agent_version) facts.push(`versie ${pl.agent_version}`);
    return html`<div class="row" style="align-items:center">
      ${pl.current_slide_id
        ? html`<img class="thumb" src="/slides/${pl.current_slide_id}/preview.png?v=${pl.current_hash ?? "none"}" alt="">
               <div class="grow"><div>${pl.online ? "Nu op de tv" : "Laatst op de tv"}: <strong>${pl.current_label}</strong></div><div class="muted">${facts.join(" · ")}</div></div>`
        : html`<div class="grow muted">${facts.join(" · ")}</div>`}
      </div>
      ${st.error ? html`<div class="flash">Melding van de speler: ${st.error}</div>` : ""}`;
  };

  app.get("/players", async (req, reply) => {
    const orgId = req.user!.orgId;
    const mailOn = await mailConfigured(db);
    const { rows: players } = await db.query(
      `SELECT pl.*, (pl.last_seen_at > now() - interval '2 minutes') AS online,
              cur.id AS current_slide_id, cur.label AS current_label, cur.render_hash AS current_hash, coalesce(cur.orientation, pr.orientation) AS orientation
         FROM players pl
         LEFT JOIN presentations pr ON pr.id = pl.presentation_id
         LEFT JOIN LATERAL (
           SELECT s.id, s.label, s.render_hash, sp.orientation FROM slides s JOIN presentations sp ON sp.id = s.presentation_id
            WHERE s.org_id = pl.org_id AND (s.clip_sha = pl.status->>'clipSha' OR EXISTS (SELECT 1 FROM jsonb_each_text(s.day_clips) WHERE value = pl.status->>'clipSha'))
            ORDER BY (s.presentation_id = pl.presentation_id) DESC NULLS LAST LIMIT 1) cur ON true
        WHERE pl.org_id = $1 ORDER BY pl.name`,
      [orgId],
    );
    const { rows: presentations } = await db.query("SELECT id, name FROM presentations WHERE org_id = $1 ORDER BY created_at", [orgId]);
    const groups = await loadGroups(db, orgId);
    const windows = await loadWindows(db, orgId);
    // Webpagina-dia's per presentatie, voor de melding bij spelers die ze niet live kunnen tonen.
    const { rows: webSlides } = await db.query(
      "SELECT s.presentation_id, s.template, s.fields, s.clip_placeholder, p.orientation FROM slides s JOIN presentations p ON p.id = s.presentation_id WHERE s.org_id = $1 AND s.template = ANY($2) AND s.enabled",
      [orgId, Object.values(templates).filter((t) => t.feed === "web").map((t) => t.id)],
    );
    const webLine = (pl: Record<string, any>) => {
      const canWeb = (pl.capabilities ?? []).includes("web");
      const shown = new Set([pl.presentation_id, ...windowsFor(pl as Parameters<typeof windowsFor>[0], windows).map((w) => w.presentation_id)]);
      const mine = webSlides.filter((s) => shown.has(s.presentation_id));
      if (!mine.length) return canWeb ? html`<p class="muted">Kan live webpagina's tonen.</p>` : "";
      const modes = mine.map((s) => webMode({ web: webSlide(s.template, s.fields), clip_placeholder: s.clip_placeholder }, pl.capabilities ?? ["video"], s.orientation));
      const n = (m: string) => modes.filter((x) => x === m).length;
      const dias = (k: number) => (k === 1 ? "1 webpagina-dia" : `${k} webpagina-dia's`);
      if (n("live") === modes.length) return html`<p class="muted">Toont ${dias(modes.length)} live.</p>`;
      return html`<p class="webnote">${n("live") ? html`<span>${dias(n("live"))} live</span>` : ""}${n("clip") ? html`<span>${dias(n("clip"))} als momentopname</span>` : ""}${n("overslaan")
        ? html`<span class="warn">${dias(n("overslaan"))} overgeslagen</span>`
        : ""}<span class="muted">${canWeb ? "Live kan alleen op een liggend scherm." : "Deze speler kan geen webpagina's tonen (bijv. een Pi Zero)."}</span></p>`;
    };
    const presOptions = (selected: string | null) =>
      html`<option value="">Geen</option>${presentations.map((p) => html`<option value="${p.id}" ${p.id === selected ? raw("selected") : ""}>${p.name}</option>`)}`;
    const org = (await db.query("SELECT alert_emails, alert_after_min FROM organizations WHERE id = $1", [orgId])).rows[0];
    const pending = players.some((pl) => pl.command);
    const when = (d: string | Date) => new Date(d).toLocaleString("nl-NL", { timeZone: config.timezone, weekday: "short", hour: "2-digit", minute: "2-digit" });
    // Wachtwoord van de speler: nodig als er ter plekke geen wifi is. Pas zichtbaar na openklappen.
    const hotspot = (pl: Record<string, any>) =>
      pl.setup_password
        ? html`<details class="opts"><summary>Geen wifi? Wachtwoord en hotspot</summary>
        <p>Wachtwoord: <code style="font-size:18px;font-weight:700;user-select:all">${pl.setup_password}</code></p>
        <div class="help">Heeft de speler geen wifi, dan start een Raspberry Pi zelf het netwerk <strong>Signage-Setup-…</strong>. Verbind daarmee met dit wachtwoord en kies het nieuwe wifi-netwerk op de pagina die opent.
          De instelpagina van de speler staat dan op <strong>http://10.41.0.1:${pl.status?.setupPort || 8080}</strong>, met hetzelfde wachtwoord.</div></details>`
        : "";
    // Pincode van het instellingenscherm (Android-speler). Pas zichtbaar na openklappen.
    const settingsPin = (pl: Record<string, any>) =>
      pl.settings_pin && (pl.capabilities ?? []).includes("pin")
        ? html`<details class="opts"><summary>Pincode van de instellingen</summary>
        <p>Pincode: <code style="font-size:18px;font-weight:700;letter-spacing:3px;user-select:all">${pl.settings_pin}</code></p>
        <div class="help">Het apparaat vraagt deze pincode als iemand de instellingen van de speler opent.
          ${pl.online ? "Na een nieuwe pincode vraagt het apparaat die binnen een halve minuut." : "Een nieuwe pincode maken kan als de speler weer online is; tot dan geldt deze."}</div>
        ${pl.online
          ? html`<p><button class="secondary" type="submit" formaction="/players/${pl.id}/pin" formnovalidate onclick="return confirm('Nieuwe pincode maken? De oude werkt dan niet meer.')">Nieuwe pincode</button></p>`
          : ""}</details>`
        : "";
    // Opdrachten op afstand en de laatste schermafbeelding van een speler.
    const remote = (pl: Record<string, any>) => {
      const res = pl.command_result as { type: PlayerCommand; ok: boolean; message: string | null; at: string } | null;
      // Een staand scherm geeft een gedraaide schermafbeelding; hier draaien we hem terug.
      const turn = pl.orientation === "staand-rechtsom" ? 90 : pl.orientation === "staand-linksom" ? -90 : 0;
      return html`<details class="opts"><summary>Op afstand${pl.command ? html` <span class="badge warn">${COMMAND_LABELS[pl.command.type as PlayerCommand]?.button ?? pl.command.type}: wacht op de speler…</span>` : ""}</summary>
        <div class="row" style="flex-wrap:wrap">${PLAYER_COMMANDS.map(
          (c) => html`<button class="secondary" type="submit" formaction="/players/${pl.id}/command" name="type" value="${c}" ${COMMAND_LABELS[c].confirm ? raw(`onclick="return confirm('${COMMAND_LABELS[c].confirm!.replace(/'/g, "\\'")}')"`) : ""}>${COMMAND_LABELS[c].button}</button>`,
        )}</div>
        <div class="help">De speler voert de opdracht binnen een halve minuut uit. Tv aan of uit geldt tot het volgende moment in het schema.</div>
        ${res ? html`<p class="muted">Laatste opdracht: ${COMMAND_LABELS[res.type]?.done ?? res.type} ${res.ok ? "✓" : html`<strong>mislukt</strong>${res.message ? html`: ${res.message}` : ""}`} (${when(res.at)})</p>` : ""}
        ${pl.screenshot_at
          ? html`<p><strong>Schermafbeelding</strong> <span class="muted">${when(pl.screenshot_at)}</span></p>
              <div class="shot${turn ? " turned" : ""}"><img src="/players/${pl.id}/screenshot.jpg?v=${new Date(pl.screenshot_at).getTime()}" alt="Schermafbeelding van ${pl.name}" style="${turn ? `transform:rotate(${turn}deg)` : ""}"></div>`
          : ""}
      </details>`;
    };
    return send(
      reply,
      req,
      "Spelers",
      html`<h1>Spelers</h1>
      ${players.length === 0 ? html`<p class="muted">Nog geen spelers gekoppeld.</p>` : ""}
      ${await reportsSection(db, orgId)}
      ${groupedPlayers(groups, players, presentations, (pl) => {
        const sch = pl.schedule as { on: string; off: string; days: number[] } | null;
        return html`<form class="card" method="post" action="/players/${pl.id}">
          <div class="row"><strong class="grow">${pl.name}</strong>
            ${pl.online ? html`<span class="badge ok">Online</span>` : html`<span class="badge err">Offline</span>`}
            <span class="muted">${pl.last_seen_at ? html`laatst gezien ${new Date(pl.last_seen_at).toLocaleString("nl-NL", { timeZone: config.timezone })}` : ""}</span></div>
          ${playerStatus(pl)}
          ${webLine(pl)}
          ${hotspot(pl)}
          ${settingsPin(pl)}
          ${remote(pl)}
          <div class="row"><div class="grow"><label>Naam</label><input type="text" name="name" value="${pl.name}" required></div>
            <div class="grow"><label>Presentatie</label><select name="presentation_id">${presOptions(pl.presentation_id)}</select></div>
            ${groups.length ? html`<div class="grow"><label>Groep</label><select name="group_id">${groupOptions(groups, pl.group_id)}</select></div>` : ""}</div>
          ${planningLine(pl as Parameters<typeof planningLine>[0], windows, presentations)}
          <label><input type="checkbox" name="clock_enabled" value="1" ${pl.clock_enabled ? raw("checked") : ""}> Klok tonen zoals ingesteld bij de presentatie</label>
          <div class="help">Of de klok aan staat en waar hij komt, stel je in bij de presentatie (onder Klok). Haal dit vinkje weg als dit scherm nooit een klok mag tonen.</div>
          <label>Beeld draaien</label><select name="rotation">${ROTATIONS.map(
            ([v, l]) => html`<option value="${v}" ${v === (pl.rotation ?? "auto") ? raw("selected") : ""}>${l}</option>`,
          )}</select>
          <div class="help">Voor de Android-speler. Staat het beeld op z'n kop, kies dan een andere stand. Een staand scherm stel je in bij de presentatie.</div>
          <label><input type="checkbox" name="schedule_enabled" value="1" ${sch ? raw("checked") : ""}> Tv automatisch aan en uit (via HDMI-CEC)</label>
          <div class="row"><div><label>Aan om</label><input type="time" name="on" value="${sch?.on ?? "07:00"}"></div><div><label>Uit om</label><input type="time" name="off" value="${sch?.off ?? "21:00"}"></div>
            <div><label>Dagen</label>${DAY_NAMES.map((d, i) => html`<label style="display:inline;font-weight:400;margin-right:8px"><input type="checkbox" name="days" value="${i + 1}" ${!sch || sch.days.includes(i + 1) ? raw("checked") : ""}> ${d}</label>`)}</div></div>
          <p class="row"><button type="submit">Opslaan</button><a class="btn secondary" href="/players/${pl.id}/sticker">Sticker maken</a><button class="danger" type="submit" formaction="/players/${pl.id}/delete" onclick="return confirm('Speler ontkoppelen? Het scherm toont dan weer een koppelcode.')">Ontkoppelen</button></p>
        </form>`;
      })}
      <h2>Speler koppelen</h2>
      <form class="card" method="post" action="/players/claim">
        <p class="muted">Sluit de speler aan op de tv. Het scherm toont een koppelcode van zes tekens.</p>
        <div class="row"><div><label for="code">Koppelcode</label><input id="code" class="code" type="text" name="code" required maxlength="8" autocomplete="off" style="width:200px"></div>
          <div class="grow"><label for="pname">Naam</label><input id="pname" type="text" name="name" required placeholder="Bijvoorbeeld Tv bij de ingang"></div>
          <div class="grow"><label for="ppres">Presentatie</label><select id="ppres" name="presentation_id">${presOptions(presentations[0]?.id ?? null)}</select></div>
          ${groups.length ? html`<div class="grow"><label for="pgroup">Groep</label><select id="pgroup" name="group_id">${groupOptions(groups, null)}</select></div>` : ""}</div>
        <p><button type="submit">Koppelen</button></p></form>
      ${groupsSection(groups)}
      <h2>Melding bij storing</h2>
      <form class="card" method="post" action="/players/alerts">
        <p class="muted">Krijg een mail als een scherm offline gaat (stroom of wifi weg, speler hangt), en nog een als het weer online is.
          Buiten het tv-schema van een speler komt er geen melding.</p>
        ${mailOn ? "" : html`<div class="flash">Op deze server is nog geen mailserver ingesteld${req.user!.platformAdmin ? raw(' (bij <a href="/platform/instellingen#mail">Platformbeheer &gt; Instellingen</a>)') : ""}. Tot dan worden er geen mails verstuurd.</div>`}
        <div class="row"><div class="grow"><label for="ae">E-mailadressen</label><input id="ae" type="text" name="alert_emails" value="${org.alert_emails}" placeholder="beheer@voorbeeld.nl, it@voorbeeld.nl">
          <div class="help">Leeg = geen meldingen. Meerdere adressen scheiden met een komma.</div></div>
          <div><label for="aa">Melden na</label><select id="aa" name="alert_after_min">${[5, 15, 30, 60, 120].map(
            (m) => html`<option value="${m}" ${m === org.alert_after_min ? raw("selected") : ""}>${m < 60 ? `${m} minuten` : `${m / 60} uur`} offline</option>`,
          )}</select></div></div>
        <p class="row"><button type="submit">Opslaan</button>${mailOn && org.alert_emails ? html`<button class="secondary" type="submit" formaction="/players/alerts/test">Testmail sturen</button>` : ""}</p></form>`,
      pending ? 5 : undefined,
    );
  });

  app.post("/players/alerts", async (req, reply) => {
    const b = req.body as Record<string, string>;
    const emails = parseEmails(String(b.alert_emails ?? ""));
    const after = Number(b.alert_after_min);
    if (!Number.isInteger(after) || after < 5 || after > 1440) return go(reply, "/players", "Kies na hoeveel minuten je een melding wilt.");
    if (String(b.alert_emails ?? "").trim() && !emails.length) return go(reply, "/players", "Vul geldige e-mailadressen in.");
    await db.query("UPDATE organizations SET alert_emails = $2, alert_after_min = $3 WHERE id = $1", [req.user!.orgId, emails.join(", "), after]);
    return go(reply, "/players", emails.length ? "Opgeslagen. Je krijgt een mail als een scherm offline gaat." : "Opgeslagen. Er worden geen meldingen gestuurd.");
  });

  app.post("/players/alerts/test", async (req, reply) => {
    const org = (await db.query("SELECT name, alert_emails FROM organizations WHERE id = $1", [req.user!.orgId])).rows[0];
    const to = parseEmails(org.alert_emails);
    if (!to.length) return go(reply, "/players", "Vul eerst een e-mailadres in en sla op.");
    try {
      await sendMail(db, to, `Testmail van ${BRAND.name}`, `Deze mail laat zien dat meldingen over de schermen van ${org.name} aankomen.`);
    } catch (err) {
      return go(reply, "/players", `Versturen mislukt: ${(err as Error).message}`);
    }
    return go(reply, "/players", `Testmail verstuurd naar ${to.join(", ")}.`);
  });

  app.post<{ Params: { id: string } }>("/players/:id/command", async (req, reply) => {
    if (!uuid.safeParse(req.params.id).success) return reply.code(404).send("Niet gevonden");
    const type = (req.body as Record<string, string>)?.type as PlayerCommand;
    if (!PLAYER_COMMANDS.includes(type)) return go(reply, "/players", "Onbekende opdracht.");
    const command = { id: crypto.randomUUID(), type, at: new Date().toISOString() };
    const { rows } = await db.query("UPDATE players SET command = $3 WHERE id = $1 AND org_id = $2 RETURNING name", [req.params.id, req.user!.orgId, command]);
    if (!rows[0]) return reply.code(404).send("Niet gevonden");
    return go(reply, "/players", `${COMMAND_LABELS[type].button}: ${rows[0].name} doet dit binnen een halve minuut.`);
  });

  app.post<{ Params: { id: string } }>("/players/:id/pin", async (req, reply) => {
    if (!uuid.safeParse(req.params.id).success) return reply.code(404).send("Niet gevonden");
    const { rows } = await db.query(
      "SELECT settings_pin, (last_seen_at > now() - interval '2 minutes') AS online FROM players WHERE id = $1 AND org_id = $2",
      [req.params.id, req.user!.orgId],
    );
    if (!rows[0]) return reply.code(404).send("Niet gevonden");
    // Offline kent het apparaat alleen de oude pincode; die moet dan hier op te zoeken blijven.
    if (!rows[0].settings_pin || !rows[0].online) return go(reply, "/players", "Een nieuwe pincode maken kan alleen als de speler online is.");
    let pin = generateSettingsPin();
    while (pin === rows[0].settings_pin) pin = generateSettingsPin();
    await db.query("UPDATE players SET settings_pin = $3 WHERE id = $1 AND org_id = $2", [req.params.id, req.user!.orgId, pin]);
    return go(reply, "/players", "Nieuwe pincode gemaakt. Het apparaat vraagt hem binnen een halve minuut.");
  });

  app.get<{ Params: { id: string } }>("/players/:id/screenshot.jpg", async (req, reply) => {
    if (!uuid.safeParse(req.params.id).success) return reply.code(404).send("Niet gevonden");
    const own = await db.query("SELECT 1 FROM players WHERE id = $1 AND org_id = $2", [req.params.id, req.user!.orgId]);
    const file = screenshotPath(req.params.id);
    if (!own.rowCount || !fs.existsSync(file)) return reply.code(404).send("Niet gevonden");
    return reply.type("image/jpeg").header("cache-control", "private, max-age=60").send(fs.createReadStream(file));
  });

  app.post("/players/claim", async (req, reply) => {
    const body = z.object({ code: z.string(), name: z.string().trim().min(1).max(100), presentation_id: z.preprocess((v) => (v === "" ? null : v), uuid.nullable()), group_id: groupField }).safeParse(req.body);
    if (!body.success) return go(reply, "/players", "Vul de koppelcode en een naam in.");
    const orgId = req.user!.orgId;
    if (body.data.presentation_id) {
      const own = await db.query("SELECT 1 FROM presentations WHERE id = $1 AND org_id = $2", [body.data.presentation_id, orgId]);
      if (!own.rowCount) return go(reply, "/players", "Onbekende presentatie.");
    }
    if (!(await ownGroup(db, orgId, body.data.group_id))) return go(reply, "/players", "Onbekende groep.");
    const { rowCount } = await db.query(
      `UPDATE players SET org_id = $2, name = $3, presentation_id = $4, group_id = $5, claimed_at = now(), pairing_code = NULL, pairing_expires_at = NULL
        WHERE pairing_code = $1 AND org_id IS NULL AND pairing_expires_at > now()`,
      [normalizePairingCode(body.data.code), orgId, body.data.name, body.data.presentation_id, body.data.group_id],
    );
    if (!rowCount) return go(reply, "/players", "Deze koppelcode is onbekend of verlopen. Controleer de code op het scherm.");
    return go(reply, "/players", `Gekoppeld. ${body.data.name} haalt binnen een minuut de presentatie op.`);
  });

  app.post<{ Params: { id: string } }>("/players/:id", async (req, reply) => {
    if (!uuid.safeParse(req.params.id).success) return reply.code(404).send("Niet gevonden");
    const b = req.body as Record<string, string | string[]>;
    const parsed = z
      .object({
        name: z.string().trim().min(1).max(100),
        presentation_id: z.preprocess((v) => (v === "" ? null : v), uuid.nullable()),
        on: time,
        off: time,
        rotation: z.enum(ROTATIONS.map(([v]) => v) as [string, ...string[]]).default("auto"),
        group_id: groupField,
      })
      .safeParse(b);
    if (!parsed.success) return go(reply, "/players", "Controleer de velden van de speler.");
    const orgId = req.user!.orgId;
    if (parsed.data.presentation_id) {
      const own = await db.query("SELECT 1 FROM presentations WHERE id = $1 AND org_id = $2", [parsed.data.presentation_id, orgId]);
      if (!own.rowCount) return go(reply, "/players", "Onbekende presentatie.");
    }
    if (!(await ownGroup(db, orgId, parsed.data.group_id))) return go(reply, "/players", "Onbekende groep.");
    const days = ([] as string[]).concat(b.days ?? []).map(Number).filter((d) => d >= 1 && d <= 7);
    const schedule = b.schedule_enabled === "1" ? { on: parsed.data.on, off: parsed.data.off, days: [...new Set(days)].sort() } : null;
    const { rowCount } = await db.query(
      "UPDATE players SET name = $3, presentation_id = $4, clock_enabled = $5, schedule = $6, rotation = $7, group_id = $8 WHERE id = $1 AND org_id = $2",
      [req.params.id, orgId, parsed.data.name, parsed.data.presentation_id, b.clock_enabled === "1", schedule, parsed.data.rotation, parsed.data.group_id],
    );
    if (!rowCount) return reply.code(404).send("Niet gevonden");
    return go(reply, "/players", "Opgeslagen.");
  });

  app.post<{ Params: { id: string } }>("/players/:id/delete", async (req, reply) => {
    if (!uuid.safeParse(req.params.id).success) return reply.code(404).send("Niet gevonden");
    await db.query("DELETE FROM players WHERE id = $1 AND org_id = $2", [req.params.id, req.user!.orgId]);
    return go(reply, "/players", "Speler ontkoppeld.");
  });
}
