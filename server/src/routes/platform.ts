import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { addMember, randomToken } from "../auth.js";
import { config } from "../config.js";
import type { Db } from "../db.js";
import { BRAND } from "../brand.js";
import { parseEmails, sendMail } from "../mail.js";
import { createOrganization } from "../orgs.js";
import {
  DEFAULT_PORT,
  PRICE_DEFAULTS,
  contactSettings,
  mailTransport,
  priceSettings,
  saveSetting,
  storedMailSettings,
  type SmtpSecurity,
} from "../settings.js";
import { branchPicker, html, raw } from "../views.js";
import { go, send, uuid } from "./common.js";

/**
 * Platformbeheer: voor wie het systeem aan meerdere organisaties aanbiedt. Alleen voor
 * e-mailadressen in PLATFORM_ADMINS. Toont alle organisaties, maakt nieuwe aan, zet
 * zelf aanmelden open of dicht, en beheert de instellingen (contact, prijs, mailserver).
 */

export async function signupOpen(db: Db): Promise<boolean> {
  const { rows } = await db.query("SELECT value FROM platform_settings WHERE key = 'signup_open'");
  return rows[0] ? rows[0].value === true : config.allowSignup;
}

export async function platformRoutes(app: FastifyInstance, { db }: { db: Db }) {
  app.addHook("preHandler", async (req, reply) => {
    const url = req.routeOptions.url ?? "";
    if ((url === "/platform" || url.startsWith("/platform/")) && !req.user?.platformAdmin) {
      return reply.code(404).send("Niet gevonden");
    }
  });

  async function page(created?: { org: string; email: string; password?: string }) {
    const { rows: orgs } = await db.query(`
      SELECT o.id, o.name, o.created_at,
             (SELECT count(*)::int FROM memberships m WHERE m.org_id = o.id) AS users,
             (SELECT count(*)::int FROM players p WHERE p.org_id = o.id) AS players,
             (SELECT count(*)::int FROM players p WHERE p.org_id = o.id AND p.last_seen_at > now() - interval '2 minutes') AS online,
             (SELECT count(*)::int FROM slides s WHERE s.org_id = o.id AND s.enabled) AS slides_on,
             (SELECT max(s.created_at) FROM sessions s JOIN memberships m ON m.user_id = s.user_id WHERE m.org_id = o.id) AS last_login
        FROM organizations o ORDER BY o.created_at DESC`);
    const open = await signupOpen(db);
    const fmt = (d: Date | null) => (d ? new Date(d).toLocaleDateString("nl-NL", { timeZone: config.timezone }) : "nooit");
    return html`<h1>Platformbeheer</h1>
      <p class="muted">Als platformbeheerder werk je in elke organisatie als beheerder, ook als je er geen lid van bent: kies hem bovenin of klik op Openen.
        Je hoeft dus niet zelf de beheerder van een organisatie te zijn; die voeg je toe bij Gebruikers.</p>
      ${created
        ? html`<div class="card"><strong>${created.org} is aangemaakt.</strong>
            ${created.password
              ? html`<p>Inloggen met ${created.email} en tijdelijk wachtwoord: <span class="code">${created.password}</span></p>
                <p class="muted">Dit wachtwoord wordt maar één keer getoond. Geef het door; de beheerder kan het wijzigen bij Account.</p>`
              : html`<p>${created.email} had al een account en is nu ook beheerder van deze organisatie. Inloggen gaat met het bestaande wachtwoord; bovenin kiest diegene de organisatie.</p>`}</div>`
        : ""}
      <form class="card row" method="post" action="/platform/signup">
        <div class="grow"><strong>Zelf aanmelden</strong> staat <span class="badge ${open ? "ok" : "warn"}">${open ? "open" : "dicht"}</span>
          <div class="muted">${open ? "Iedereen kan via /signup een organisatie aanmaken." : "Alleen jij maakt hier nieuwe organisaties aan."}</div></div>
        <input type="hidden" name="open" value="${open ? "0" : "1"}">
        <button type="submit" class="secondary">${open ? "Aanmelden sluiten" : "Aanmelden openzetten"}</button></form>
      <h2>Organisaties (${orgs.length})</h2>
      <table class="card" style="width:100%;border-collapse:collapse">
        <tr style="text-align:left"><th>Naam</th><th>Sinds</th><th>Gebruikers</th><th>Schermen</th><th>Dia's aan</th><th>Laatst ingelogd</th><th></th></tr>
        ${orgs.map(
          (o) => html`<tr style="border-top:1px solid #e3e8ee"><td>${o.name}</td><td>${fmt(o.created_at)}</td><td>${o.users}</td>
            <td>${o.online} van ${o.players} online</td><td>${o.slides_on}</td><td>${fmt(o.last_login)}</td>
            <td class="row" style="gap:8px"><a href="/platform/orgs/${o.id}">Gebruikers</a><a href="/platform/orgs/${o.id}/facturatie">Facturatie</a>
              <form class="inline" method="post" action="/switch-org"><input type="hidden" name="org_id" value="${o.id}"><button class="secondary" type="submit">Openen</button></form></td></tr>`,
        )}
      </table>
      <h2>Organisatie aanmaken</h2>
      <form class="card" method="post" action="/platform/orgs">
        <div class="row"><div class="grow"><label for="po">Naam van de organisatie</label><input id="po" type="text" name="orgName" required></div>
          <div class="grow"><label for="pn">Naam beheerder</label><input id="pn" type="text" name="userName" required></div>
          <div class="grow"><label for="pe">E-mailadres beheerder</label><input id="pe" type="email" name="email" required></div></div>
        <label>Branche</label>
        <div class="help">De organisatie krijgt een presentatie met voorbeelddia's (uit) en een huisstijl die bij de branche past.</div>
        ${branchPicker()}
        <div class="help">De beheerder krijgt een tijdelijk wachtwoord. Heeft het e-mailadres al een account, dan wordt dat account gekoppeld en blijft het wachtwoord hetzelfde.</div>
        <p><button type="submit">Aanmaken</button></p></form>`;
  }

  app.get("/platform", async (req, reply) => send(reply, req, "Platformbeheer", await page()));

  app.post("/platform/signup", async (req, reply) => {
    const open = (req.body as Record<string, string>)?.open === "1";
    await db.query(
      `INSERT INTO platform_settings (key, value) VALUES ('signup_open', $1::jsonb)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
      [JSON.stringify(open)],
    );
    return go(reply, "/platform", open ? "Aanmelden staat open." : "Aanmelden is gesloten.");
  });

  app.post("/platform/orgs", async (req, reply) => {
    const body = z
      .object({ orgName: z.string().trim().min(2).max(100), userName: z.string().trim().min(1).max(100), email: z.string().trim().email().max(200), branch: z.string().max(40).optional() })
      .safeParse(req.body);
    if (!body.success) return go(reply, "/platform", "Controleer de naam en het e-mailadres.");
    const password = randomToken(9);
    // Bestaat het e-mailadres al, dan wordt dat account beheerder van de nieuwe organisatie (geen nieuw wachtwoord).
    const { linked } = await createOrganization(db, { ...body.data, password, linkExisting: true });
    return send(reply, req, "Platformbeheer", await page({ org: body.data.orgName, email: body.data.email.toLowerCase(), password: linked ? undefined : password }));
  });

  const ROLES = { editor: "Redacteur", admin: "Beheerder" } as const;

  async function orgPage(orgId: string, created?: { email: string; role: keyof typeof ROLES; password?: string }) {
    const { rows: orgs } = await db.query("SELECT id, name FROM organizations WHERE id = $1", [orgId]);
    const org = orgs[0];
    if (!org) return null;
    const { rows: users } = await db.query(
      `SELECT u.name, u.email, m.role,
              (SELECT string_agg(o2.name, ', ' ORDER BY o2.name) FROM memberships m2 JOIN organizations o2 ON o2.id = m2.org_id
                WHERE m2.user_id = u.id AND m2.org_id <> m.org_id) AS other_orgs
         FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.org_id = $1 ORDER BY u.name`,
      [orgId],
    );
    return html`<p><a href="/platform">&larr; Platformbeheer</a></p>
      <h1>${org.name}: gebruikers</h1>
      ${created?.password
        ? html`<div class="card"><strong>${ROLES[created.role]} aangemaakt: ${created.email}</strong>
            <p>Tijdelijk wachtwoord: <span class="code">${created.password}</span></p>
            <p class="muted">Dit wachtwoord wordt maar één keer getoond. Na het inloggen kan deze persoon het wijzigen bij Account.</p></div>`
        : created
        ? html`<div class="card"><strong>${created.email} is als ${ROLES[created.role].toLowerCase()} toegevoegd aan ${org.name}.</strong>
            <p class="muted">Deze persoon had al een account en logt in met het eigen wachtwoord. Bovenin kiest die tussen de organisaties.</p></div>`
        : ""}
      <p class="muted">Een gebruiker ziet alleen de dia's, media en schermen van de organisaties waar die bij hoort, en wisselt daartussen bovenin.
        Een <strong>redacteur</strong> kan dia's en media aanpassen; een <strong>beheerder</strong> ook spelers, huisstijl en gebruikers.</p>
      ${users.map(
        (u) => html`<div class="card row"><div class="grow"><strong>${u.name}</strong> <span class="muted">${u.email}</span>
            ${u.other_orgs ? html`<div class="muted">Ook bij: ${u.other_orgs}</div>` : ""}</div>
          <span class="badge">${ROLES[u.role as keyof typeof ROLES] ?? u.role}</span></div>`,
      )}
      <h2>Gebruiker toevoegen aan ${org.name}</h2>
      <form class="card" method="post" action="/platform/orgs/${org.id}/users">
        <div class="row"><div class="grow"><label for="un">Naam</label><input id="un" type="text" name="name" required></div>
          <div class="grow"><label for="ue">E-mailadres</label><input id="ue" type="email" name="email" required></div>
          <div><label for="ur">Rol</label><select id="ur" name="role" style="width:auto">${Object.entries(ROLES).map(
            ([v, l]) => html`<option value="${v}" ${v === "editor" ? raw("selected") : ""}>${l}</option>`,
          )}</select></div></div>
        <div class="help">Bestaat het e-mailadres al, dan krijgt dat account deze organisatie erbij.</div>
        <p><button type="submit">Toevoegen</button></p></form>`;
  }

  app.get<{ Params: { id: string } }>("/platform/orgs/:id", async (req, reply) => {
    if (!uuid.safeParse(req.params.id).success) return reply.code(404).send("Niet gevonden");
    const body = await orgPage(req.params.id);
    if (!body) return reply.code(404).send("Niet gevonden");
    return send(reply, req, "Platformbeheer", body);
  });

  app.post<{ Params: { id: string } }>("/platform/orgs/:id/users", async (req, reply) => {
    if (!uuid.safeParse(req.params.id).success) return reply.code(404).send("Niet gevonden");
    const orgId = req.params.id;
    const back = `/platform/orgs/${orgId}`;
    const { rowCount } = await db.query("SELECT 1 FROM organizations WHERE id = $1", [orgId]);
    if (!rowCount) return reply.code(404).send("Niet gevonden");
    const body = z
      .object({ name: z.string().trim().min(1).max(100), email: z.string().trim().email().max(200), role: z.enum(["admin", "editor"]) })
      .safeParse(req.body);
    if (!body.success) return go(reply, back, "Vul een naam en een geldig e-mailadres in.");
    const result = await addMember(db, { orgId, ...body.data });
    if (result.status === "already") return go(reply, back, "Deze persoon hoort al bij deze organisatie.");
    const created = { email: body.data.email.toLowerCase(), role: body.data.role, password: result.status === "created" ? result.password : undefined };
    // Geen redirect: het wachtwoord mag niet in een URL belanden.
    return send(reply, req, "Platformbeheer", (await orgPage(orgId, created))!);
  });

  // ---- Instellingen: contactgegevens en prijs op de homepage, mailserver voor meldingen ----

  const SECURITY: Record<SmtpSecurity, string> = {
    starttls: "STARTTLS (meestal poort 587)",
    ssl: "SSL/TLS (meestal poort 465)",
    none: "Geen versleuteling (poort 25, alleen intern)",
  };

  async function settingsPage() {
    const contact = await contactSettings(db);
    const price = await priceSettings(db);
    const mail = await storedMailSettings(db);
    const active = await mailTransport(db);
    const sec = mail?.security ?? "starttls";
    return html`<h1>Instellingen</h1>
      <p class="muted">Deze instellingen gelden voor het hele platform. Contactgegevens en prijs staan op de homepage
        (<a href="/?voorbeeld=1" target="_blank">bekijk de homepage</a>); de mailserver verstuurt de meldingen als een scherm offline gaat.</p>

      <h2 id="contact">Contactgegevens</h2>
      <form class="card" method="post" action="/platform/instellingen/contact">
        <div class="row"><div class="grow"><label for="ce">E-mailadres</label><input id="ce" type="email" name="email" value="${contact.email}" placeholder="info@voorbeeld.nl"></div>
          <div class="grow"><label for="cp">Telefoonnummer</label><input id="cp" type="tel" name="phone" value="${contact.phone}" placeholder="06 12345678"></div></div>
        <label for="ca">Adres of plaats</label><input id="ca" type="text" name="address" value="${contact.address}" placeholder="Straat 1, 1234 AB Plaats">
        <div class="help">Met een e-mailadres krijgt de homepage de knoppen "Vraag een demo aan" en "Contact". Telefoon en adres staan onderaan de homepage. Leeg = niet tonen.</div>
        <p><button type="submit">Opslaan</button></p></form>

      <h2 id="prijs">Prijs</h2>
      <form class="card" method="post" action="/platform/instellingen/prijs">
        <label for="pa">Prijs</label><input id="pa" type="text" name="amount" value="${price.amount}" placeholder="${PRICE_DEFAULTS.amount}" maxlength="80">
        <div class="help">Bijvoorbeeld "€ 15 per scherm per maand" of "Prijs op aanvraag".</div>
        <label for="pn">Toelichting</label><input id="pn" type="text" name="note" value="${price.note}" maxlength="300">
        <label for="pp">Wat zit erbij</label><textarea id="pp" name="points" rows="5">${price.points.join("\n")}</textarea>
        <div class="help">Eén punt per regel.</div>
        <p><button type="submit">Opslaan</button></p></form>

      <h2 id="mail">Mailserver</h2>
      <form class="card" method="post" action="/platform/instellingen/mail">
        ${active
          ? html`<p><span class="badge ok">ingesteld</span> ${active.source === "env"
              ? "Nu via SMTP_URL op de server. Vul je hieronder een mailserver in, dan gaat die voor."
              : "Meldingen worden verstuurd via deze mailserver."}</p>`
          : html`<p><span class="badge warn">niet ingesteld</span> Zonder mailserver worden er geen meldingen verstuurd.</p>`}
        <div class="row"><div class="grow"><label for="mh">Server</label><input id="mh" type="text" name="host" value="${mail?.host ?? ""}" placeholder="smtp.voorbeeld.nl"></div>
          <div><label for="ms">Beveiliging</label><select id="ms" name="security" style="width:auto">${Object.entries(SECURITY).map(
            ([v, l]) => html`<option value="${v}" ${v === sec ? raw("selected") : ""}>${l}</option>`,
          )}</select></div>
          <div><label for="mp">Poort</label><input id="mp" type="number" name="port" min="1" max="65535" value="${mail ? String(mail.port) : ""}" placeholder="${String(DEFAULT_PORT[sec])}" style="width:110px"></div></div>
        <div class="row"><div class="grow"><label for="mu">Gebruikersnaam</label><input id="mu" type="text" name="user" value="${mail?.user ?? ""}" autocomplete="off"></div>
          <div class="grow"><label for="mw">Wachtwoord</label><input id="mw" type="password" name="pass" value="" autocomplete="new-password" placeholder="${mail?.pass ? "Laat leeg om het huidige te houden" : ""}"></div></div>
        <label for="mf">Afzender</label><input id="mf" type="text" name="from" value="${mail?.from ?? ""}" placeholder="${BRAND.name} <meldingen@voorbeeld.nl>">
        <div class="help">Leeg = de gebruikersnaam. Laat je de server leeg, dan wordt de mailserver hier gewist.</div>
        <p class="row"><button type="submit">Opslaan</button>${active ? html`<button class="secondary" type="submit" formaction="/platform/instellingen/mail/test">Testmail naar mij sturen</button>` : ""}</p></form>`;
  }

  app.get("/platform/instellingen", async (req, reply) => send(reply, req, "Platformbeheer", await settingsPage()));

  const back = (anchor: string) => `/platform/instellingen#${anchor}`;
  const field = (max: number) => z.string().trim().max(max).default("");

  app.post("/platform/instellingen/contact", async (req, reply) => {
    const body = z.object({ email: field(200), phone: field(40), address: field(200) }).safeParse(req.body ?? {});
    if (!body.success) return go(reply, back("contact"), "Een van de velden is te lang.");
    const email = body.data.email.toLowerCase();
    if (email && !parseEmails(email).length) return go(reply, back("contact"), "Vul een geldig e-mailadres in.");
    await saveSetting(db, "contact", { ...body.data, email });
    return go(reply, back("contact"), "Contactgegevens opgeslagen.");
  });

  app.post("/platform/instellingen/prijs", async (req, reply) => {
    const body = z.object({ amount: field(80), note: field(300), points: field(2000) }).safeParse(req.body ?? {});
    if (!body.success) return go(reply, back("prijs"), "Een van de velden is te lang.");
    const points = body.data.points.split(/\r?\n/).map((p) => p.trim()).filter(Boolean).slice(0, 10);
    await saveSetting(db, "price", { amount: body.data.amount, note: body.data.note, points });
    return go(reply, back("prijs"), "Prijs opgeslagen.");
  });

  app.post("/platform/instellingen/mail", async (req, reply) => {
    const body = z
      .object({
        host: field(200).refine((h) => !/[\s/@:]/.test(h), "host"),
        port: z.string().trim().default(""),
        security: z.enum(["ssl", "starttls", "none"]).default("starttls"),
        user: field(200),
        pass: z.string().max(500).default(""),
        from: field(200),
      })
      .safeParse(req.body ?? {});
    if (!body.success) return go(reply, back("mail"), "Controleer de server: alleen de naam, zoals smtp.voorbeeld.nl.");
    const b = body.data;
    if (!b.host) {
      await db.query("DELETE FROM platform_settings WHERE key = 'mail'");
      return go(reply, back("mail"), "Mailserver gewist.");
    }
    const port = b.port ? Number(b.port) : DEFAULT_PORT[b.security];
    if (!Number.isInteger(port) || port < 1 || port > 65535) return go(reply, back("mail"), "Vul een geldige poort in.");
    // Leeg wachtwoord = het huidige houden (het wordt nooit teruggestuurd naar de browser).
    const previous = await storedMailSettings(db);
    const pass = b.pass || (b.user ? (previous?.pass ?? "") : "");
    await saveSetting(db, "mail", { host: b.host, port, security: b.security, user: b.user, pass, from: b.from });
    return go(reply, back("mail"), "Mailserver opgeslagen. Stuur een testmail om te zien of hij werkt.");
  });

  app.post("/platform/instellingen/mail/test", async (req, reply) => {
    const to = req.user!.email;
    try {
      await sendMail(db, [to], `Testmail van ${BRAND.name}`, `Deze mail laat zien dat de mailserver van ${BRAND.name} werkt.`);
    } catch (err) {
      return go(reply, back("mail"), `Versturen mislukt: ${(err as Error).message}`);
    }
    return go(reply, back("mail"), `Testmail verstuurd naar ${to}.`);
  });
}
