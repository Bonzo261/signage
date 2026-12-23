import { createReadStream, createWriteStream } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { BACKUP_NAME, backupSettings, openTarget, createBackupFile, saveBackupSettings, targetOf, tmpDir, type BackupSettings } from "../backup.js";
import { makeTarget, testTarget, webdavBase } from "../backup-targets.js";
import { readRestoreJob, requestRestore, type RestoreJob } from "../backup-restore.js";
import { config } from "../config.js";
import type { Db } from "../db.js";
import { createOrgBackup, restoreOrgBackup } from "../org-backup.js";
import { html, raw } from "../views.js";
import { go, send } from "./common.js";

/**
 * Backups. Platformbeheer > Backups: automatisch een volledige backup (database + media) naar
 * externe opslag, of er nu een maken of downloaden. Instellingen > Backup: de beheerder van een
 * organisatie downloadt de eigen omgeving of zet die terug.
 */

const SCHEDULES: Record<BackupSettings["schedule"], string> = {
  uit: "Uit",
  dagelijks: "Elke dag",
  wekelijks: "Elke week (zondag)",
};
const TARGETS: Record<string, string> = {
  "": "Kies...",
  s3: "S3-compatibele opslag (Amazon S3, Backblaze B2, Wasabi, Hetzner, Scaleway, MinIO)",
  webdav: "WebDAV (Stack, Nextcloud, ownCloud, Synology/QNAP-NAS)",
  sftp: "SFTP (een server of NAS met SSH)",
  map: "Map op de server (bijvoorbeeld een gekoppelde netwerkschijf)",
};

/** Laat alleen de velden van de gekozen opslag zien. */
const TARGET_SCRIPT = `(() => {
  const sel = document.getElementById("bt");
  const update = () => { for (const el of document.querySelectorAll("[data-target]")) el.hidden = el.dataset.target !== sel.value; };
  sel.addEventListener("change", update);
  update();
})();`;

const fmtSize = (n: number | string | null) => {
  const b = Number(n ?? 0);
  return b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : b >= 1e6 ? `${(b / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1e3))} kB`;
};
const fmtTime = (d: Date | null) =>
  d ? new Date(d).toLocaleString("nl-NL", { timeZone: config.timezone, day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "";

function restoreStatus(job: RestoreJob) {
  const name = job.source.name;
  if (job.status === "wachtrij" || job.status === "bezig")
    return html`<div class="card"><p><span class="badge">bezig</span> <strong>${name}</strong> wordt teruggezet${job.step ? html`: ${job.step}…` : "."}</p>
      <p class="muted">Dit kan een paar minuten duren. De schermen blijven intussen hun huidige dia's tonen.</p></div>`;
  if (job.status === "klaar")
    return html`<div class="card"><p><span class="badge ok">teruggezet</span> ${name} is op ${fmtTime(new Date(job.finishedAt!))} teruggezet.
      De dia's worden nu opnieuw gemaakt.</p>${job.safety ? html`<p class="muted">De stand van daarvoor staat in ${job.safety}.</p>` : ""}</div>`;
  return html`<div class="card"><p><span class="badge warn">mislukt</span> Terugzetten van ${name} is mislukt: ${job.error ?? ""}</p>
    ${job.safety ? html`<p class="muted">De stand van daarvoor staat in ${job.safety}.</p>` : html`<p class="muted">Er is niets veranderd.</p>`}</div>`;
}

/** Stuurt een bestand als download en ruimt het daarna op. */
function download(reply: FastifyReply, file: string, name: string, cleanup: string[] = [file]) {
  const stream = createReadStream(file);
  const done = () => Promise.all(cleanup.map((f) => fs.rm(f, { recursive: true, force: true }))).catch(() => {});
  stream.on("close", done);
  stream.on("error", done);
  return reply.header("content-disposition", `attachment; filename="${name}"`).type("application/octet-stream").send(stream);
}

export async function backupRoutes(app: FastifyInstance, { db }: { db: Db }) {
  // ---------- Platform ----------

  async function platformPage() {
    const s = await backupSettings(db);
    const target = targetOf(s);
    const { rows: history } = await db.query("SELECT * FROM backups ORDER BY created_at DESC LIMIT 20");
    const lastOk = history.find((b) => b.status === "klaar");
    const running = history.some((b) => b.status === "wachtrij" || b.status === "bezig");
    const secret = (has: string) => (has ? "Laat leeg om het huidige te houden" : "");
    const hours = Array.from({ length: 24 }, (_, h) => h);
    const badge: Record<string, string> = { klaar: "ok", mislukt: "warn", bezig: "", wachtrij: "" };
    const job = await readRestoreJob();
    // Backups op de opslag, nieuwste eerst, om terug te zetten.
    let stored: string[] = [];
    let listError = "";
    if (target) {
      try {
        stored = (await openTarget(db, target).list()).filter((n) => BACKUP_NAME.test(n)).sort().reverse().slice(0, 30);
      } catch (err) {
        listError = (err as Error).message;
      }
    }
    return html`<h1>Backups</h1>
      ${job ? restoreStatus(job) : ""}
      <p class="muted">Een volledige backup bevat de hele database (organisaties, gebruikers, presentaties, dia's, spelers, facturen en instellingen)
        en alle geüploade foto's, video's en lettertypen. De clips voor de schermen zitten er niet in: die maakt de server na het terugzetten opnieuw.
        Hoe je een backup terugzet, staat in de <a href="/handleiding#backups">handleiding</a>.</p>

      <div class="card">
        ${s.schedule !== "uit" && target
          ? html`<p><span class="badge ok">aan</span> ${SCHEDULES[s.schedule]} om ${String(s.hour)}:00 naar ${makeTarget(target).describe()}. De nieuwste ${String(s.keep)} blijven bewaard.</p>`
          : html`<p><span class="badge warn">uit</span> ${target ? "Er gaan nog geen automatische backups naar de opslag: kies hieronder hoe vaak." : "Stel hieronder de externe opslag in om automatisch backups te maken."}</p>`}
        <p>${lastOk ? html`Laatste geslaagde backup: <strong>${fmtTime(lastOk.finished_at)}</strong> (${fmtSize(lastOk.size_bytes)}).` : "Er is nog geen backup gemaakt."}</p>
        <div class="row">
          <form class="inline" method="post" action="/platform/backups/nu"><button type="submit" ${!target || running ? raw("disabled") : ""}>Nu een backup maken</button></form>
          <form class="inline" method="post" action="/platform/backups/download"><button class="secondary" type="submit">Backup downloaden</button></form>
        </div>
        <div class="help">"Nu een backup maken" zet hem op de externe opslag (dat gebeurt op de achtergrond; ververs deze pagina om te zien of hij klaar is).
          "Backup downloaden" maakt er een en downloadt hem naar deze computer; bij veel video's kan dat even duren.</div>
      </div>

      <h2 id="instellingen">Instellingen</h2>
      <form class="card" method="post" action="/platform/backups">
        <div class="row">
          <div><label for="bs">Automatische backup</label><select id="bs" name="schedule" style="width:auto">${Object.entries(SCHEDULES).map(
            ([v, l]) => html`<option value="${v}" ${v === s.schedule ? raw("selected") : ""}>${l}</option>`,
          )}</select></div>
          <div><label for="bh">Om</label><select id="bh" name="hour" style="width:auto">${hours.map(
            (h) => html`<option value="${String(h)}" ${h === s.hour ? raw("selected") : ""}>${String(h).padStart(2, "0")}:00</option>`,
          )}</select></div>
          <div><label for="bk">Bewaar de nieuwste</label><input id="bk" type="number" name="keep" min="1" max="365" value="${String(s.keep)}" style="width:110px"></div>
        </div>
        <div class="help">Nederlandse tijd. Kies een rustig moment, bijvoorbeeld 's nachts. Oudere backups op de opslag worden verwijderd; alleen bestanden die ${"dialoop-backup-..."} heten.</div>

        <label for="bt">Externe opslag</label><select id="bt" name="target">${Object.entries(TARGETS).map(
          ([v, l]) => html`<option value="${v}" ${v === s.target ? raw("selected") : ""}>${l}</option>`,
        )}</select>

        <div data-target="s3">
          <div class="row"><div class="grow"><label for="se">Endpoint</label><input id="se" type="text" name="s3_endpoint" value="${s.s3.endpoint}" placeholder="s3.eu-central-003.backblazeb2.com"></div>
            <div><label for="sr">Regio</label><input id="sr" type="text" name="s3_region" value="${s.s3.region}" placeholder="eu-central-003" style="width:160px"></div></div>
          <div class="row"><div class="grow"><label for="sb">Bucket</label><input id="sb" type="text" name="s3_bucket" value="${s.s3.bucket}"></div>
            <div class="grow"><label for="sp">Map in de bucket</label><input id="sp" type="text" name="s3_prefix" value="${s.s3.prefix}" placeholder="dialoop"></div></div>
          <div class="row"><div class="grow"><label for="sa">Access key</label><input id="sa" type="text" name="s3_accessKey" value="${s.s3.accessKey}" autocomplete="off"></div>
            <div class="grow"><label for="sk">Secret key</label><input id="sk" type="password" name="s3_secretKey" value="" autocomplete="new-password" placeholder="${secret(s.s3.secretKey)}"></div></div>
          <div class="help">Maak bij je aanbieder een aparte bucket en een sleutel die alleen in die bucket mag schrijven, lezen en verwijderen.
            Voor Amazon S3: endpoint s3.eu-central-1.amazonaws.com en regio eu-central-1.</div>
        </div>
        <div data-target="webdav">
          <label for="wu">Adres van de map</label><input id="wu" type="text" name="webdav_url" value="${s.webdav.url}" placeholder="https://cloud.voorbeeld.nl/remote.php/dav/files/gebruiker/Backups/">
          <div class="row"><div class="grow"><label for="wn">Gebruikersnaam</label><input id="wn" type="text" name="webdav_user" value="${s.webdav.user}" autocomplete="off"></div>
            <div class="grow"><label for="wp">Wachtwoord</label><input id="wp" type="password" name="webdav_pass" value="" autocomplete="new-password" placeholder="${secret(s.webdav.pass)}"></div></div>
          <div class="help">Stack (TransIP): https://jouwnaam.stackstorage.com/remote.php/webdav/Backups/ met je Stack-gebruikersnaam en -wachtwoord.
            Vul je het adres uit de browser in (zoals https://jouwnaam.stackstorage.com/files/Backups), dan maakt de server er zelf het WebDAV-adres van. Zonder map komen de backups in een map Dialoop-backups.
            Nextcloud: maak een app-wachtwoord aan (Instellingen > Beveiliging) en gebruik dat hier.</div>
        </div>
        <div data-target="sftp">
          <div class="row"><div class="grow"><label for="fh">Server</label><input id="fh" type="text" name="sftp_host" value="${s.sftp.host}" placeholder="nas.voorbeeld.nl"></div>
            <div><label for="fo">Poort</label><input id="fo" type="number" name="sftp_port" min="1" max="65535" value="${String(s.sftp.port || 22)}" style="width:110px"></div></div>
          <div class="row"><div class="grow"><label for="fu">Gebruikersnaam</label><input id="fu" type="text" name="sftp_user" value="${s.sftp.user}" autocomplete="off"></div>
            <div class="grow"><label for="fw">Wachtwoord</label><input id="fw" type="password" name="sftp_pass" value="" autocomplete="new-password" placeholder="${secret(s.sftp.pass)}"></div></div>
          <label for="fk">Of een privésleutel (OpenSSH-formaat, zonder wachtwoordzin)</label>
          <textarea id="fk" name="sftp_key" rows="3" placeholder="${s.sftp.privateKey ? "Laat leeg om de huidige sleutel te houden" : "-----BEGIN OPENSSH PRIVATE KEY-----"}"></textarea>
          <label for="fp">Map</label><input id="fp" type="text" name="sftp_path" value="${s.sftp.path}" placeholder="/backups/dialoop">
          <div class="help">Een pad dat met / begint, of een map in je thuismap (zoals backups/dialoop). Leeg = de map Dialoop-backups in je thuismap. Bestaat hij niet, dan maakt de server hem aan.
            ${s.sftp.hostKey
              ? html`Vingerafdruk van de server: <span class="code">${s.sftp.hostKey}</span>. Een server met een andere sleutel wordt geweigerd.
                <label><input type="checkbox" name="sftp_forget_key" value="1"> Vingerafdruk vergeten (alleen als je de server bewust hebt vervangen)</label>`
              : "Bij de eerste verbinding onthoudt de server de vingerafdruk van de SFTP-server."}</div>
        </div>
        <div data-target="map">
          <label for="mp">Map</label><input id="mp" type="text" name="map_path" value="${s.map.path}" placeholder="/backups">
          <div class="help">Een volledig pad in de server-container. Koppel de map in docker-compose.yml (bijvoorbeeld <span class="code">- /mnt/nas/dialoop:/backups</span> bij server en worker),
            anders staat de backup op dezelfde schijf als de server en helpt hij niet als die kapotgaat.</div>
        </div>

        <label for="bw">Wachtwoord om de backup te versleutelen</label>
        <input id="bw" type="password" name="password" value="" autocomplete="new-password" placeholder="${s.password ? "Laat leeg om het huidige te houden" : "Leeg = niet versleutelen"}">
        <div class="help">Aangeraden: de backup bevat ook e-mailadressen en instellingen van alle organisaties. Bewaar dit wachtwoord ook ergens anders,
          zonder wachtwoord is de backup niet terug te zetten. ${s.password ? html`<label><input type="checkbox" name="password_clear" value="1"> Niet meer versleutelen</label>` : ""}</div>

        <label><input type="checkbox" name="notify" value="1" ${s.notify ? raw("checked") : ""}> Mail de platformbeheerders als een automatische backup mislukt</label>
        <p class="row"><button type="submit">Opslaan</button><button class="secondary" type="submit" formaction="/platform/backups/test">Opslaan en verbinding testen</button></p>
        <script>${raw(TARGET_SCRIPT)}</script>
      </form>

      <h2 id="terugzetten">Terugzetten</h2>
      <div class="card">
        <p>Terugzetten vervangt <strong>alles</strong> op dit platform door de inhoud van de backup: alle organisaties, gebruikers,
          presentaties, spelers, facturen, instellingen en media. De server maakt eerst een backup van de huidige stand. Daarna moet je
          misschien opnieuw inloggen. De spelers blijven gekoppeld als ze in de backup voorkomen.</p>
        ${target
          ? listError
            ? html`<p><span class="badge warn">fout</span> De backups op de opslag konden niet worden opgehaald: ${listError}</p>`
            : stored.length
              ? html`<table style="width:100%;border-collapse:collapse">${stored.map(
                  (n) => html`<tr style="border-top:1px solid #e3e8ee"><td style="word-break:break-all">${n}${n.endsWith(".enc") ? " 🔒" : ""}</td>
                    <td style="text-align:right"><a href="/platform/backups/terugzetten?naam=${encodeURIComponent(n)}">Terugzetten…</a></td></tr>`,
                )}</table>`
              : html`<p class="muted">Er staan nog geen backups op ${makeTarget(target).describe()}.</p>`
          : html`<p class="muted">Stel een externe opslag in om daar een backup uit te kiezen, of upload hieronder een backupbestand.</p>`}
      </div>
      <form class="card" method="post" action="/platform/backups/terugzetten/upload" enctype="multipart/form-data">
        <strong>Een backupbestand uploaden en terugzetten</strong>
        <label for="ru-pw">Wachtwoord (als de backup versleuteld is)</label><input id="ru-pw" type="password" name="password" autocomplete="off">
        <label for="ru-ok">Typ TERUGZETTEN om te bevestigen</label><input id="ru-ok" type="text" name="bevestig" autocomplete="off" required>
        <label for="ru-f">Backupbestand (dialoop-backup-….tar.gz of .tar.gz.enc)</label><input id="ru-f" type="file" name="file" required>
        <p><button class="danger" type="submit">Uploaden en alles terugzetten</button></p></form>

      <h2>Laatste backups</h2>
      ${history.length
        ? html`<table class="card" style="width:100%;border-collapse:collapse">
            <tr style="text-align:left"><th>Gestart</th><th>Hoe</th><th>Status</th><th>Bestand</th><th>Grootte</th><th>Opslag</th></tr>
            ${history.map(
              (b) => html`<tr style="border-top:1px solid #e3e8ee"><td>${fmtTime(b.started_at ?? b.created_at)}</td><td>${b.trigger === "auto" ? "Automatisch" : "Handmatig"}</td>
                <td><span class="badge ${badge[b.status] ?? ""}">${b.status}</span>${b.error ? html`<div class="muted">${b.error}</div>` : ""}</td>
                <td style="word-break:break-all">${b.file_name ?? ""}${b.encrypted ? " 🔒" : ""}</td><td>${b.size_bytes ? fmtSize(b.size_bytes) : ""}</td><td>${b.target ?? ""}</td></tr>`,
            )}
          </table>`
        : html`<p class="muted">Nog geen backups.</p>`}`;
  }

  app.get("/platform/backups", async (req, reply) => {
    const job = await readRestoreJob();
    const busy = job && (job.status === "wachtrij" || job.status === "bezig");
    return send(reply, req, "Platformbeheer", await platformPage(), busy ? 5 : undefined);
  });

  app.get("/platform/backups/terugzetten", async (req, reply) => {
    const naam = String((req.query as Record<string, unknown>).naam ?? "");
    if (!BACKUP_NAME.test(naam)) return back("Onbekende backup.", "#terugzetten")(reply);
    const when = naam.replace(/^dialoop-backup-(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})Z.*$/, "$1T$2:$3:$4Z");
    return send(
      reply,
      req,
      "Platformbeheer",
      html`<h1>Backup terugzetten</h1>
        <form class="card" method="post" action="/platform/backups/terugzetten">
          <p>Je zet <strong>${naam}</strong> terug, de backup van <strong>${fmtTime(new Date(when))}</strong>.</p>
          <p>Alles wat er nu op het platform staat, wordt vervangen door de stand van toen: organisaties, gebruikers, presentaties, spelers,
            facturen, instellingen en media. Wat er sindsdien is veranderd, is daarna weg. De server maakt eerst een backup van de huidige stand,
            zodat je terug kunt. Daarna moet je misschien opnieuw inloggen.</p>
          <input type="hidden" name="naam" value="${naam}">
          ${naam.endsWith(".enc") ? html`<label for="rp">Wachtwoord van de backup</label><input id="rp" type="password" name="password" autocomplete="off" required>` : ""}
          <label for="rb">Typ TERUGZETTEN om te bevestigen</label><input id="rb" type="text" name="bevestig" autocomplete="off" required>
          <p class="row"><button class="danger" type="submit">Alles terugzetten</button><a href="/platform/backups#terugzetten">Annuleren</a></p></form>`,
    );
  });

  const confirmed = (v: unknown) => String(v ?? "").trim().toUpperCase() === "TERUGZETTEN";

  app.post("/platform/backups/terugzetten", async (req, reply) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const naam = String(b.naam ?? "");
    if (!BACKUP_NAME.test(naam)) return back("Onbekende backup.", "#terugzetten")(reply);
    if (!confirmed(b.bevestig)) return go(reply, `/platform/backups/terugzetten?naam=${encodeURIComponent(naam)}`, "Typ TERUGZETTEN om te bevestigen.");
    if (!targetOf(await backupSettings(db))) return back("Er is geen externe opslag ingesteld.", "#terugzetten")(reply);
    const err = await requestRestore({ kind: "opslag", name: naam }, String(b.password ?? ""), req.user!.email);
    return back(err ?? "Het terugzetten is begonnen. Deze pagina ververst vanzelf.")(reply);
  });

  app.post("/platform/backups/terugzetten/upload", async (req, reply) => {
    const dir = tmpDir();
    await fs.mkdir(dir, { recursive: true });
    const file = path.join(dir, `upload-volledig-${Date.now()}`);
    const fields: Record<string, string> = {};
    let name = "";
    try {
      for await (const part of req.parts({ limits: { fileSize: 50 * 1024 * 1024 * 1024, files: 1 } })) {
        if (part.type === "file") {
          // Eerst bevestigen; anders het bestand niet eens opslaan.
          if (!confirmed(fields.bevestig)) {
            part.file.resume();
            continue;
          }
          name = part.filename;
          await pipeline(part.file, createWriteStream(file));
        } else fields[part.fieldname] = String(part.value ?? "");
      }
    } catch (err) {
      await fs.rm(file, { force: true });
      return back(`Uploaden mislukt: ${(err as Error).message}`, "#terugzetten")(reply);
    }
    if (!confirmed(fields.bevestig)) {
      await fs.rm(file, { force: true });
      return back("Typ TERUGZETTEN om te bevestigen.", "#terugzetten")(reply);
    }
    if (!name) return back("Kies een backupbestand.", "#terugzetten")(reply);
    const err = await requestRestore({ kind: "upload", name: name.slice(0, 200), file }, fields.password ?? "", req.user!.email);
    if (err) await fs.rm(file, { force: true });
    return back(err ?? "Het terugzetten is begonnen. Deze pagina ververst vanzelf.")(reply);
  });

  const back = (msg: string, anchor = "") => (reply: FastifyReply) => go(reply, `/platform/backups${anchor}`, msg);

  /** Leest het formulier; lege geheimen houden hun huidige waarde. */
  async function readForm(body: unknown): Promise<BackupSettings | string> {
    const f = z.string().trim().max(500).default("");
    const parsed = z
      .object({
        schedule: z.enum(["uit", "dagelijks", "wekelijks"]).default("uit"),
        hour: z.coerce.number().int().min(0).max(23).default(3),
        keep: z.coerce.number().int().min(1).max(365).default(14),
        target: z.enum(["", "s3", "webdav", "sftp", "map"]).default(""),
        sftp_host: f,
        sftp_port: z.coerce.number().int().min(1).max(65535).default(22),
        sftp_user: f,
        sftp_pass: z.string().max(500).default(""),
        sftp_key: z.string().max(20000).default(""),
        sftp_path: f,
        sftp_forget_key: z.string().optional(),
        s3_endpoint: f,
        s3_region: f,
        s3_bucket: f,
        s3_prefix: f,
        s3_accessKey: f,
        s3_secretKey: z.string().max(500).default(""),
        webdav_url: f,
        webdav_user: f,
        webdav_pass: z.string().max(500).default(""),
        map_path: f,
        password: z.string().max(500).default(""),
        password_clear: z.string().optional(),
        notify: z.string().optional(),
      })
      .safeParse(body ?? {});
    if (!parsed.success) return "Controleer de velden: het uur, het aantal en de keuzes.";
    const b = parsed.data;
    const prev = await backupSettings(db);
    const s: BackupSettings = {
      schedule: b.schedule,
      hour: b.hour,
      keep: b.keep,
      target: b.target,
      s3: {
        endpoint: b.s3_endpoint.replace(/\/+$/, ""),
        region: b.s3_region,
        bucket: b.s3_bucket,
        prefix: b.s3_prefix.replace(/^\/+|\/+$/g, ""),
        accessKey: b.s3_accessKey,
        secretKey: b.s3_secretKey || (b.s3_accessKey ? prev.s3.secretKey : ""),
      },
      webdav: { url: b.webdav_url, user: b.webdav_user, pass: b.webdav_pass || (b.webdav_user ? prev.webdav.pass : "") },
      sftp: {
        host: b.sftp_host.replace(/^sftp:\/\//i, "").replace(/\/.*$/, ""),
        port: b.sftp_port,
        user: b.sftp_user,
        pass: b.sftp_pass || (b.sftp_user ? prev.sftp.pass : ""),
        privateKey: b.sftp_key.trim() ? `${b.sftp_key.trim()}\n` : b.sftp_user ? prev.sftp.privateKey : "",
        path: b.sftp_path,
        // Andere server of bewust vergeten: bij de volgende verbinding opnieuw vastleggen.
        hostKey: b.sftp_forget_key || b.sftp_host !== prev.sftp.host || b.sftp_port !== prev.sftp.port ? "" : prev.sftp.hostKey,
      },
      map: { path: b.map_path },
      password: b.password_clear ? "" : b.password || prev.password,
      notify: b.notify === "1",
    };
    if (s.target === "s3") {
      if (!s.s3.endpoint || !s.s3.bucket || !s.s3.accessKey || !s.s3.secretKey) return "Vul bij S3 het endpoint, de bucket, de access key en de secret key in.";
      try {
        const u = new URL(s.s3.endpoint.includes("://") ? s.s3.endpoint : `https://${s.s3.endpoint}`);
        if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error();
      } catch {
        return "Het S3-endpoint is geen geldig adres.";
      }
      if (!/^[a-z0-9][a-z0-9.\-_]{1,254}$/i.test(s.s3.bucket)) return "De naam van de bucket is ongeldig.";
    }
    if (s.target === "webdav") {
      try {
        const u = webdavBase(s.webdav.url);
        if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error();
      } catch {
        return "Vul bij WebDAV het volledige adres van de map in, beginnend met https://.";
      }
    }
    if (s.target === "sftp") {
      if (!/^[a-z0-9.\-:\[\]]+$/i.test(s.sftp.host)) return "Vul bij SFTP de naam of het IP-adres van de server in, zoals nas.voorbeeld.nl.";
      if (!s.sftp.user || !(s.sftp.pass || s.sftp.privateKey)) return "Vul bij SFTP de gebruikersnaam en een wachtwoord of privésleutel in.";
      if (s.sftp.privateKey && !/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(s.sftp.privateKey)) return "De privésleutel moet beginnen met -----BEGIN ... PRIVATE KEY-----.";
    }
    if (s.target === "map" && !path.isAbsolute(s.map.path)) return "Vul bij Map een volledig pad in, zoals /backups.";
    if (s.schedule !== "uit" && !s.target) return "Kies een externe opslag voor de automatische backup.";
    return s;
  }

  app.post("/platform/backups", async (req, reply) => {
    const s = await readForm(req.body);
    if (typeof s === "string") return back(s, "#instellingen")(reply);
    await saveBackupSettings(db, s);
    return back(s.schedule === "uit" ? "Opgeslagen. Automatische backups staan uit." : "Opgeslagen.")(reply);
  });

  app.post("/platform/backups/test", async (req, reply) => {
    const s = await readForm(req.body);
    if (typeof s === "string") return back(s, "#instellingen")(reply);
    await saveBackupSettings(db, s);
    const target = targetOf(s);
    if (!target) return back("Opgeslagen. Kies en vul eerst een externe opslag in om de verbinding te testen.", "#instellingen")(reply);
    try {
      await testTarget(target, tmpDir(), {
        onHostKey: async (fp) => {
          const cur = await backupSettings(db);
          await saveBackupSettings(db, { ...cur, sftp: { ...cur.sftp, hostKey: fp } });
        },
      });
    } catch (err) {
      return back(`Opgeslagen, maar de verbinding werkt niet: ${(err as Error).message}`, "#instellingen")(reply);
    }
    return back(`Opgeslagen. De verbinding werkt: een testbestand is geschreven, teruggevonden en weer verwijderd.`, "#instellingen")(reply);
  });

  app.post("/platform/backups/nu", async (req, reply) => {
    if (!targetOf(await backupSettings(db))) return back("Stel eerst een externe opslag in.", "#instellingen")(reply);
    const busy = await db.query("SELECT 1 FROM backups WHERE status IN ('wachtrij', 'bezig')");
    if (busy.rowCount) return back("Er loopt al een backup.")(reply);
    await db.query("INSERT INTO backups (trigger, requested_by) VALUES ('handmatig', $1)", [req.user!.email]);
    return back("De backup wordt nu gemaakt. Ververs deze pagina over een minuut om te zien of hij klaar is.")(reply);
  });

  app.post("/platform/backups/download", async (req, reply) => {
    const s = await backupSettings(db);
    await fs.mkdir(tmpDir(), { recursive: true });
    let made;
    try {
      made = await createBackupFile(tmpDir(), { password: s.password || undefined });
    } catch (err) {
      return back(`Backup maken mislukt: ${(err as Error).message}`)(reply);
    }
    return download(reply, made.file, made.name);
  });

  // ---------- Organisatie ----------

  app.get("/settings/backup", async (req, reply) => {
    const { rows } = await db.query(
      `SELECT (SELECT count(*)::int FROM presentations WHERE org_id = $1) AS presentations,
              (SELECT count(*)::int FROM slides WHERE org_id = $1) AS slides,
              (SELECT count(*)::int FROM media WHERE org_id = $1) AS media,
              (SELECT coalesce(sum(1), 0)::int FROM menu_items WHERE org_id = $1) AS menu_items`,
      [req.user!.orgId],
    );
    const c = rows[0];
    return send(
      reply,
      req,
      "Backup",
      html`<h1>Backup</h1>
        <p class="muted">Download een backup van ${req.user!.orgName ?? "je organisatie"}: alle presentaties met hun dia's, de huisstijl, de menukaart en alle media.
          Bewaar het bestand op een veilige plek. Gebruikers en spelers zitten er niet in.</p>
        <form class="card" method="post" action="/settings/backup/download">
          <p>Nu: ${String(c.presentations)} presentaties, ${String(c.slides)} dia's, ${String(c.media)} mediabestanden${c.menu_items ? `, ${c.menu_items} producten op de menukaart` : ""}.</p>
          <button type="submit">Backup downloaden</button>
          <div class="help">Met veel video's kan het bestand groot zijn en duurt het even voordat de download begint.</div></form>

        <h2>Terugzetten</h2>
        <form class="card" method="post" action="/settings/backup/restore" enctype="multipart/form-data">
          <label for="rf">Backupbestand (.tar.gz)</label><input id="rf" type="file" name="file" accept=".gz,application/gzip" required>
          <p class="help">De presentaties uit de backup komen erbij als nieuwe presentaties; wat er nu staat, blijft staan. Wijs ze daarna toe aan je schermen bij Spelers.</p>
          <label><input type="checkbox" name="brand" value="1"> Ook de huisstijl terugzetten (vervangt de huidige kleuren, het logo, de opmaak en de lettertypen)</label>
          <label><input type="checkbox" name="menu" value="1"> Ook de menukaart terugzetten (vervangt de huidige menukaart)</label>
          <p><button type="submit">Terugzetten</button></p></form>`,
    );
  });

  app.post("/settings/backup/download", async (req, reply) => {
    const dir = tmpDir();
    await fs.mkdir(dir, { recursive: true });
    let made;
    try {
      made = await createOrgBackup(db, req.user!.orgId, dir);
    } catch (err) {
      return go(reply, "/settings/backup", `Backup maken mislukt: ${(err as Error).message}`);
    }
    return download(reply, made.file, made.name);
  });

  app.post("/settings/backup/restore", async (req, reply) => {
    const dir = tmpDir();
    await fs.mkdir(dir, { recursive: true });
    const archive = path.join(dir, `upload-${Date.now()}-${Math.random().toString(16).slice(2)}.tar.gz`);
    const opts = { brand: false, menu: false };
    let gotFile = false;
    try {
      // Tot 2 GB: een backup met video's is groter dan een gewone upload.
      for await (const part of req.parts({ limits: { fileSize: 2 * 1024 * 1024 * 1024, files: 1 } })) {
        if (part.type === "file") {
          await pipeline(part.file, createWriteStream(archive));
          if (part.file.truncated) return go(reply, "/settings/backup", "Het bestand is te groot (maximaal 2 GB).");
          gotFile = true;
        } else if (part.fieldname === "brand" || part.fieldname === "menu") opts[part.fieldname] = part.value === "1";
      }
      if (!gotFile) return go(reply, "/settings/backup", "Kies een backupbestand.");
      const r = await restoreOrgBackup(db, req.user!.orgId, archive, opts);
      const extra = [opts.brand ? "de huisstijl" : "", opts.menu ? "de menukaart" : ""].filter(Boolean).join(" en ");
      const skipped = r.skipped.length ? ` Overgeslagen: ${r.skipped.slice(0, 5).join(", ")}${r.skipped.length > 5 ? ` en ${r.skipped.length - 5} meer` : ""}.` : "";
      return go(
        reply,
        "/presentations",
        `Teruggezet: ${r.presentations} presentaties met ${r.slides} dia's en ${r.media} mediabestanden${extra ? `, plus ${extra}` : ""}. De dia's worden nu gemaakt.${skipped}`,
      );
    } catch (err) {
      return go(reply, "/settings/backup", `Terugzetten mislukt: ${(err as Error).message}`);
    } finally {
      await fs.rm(archive, { force: true });
    }
  });
}

