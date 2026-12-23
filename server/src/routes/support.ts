import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import QRCode from "qrcode";
import { z } from "zod";
import { config } from "../config.js";
import type { Db } from "../db.js";
import { parseEmails, sendMail } from "../mail.js";
import { generatePairingCode, normalizePairingCode } from "../pairing.js";
import { contactSettings } from "../settings.js";
import { html, layout, raw, type Raw } from "../views.js";
import { go, send, uuid } from "./common.js";
import { serverUrl } from "./share.js";

/**
 * Contact en storing melden. Op de sticker van een speler staat een QR-code naar /storing/<code>;
 * die pagina weet om welk scherm het gaat en werkt zonder inloggen. /storing zonder code (of met een
 * code die niet meer bestaat) is de algemene pagina. Een melding wordt bewaard en gemaild naar de
 * organisatie en naar het contactadres van het platform.
 */

/** Wat er aan de hand is. Bij needsText moet de melder het ook in eigen woorden zeggen. */
const KINDS: ReadonlyArray<{ id: string; label: string; needsText?: boolean }> = [
  { id: "zwart", label: "Het scherm is zwart of staat uit" },
  { id: "vast", label: "Het beeld staat stil of hapert" },
  { id: "verbinding", label: "Er staat een melding over wifi of verbinding" },
  { id: "inhoud", label: "De informatie op het scherm klopt niet" },
  { id: "vraag", label: "Ik heb een vraag", needsText: true },
  { id: "anders", label: "Iets anders", needsText: true },
];
const kindLabel = (id: string) => KINDS.find((k) => k.id === id)?.label ?? id;

/** Hoeveel meldingen er per uur bij kunnen, per scherm en via de algemene pagina (tegen misbruik). */
const REPORTS_PER_HOUR = 10;
const GENERAL_REPORTS_PER_HOUR = 30;

const fmt = (d: Date | string) =>
  new Date(d).toLocaleString("nl-NL", { timeZone: config.timezone, day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

type Screen = { id: string; org_id: string; name: string; org_name: string; last_seen_at: Date | null; online: boolean };

/** De publieke kant: /storing en /storing/<code>, zonder inloggen. */
export async function supportPublicRoutes(app: FastifyInstance, { db }: { db: Db }) {
  async function screenOf(code: string | undefined): Promise<Screen | null> {
    const normalized = normalizePairingCode(code ?? "");
    if (!normalized) return null;
    const { rows } = await db.query(
      `SELECT pl.id, pl.org_id, pl.name, o.name AS org_name, pl.last_seen_at,
              coalesce(pl.last_seen_at > now() - interval '2 minutes', false) AS online
         FROM players pl JOIN organizations o ON o.id = pl.org_id WHERE pl.report_code = $1`,
      [normalized],
    );
    return rows[0] ?? null;
  }

  const show = (reply: FastifyReply, title: string, body: Raw, code = 200) =>
    reply
      .code(code)
      .header("x-robots-tag", "noindex")
      .header("cache-control", "no-store")
      .type("text/html; charset=utf-8")
      .send(layout({ title, body: html`<div style="max-width:560px;margin:0 auto">${body}</div>`, path: "/storing" }));

  /** Telefoon en e-mail van het platform, voor wie liever belt of mailt. */
  async function contactCard(): Promise<Raw | ""> {
    const c = await contactSettings(db);
    if (!c.phone && !c.email) return "";
    return html`<div class="card"><strong>Liever direct contact?</strong><p class="row" style="margin-bottom:0">
      ${c.phone ? html`<a class="btn secondary" href="tel:${c.phone.replace(/[^\d+]/g, "")}">Bel ${c.phone}</a>` : ""}
      ${c.email ? html`<a class="btn secondary" href="mailto:${c.email}">Mail ${c.email}</a>` : ""}</p></div>`;
  }

  async function formPage(reply: FastifyReply, screen: Screen | null, action: string, values: Record<string, string> = {}, error = "", code = 200) {
    const v = (k: string) => values[k] ?? "";
    return show(
      reply,
      "Storing melden",
      html`<h1>Storing melden of iets vragen</h1>
      ${screen ? html`<p>Het gaat om <strong>${screen.name}</strong> van ${screen.org_name}.</p>` : ""}
      ${error ? html`<div class="flash" role="alert">${error}</div>` : ""}
      <form class="card" method="post" action="${action}">
        ${screen ? "" : html`<label for="screen" style="margin-top:0">Om welk scherm gaat het?</label><input id="screen" type="text" name="screen" value="${v("screen")}" required maxlength="150" placeholder="Bijvoorbeeld Zwemschool De Golf, tv in de hal">`}
        <label for="kind">Wat is er aan de hand?</label>
        <select id="kind" name="kind" required><option value="">Kies…</option>${KINDS.map((k) => html`<option value="${k.id}" ${k.id === v("kind") ? raw("selected") : ""}>${k.label}</option>`)}</select>
        <label for="body">Toelichting</label><textarea id="body" name="body" maxlength="2000" style="min-height:100px" placeholder="Wat zie je op het scherm, en sinds wanneer?">${v("body")}</textarea>
        <label for="name">Je naam</label><input id="name" type="text" name="name" value="${v("name")}" required maxlength="80" autocomplete="name">
        <label for="contact">Telefoonnummer of e-mailadres${screen ? " (mag leeg)" : ""}</label><input id="contact" type="text" name="contact" value="${v("contact")}" maxlength="150" ${screen ? "" : raw("required")}>
        <div class="help">Zo kunnen we je bereiken over deze melding.</div>
        <div class="sr" aria-hidden="true"><label for="website">Laat dit leeg</label><input id="website" type="text" name="website" tabindex="-1" autocomplete="off"></div>
        <p style="margin-bottom:0"><button type="submit">Versturen</button></p></form>
      ${await contactCard()}`,
      code,
    );
  }

  /** Mailt de melding naar de organisatie en naar het platform, elk apart. */
  async function notify(screen: Screen | null, r: { screen: string; kind: string; body: string; name: string; contact: string }, url: string) {
    const groups: Array<{ to: string[]; link: string }> = [];
    if (screen) {
      const org = (await db.query("SELECT alert_emails FROM organizations WHERE id = $1", [screen.org_id])).rows[0];
      let to = parseEmails(org?.alert_emails ?? "");
      if (!to.length) {
        // Geen adressen bij 'Melding bij storing' ingevuld: dan de beheerders van de organisatie.
        const { rows } = await db.query(
          "SELECT u.email FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.org_id = $1 AND m.role = 'admin' ORDER BY u.email LIMIT 10",
          [screen.org_id],
        );
        to = rows.map((u) => u.email as string);
      }
      groups.push({ to, link: `${url}/players#storingen` });
    }
    const platform = parseEmails((await contactSettings(db)).email).filter((e) => !groups.some((g) => g.to.includes(e)));
    groups.push({ to: platform, link: `${url}/platform/storingen` });

    const where = screen ? `${screen.name} (${screen.org_name})` : r.screen;
    const state = screen ? `Status: ${screen.online ? "online" : `offline, laatst gezien ${screen.last_seen_at ? fmt(screen.last_seen_at) : "nooit"}`}\n` : "";
    const text = `Scherm: ${where}\n${state}Melding: ${kindLabel(r.kind)}\n${r.body ? `\n${r.body}\n` : ""}\nGemeld door: ${r.name}${r.contact ? `, ${r.contact}` : " (geen contactgegevens)"}\n`;
    const replyTo = parseEmails(r.contact)[0];
    for (const g of groups) {
      try {
        await sendMail(db, g.to, `Storing gemeld: ${where}`.replace(/\s+/g, " "), `${text}\n${g.link}`, { replyTo });
      } catch (err) {
        // De melding zelf is al bewaard en staat in de beheeromgeving.
        console.error("Storingsmelding mailen mislukt:", err);
      }
    }
  }

  async function submit(req: FastifyRequest, reply: FastifyReply, code?: string) {
    const screen = await screenOf(code);
    const action = screen ? `/storing/${code}` : "/storing";
    const raws = Object.fromEntries(Object.entries((req.body ?? {}) as Record<string, unknown>).map(([k, v]) => [k, String(v)]));
    // Onzichtbaar veld: alleen een robot vult het in. Doe alsof het gelukt is.
    if (raws.website) return go(reply, "/storing/bedankt");
    const parsed = z
      .object({
        kind: z.string().refine((k) => KINDS.some((x) => x.id === k)),
        body: z.string().trim().max(2000).default(""),
        name: z.string().trim().min(1).max(80),
        contact: z.string().trim().max(150).default(""),
        screen: z.string().trim().max(150).default(""),
      })
      .safeParse(raws);
    if (!parsed.success) return formPage(reply, screen, action, raws, "Kies wat er aan de hand is en vul je naam in.", 400);
    const r = parsed.data;
    if (!r.body && KINDS.find((k) => k.id === r.kind)?.needsText) return formPage(reply, screen, action, raws, "Schrijf bij Toelichting wat je vraag of melding is.", 400);
    if (!screen && (!r.screen || !r.contact)) return formPage(reply, screen, action, raws, "Vul in om welk scherm het gaat en hoe we je kunnen bereiken.", 400);

    const { rows } = await db.query(
      "SELECT count(*)::int AS n FROM problem_reports WHERE player_id IS NOT DISTINCT FROM $1 AND ($1::uuid IS NOT NULL OR org_id IS NULL) AND created_at > now() - interval '1 hour'",
      [screen?.id ?? null],
    );
    if (rows[0].n >= (screen ? REPORTS_PER_HOUR : GENERAL_REPORTS_PER_HOUR))
      return formPage(reply, screen, action, raws, "Er zijn het afgelopen uur al veel meldingen verstuurd. Probeer het later nog eens.", 429);

    await db.query(
      `INSERT INTO problem_reports (org_id, player_id, screen, kind, body, reporter_name, reporter_contact) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [screen?.org_id ?? null, screen?.id ?? null, screen?.name ?? r.screen, r.kind, r.body, r.name, r.contact],
    );
    // Niet op de mailserver wachten: de melding is al bewaard.
    void notify(screen, r, serverUrl(req)).catch((err) => console.error("Storingsmelding mailen mislukt:", err));
    return go(reply, "/storing/bedankt");
  }

  // Het korte adres in de QR-code (zie qrUrl).
  app.get("/S", async (_req, reply) => go(reply, "/storing"));
  app.get<{ Params: { code: string } }>("/S/:code", async (req, reply) => go(reply, `/storing/${normalizePairingCode(req.params.code)}`));

  app.get("/storing", async (_req, reply) => formPage(reply, null, "/storing"));
  app.post("/storing", async (req, reply) => submit(req, reply));
  app.get("/storing/bedankt", async (_req, reply) =>
    show(reply, "Melding ontvangen", html`<h1>Bedankt, je melding is ontvangen</h1><p>We kijken ernaar. Heb je je gegevens ingevuld, dan nemen we contact op als dat nodig is.</p>${await contactCard()}`),
  );
  app.get<{ Params: { code: string } }>("/storing/:code", async (req, reply) => {
    const screen = await screenOf(req.params.code);
    // Onbekende code (bijvoorbeeld een ontkoppelde speler): de sticker moet blijven werken, dus de algemene pagina.
    return formPage(reply, screen, screen ? `/storing/${normalizePairingCode(req.params.code)}` : "/storing");
  });
  app.post<{ Params: { code: string } }>("/storing/:code", async (req, reply) => submit(req, reply, normalizePairingCode(req.params.code)));
}

/** De beheerkant: sticker afdrukken en meldingen afhandelen. Draait achter het inloggen. */
export async function supportAdminRoutes(app: FastifyInstance, { db }: { db: Db }) {
  app.get<{ Params: { id: string } }>("/players/:id/sticker", async (req, reply) => {
    if (!uuid.safeParse(req.params.id).success) return reply.code(404).send("Niet gevonden");
    // De code blijft daarna gelijk, zodat een geplakte sticker blijft werken.
    const { rows } = await db.query(
      "UPDATE players SET report_code = coalesce(report_code, $3) WHERE id = $1 AND org_id = $2 RETURNING name, report_code, setup_password",
      [req.params.id, req.user!.orgId, generatePairingCode(10)],
    );
    if (!rows[0]) return reply.code(404).send("Niet gevonden");
    return send(reply, req, "Sticker", stickerPage(qrUrl(req, rows[0].report_code), rows[0].name, "/players", rows[0].setup_password));
  });

  app.get("/platform/sticker", async (req, reply) =>
    send(reply, req, "Sticker", stickerPage(qrUrl(req), null, "/platform/storingen")),
  );

  app.post<{ Params: { id: string } }>("/players/reports/:id/resolve", async (req, reply) => {
    if (!(await resolve(req.params.id, req, req.user!.orgId))) return reply.code(404).send("Niet gevonden");
    return go(reply, "/players#storingen", "Bijgewerkt.");
  });

  app.get("/platform/storingen", async (req, reply) =>
    send(
      reply,
      req,
      "Platformbeheer",
      html`<h1>Storingsmeldingen</h1>
      <p class="muted">Meldingen via de QR-code op de sticker van een speler, en via de algemene pagina <a href="/storing">/storing</a>.
        ${(await contactSettings(db)).email ? "Je krijgt ze ook per mail op het contactadres." : html`Vul bij <a href="/platform/instellingen#contact">Instellingen</a> een contactadres in om ze ook per mail te krijgen.`}</p>
      <div class="card row"><div class="grow"><strong>Algemene sticker</strong><div class="muted">Voor een speler die nog niet gekoppeld is. Is hij gekoppeld, gebruik dan de sticker bij Spelers: die weet om welk scherm het gaat.</div></div>
        <a class="btn secondary" href="/platform/sticker">Sticker maken</a></div>
      ${await reportList(db, null, "/platform/storingen")}`,
    ),
  );

  app.post<{ Params: { id: string } }>("/platform/storingen/:id/resolve", async (req, reply) => {
    if (!(await resolve(req.params.id, req, null))) return reply.code(404).send("Niet gevonden");
    return go(reply, "/platform/storingen", "Bijgewerkt.");
  });

  /** orgId null = elke organisatie (platformbeheer). */
  async function resolve(id: string, req: FastifyRequest, orgId: string | null) {
    if (!uuid.safeParse(id).success) return false;
    const reopen = (req.body as Record<string, string> | undefined)?.reopen === "1";
    const { rowCount } = await db.query(
      "UPDATE problem_reports SET resolved_at = CASE WHEN $2 THEN NULL ELSE now() END WHERE id = $1 AND ($3::uuid IS NULL OR org_id = $3)",
      [id, reopen, orgId],
    );
    return Boolean(rowCount);
  }
}

/** Lijst met meldingen van één organisatie, of van alle (orgId null, voor platformbeheer). */
async function reportList(db: Db, orgId: string | null, base: string): Promise<Raw> {
  const { rows } = await db.query(
    `SELECT r.*, o.name AS org_name FROM problem_reports r LEFT JOIN organizations o ON o.id = r.org_id
      WHERE $1::uuid IS NULL OR r.org_id = $1
      ORDER BY r.resolved_at IS NOT NULL, r.created_at DESC LIMIT 200`,
    [orgId],
  );
  const item = (r: Record<string, any>) => html`<div class="card row comment ${r.resolved_at ? "off" : ""}"><div class="grow">
      <div><strong>${r.screen}</strong>${orgId ? "" : html` <span class="badge">${r.org_name ?? "Algemene pagina"}</span>`} <span class="muted">· ${fmt(r.created_at)}</span></div>
      <div>${kindLabel(r.kind)}</div>
      ${r.body ? html`<div style="white-space:pre-wrap;overflow-wrap:anywhere;margin-top:4px">${r.body}</div>` : ""}
      <div class="muted" style="margin-top:4px">Gemeld door ${r.reporter_name}${r.reporter_contact ? html` · ${r.reporter_contact}` : ""}</div></div>
    <form class="inline" method="post" action="${base}/${r.id}/resolve">${r.resolved_at ? html`<input type="hidden" name="reopen" value="1"><button class="secondary" type="submit">Weer openzetten</button>` : html`<button class="secondary" type="submit">Afgehandeld</button>`}</form></div>`;
  const open = rows.filter((r) => !r.resolved_at);
  const done = rows.filter((r) => r.resolved_at);
  return html`${open.length ? open.map(item) : html`<p class="muted">Geen open meldingen.</p>`}
    ${done.length ? html`<details class="card"><summary>Afgehandeld (${done.length})</summary><div style="margin-top:12px">${done.map(item)}</div></details>` : ""}`;
}

/** Onderdeel voor de pagina Spelers; leeg zolang er nooit iets gemeld is. */
export async function reportsSection(db: Db, orgId: string): Promise<Raw | ""> {
  const { rows } = await db.query(
    "SELECT count(*)::int AS total, count(*) FILTER (WHERE resolved_at IS NULL)::int AS open FROM problem_reports WHERE org_id = $1",
    [orgId],
  );
  if (!rows[0].total) return "";
  return html`<h2 id="storingen">Storingsmeldingen${rows[0].open ? html` <span class="badge warn">${rows[0].open} open</span>` : ""}</h2>${await reportList(db, orgId, "/players/reports")}`;
}

/**
 * Adres in de QR-code. Alleen hoofdletters: dan past het in de compacte (alfanumerieke) QR-vorm, met
 * grotere blokjes op smalle tape. /S/<code> stuurt door naar /storing/<code>.
 */
const qrUrl = (req: FastifyRequest, code?: string) => `${new URL(serverUrl(req)).origin}/s${code ? `/${code}` : ""}`.toUpperCase();

/** De drie vormen van het beeldmerk (zie LOGO_MARK_SVG): de D als lus, de pijlpunt en het afspeeldriehoekje. */
const LOGO_PATHS = ["M14 24V52H31A19 19 0 0 0 31 12H25", "M13.5 12L23.5 6V18Z", "M27 24.5L40 32L27 39.5Z"];

/**
 * Tekent het label in de browser: links het logo, dan de tekst, rechts de QR-code; zwart-wit zonder grijs.
 * De QR-code vult de hele hoogte: de onbedrukte rand van de tape is de lege rand die hij nodig heeft.
 * Het wachtwoord komt van de speler zelf, of wordt hier ingevuld; wat je hier typt, wordt niet verstuurd.
 */
const labelScript = `(function(){
var d=JSON.parse(document.getElementById("label-data").textContent),pw=document.getElementById("pw"),img=document.getElementById("label"),save=document.getElementById("save"),share=document.getElementById("share");
var M=18,H=d.size*M,logo=Math.round(H*.78),textX=logo+2*M,sans='Inter,Arial,sans-serif',mono='ui-monospace,Menlo,Consolas,"Courier New",monospace';
var c=document.createElement("canvas"),x=c.getContext("2d");
function lines(){var p=pw.value.trim(),l=[];
  if(d.name)l.push({t:d.name,f:function(s){return "700 "+s+"px "+sans},s:p?.31:.36});
  if(p)l.push({t:p,f:function(s){return "700 "+s+"px "+mono},s:d.name?.35:.42});
  l.push({t:"Storing? Scan de code",f:function(s){return "600 "+s+"px "+sans},s:p&&d.name?.22:.27});
  return l}
function draw(){
  var ls=lines(),max=H*3.4,w=0;
  ls.forEach(function(l){l.px=Math.round(l.s*H);x.font=l.f(l.px);var m=x.measureText(l.t).width;
    // Een lange naam wordt eerst kleiner en daarna afgekapt; het wachtwoord alleen kleiner.
    if(m>max){l.px=Math.max(l.t===pw.value.trim()?1:Math.round(.18*H),Math.floor(l.px*max/m));x.font=l.f(l.px);
      while(x.measureText(l.t).width>max&&l.t.length>2)l.t=l.t.replace(/.\\u2026?$/,"")+"\\u2026"}
    w=Math.max(w,x.measureText(l.t).width)});
  var qrX=Math.ceil(textX+w+4*M);c.width=qrX+d.size*M+M;c.height=H;
  x.fillStyle="#fff";x.fillRect(0,0,c.width,H);x.fillStyle="#000";
  // Het beeldmerk in één kleur: de tape kent geen koraal.
  x.save();x.translate(0,(H-logo)/2);x.scale(logo/50,logo/50);x.translate(-7,-6);x.lineCap=x.lineJoin="round";x.lineWidth=7;x.stroke(new Path2D(d.logo[0]));
  x.lineWidth=2.5;[d.logo[1],d.logo[2]].forEach(function(s){var q=new Path2D(s);x.fill(q);x.stroke(q)});x.restore();
  var used=ls.reduce(function(a,l){return a+l.px},0),gap=(H-used)/(ls.length+1),y=gap;x.textBaseline="middle";
  ls.forEach(function(l){x.font=l.f(l.px);x.fillText(l.t,textX,y+l.px/2);y+=l.px+gap});
  var im=x.getImageData(0,0,c.width,H);for(var i=0;i<im.data.length;i+=4){var v=im.data[i]<128?0:255;im.data[i]=im.data[i+1]=im.data[i+2]=v}x.putImageData(im,0,0);
  for(var r=0;r<d.size;r++)for(var k=0;k<d.size;k++)if(d.bits[r*d.size+k]==="1")x.fillRect(qrX+k*M,r*M,M,M);
  img.src=save.href=c.toDataURL("image/png")}
pw.addEventListener("input",draw);
Promise.all([document.fonts.load("700 20px Inter"),document.fonts.load("600 20px Inter")]).then(draw,draw);
function file(){var b=atob(c.toDataURL("image/png").split(",")[1]),a=new Uint8Array(b.length);for(var i=0;i<b.length;i++)a[i]=b.charCodeAt(i);return new File([a],save.download,{type:"image/png"})}
if(navigator.canShare&&navigator.canShare({files:[new File([""],"a.png",{type:"image/png"})]})){share.hidden=false;share.addEventListener("click",function(){navigator.share({files:[file()]}).catch(function(){})})}
})()`;

function stickerPage(url: string, name: string | null, back: string, password: string | null = null): Raw {
  const { size, data } = QRCode.create(url, { errorCorrectionLevel: "M" }).modules;
  const label = { logo: LOGO_PATHS, name: name ?? "", size, bits: Array.from(data, (b) => (b ? "1" : "0")).join("") };
  return html`<h1>Sticker${name ? html` voor ${name}` : ""}</h1>
    <p class="muted">Een label voor een labelprinter zoals de DYMO MobileLabeler, met tape van 12 mm of breder. Plak het op de speler of achter op de tv.
      Wie de QR-code scant, komt op de pagina om een storing te melden of iets te vragen: <a href="${url}">bekijk die pagina</a>.</p>
    <div class="card"><label for="pw" style="margin-top:0">Wachtwoord van de speler</label>
      <input id="pw" type="text" value="${password ?? ""}" maxlength="63" autocomplete="off" autocapitalize="off" spellcheck="false" style="max-width:320px">
      <div class="help">${password
        ? "Doorgegeven door de speler."
        : html`De speler heeft het nog niet doorgegeven. Het installatiescript toonde het aan het eind; het staat ook in <code>speler-wachtwoord.txt</code> op de SD-kaart. Geen Raspberry Pi of mini-pc? Laat het leeg.`}</div>
      <p><img id="label" alt="Voorbeeld van het label" style="display:block;max-width:100%;height:auto;max-height:150px;border:1px solid var(--line);border-radius:6px"></p>
      <p class="row" style="margin-bottom:0"><a id="save" class="btn" download="dialoop-sticker.png">Afbeelding opslaan</a><button id="share" class="secondary" type="button" hidden>Delen of bewaren in foto's</button><a href="${back}">Terug</a></p></div>
    <div class="card"><strong>Afdrukken met de DYMO-app</strong><ol style="margin:8px 0 0;padding-left:20px">
      <li>Open deze pagina op je telefoon en bewaar de afbeelding bij je foto's.</li>
      <li>Kies in de app DYMO Connect de breedte van je tape en voeg de afbeelding toe aan een leeg label.</li>
      <li>Maak de afbeelding zo hoog als het label toelaat en druk af.</li>
      <li>Scan de QR-code even voordat je het label opplakt.</li></ol></div>
    <script type="application/json" id="label-data">${raw(JSON.stringify(label).replaceAll("<", "\\u003c"))}</script>
    <script>${raw(labelScript)}</script>`;
}
