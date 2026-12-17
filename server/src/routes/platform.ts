import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { randomToken } from "../auth.js";
import { config } from "../config.js";
import type { Db } from "../db.js";
import { createOrganization } from "../orgs.js";
import { html } from "../views.js";
import { go, send } from "./common.js";

/**
 * Platformbeheer: voor wie het systeem aan meerdere organisaties aanbiedt. Alleen voor
 * e-mailadressen in PLATFORM_ADMINS. Toont alle organisaties, maakt nieuwe aan en zet
 * zelf aanmelden open of dicht.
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

  async function page(created?: { org: string; email: string; password: string }) {
    const { rows: orgs } = await db.query(`
      SELECT o.id, o.name, o.created_at,
             (SELECT count(*)::int FROM users u WHERE u.org_id = o.id) AS users,
             (SELECT count(*)::int FROM players p WHERE p.org_id = o.id) AS players,
             (SELECT count(*)::int FROM players p WHERE p.org_id = o.id AND p.last_seen_at > now() - interval '2 minutes') AS online,
             (SELECT count(*)::int FROM slides s WHERE s.org_id = o.id AND s.enabled) AS slides_on,
             (SELECT max(s.created_at) FROM sessions s JOIN users u ON u.id = s.user_id WHERE u.org_id = o.id) AS last_login
        FROM organizations o ORDER BY o.created_at DESC`);
    const open = await signupOpen(db);
    const fmt = (d: Date | null) => (d ? new Date(d).toLocaleDateString("nl-NL", { timeZone: config.timezone }) : "nooit");
    return html`<h1>Platformbeheer</h1>
      ${created
        ? html`<div class="card"><strong>${created.org} is aangemaakt.</strong>
            <p>Inloggen met ${created.email} en tijdelijk wachtwoord: <span class="code">${created.password}</span></p>
            <p class="muted">Dit wachtwoord wordt maar één keer getoond. Geef het door; de beheerder kan het wijzigen bij Account.</p></div>`
        : ""}
      <form class="card row" method="post" action="/platform/signup">
        <div class="grow"><strong>Zelf aanmelden</strong> staat <span class="badge ${open ? "ok" : "warn"}">${open ? "open" : "dicht"}</span>
          <div class="muted">${open ? "Iedereen kan via /signup een organisatie aanmaken." : "Alleen jij maakt hier nieuwe organisaties aan."}</div></div>
        <input type="hidden" name="open" value="${open ? "0" : "1"}">
        <button type="submit" class="secondary">${open ? "Aanmelden sluiten" : "Aanmelden openzetten"}</button></form>
      <h2>Organisaties (${orgs.length})</h2>
      <table class="card" style="width:100%;border-collapse:collapse">
        <tr style="text-align:left"><th>Naam</th><th>Sinds</th><th>Gebruikers</th><th>Schermen</th><th>Dia's aan</th><th>Laatst ingelogd</th></tr>
        ${orgs.map(
          (o) => html`<tr style="border-top:1px solid #e3e8ee"><td>${o.name}</td><td>${fmt(o.created_at)}</td><td>${o.users}</td>
            <td>${o.online} van ${o.players} online</td><td>${o.slides_on}</td><td>${fmt(o.last_login)}</td></tr>`,
        )}
      </table>
      <h2>Organisatie aanmaken</h2>
      <form class="card" method="post" action="/platform/orgs">
        <div class="row"><div class="grow"><label for="po">Naam van de organisatie</label><input id="po" type="text" name="orgName" required></div>
          <div class="grow"><label for="pn">Naam beheerder</label><input id="pn" type="text" name="userName" required></div>
          <div class="grow"><label for="pe">E-mailadres beheerder</label><input id="pe" type="email" name="email" required></div></div>
        <div class="help">De organisatie krijgt de vier basisdia's en de beheerder een tijdelijk wachtwoord.</div>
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
      .object({ orgName: z.string().trim().min(2).max(100), userName: z.string().trim().min(1).max(100), email: z.string().trim().email().max(200) })
      .safeParse(req.body);
    if (!body.success) return go(reply, "/platform", "Controleer de naam en het e-mailadres.");
    const exists = await db.query("SELECT 1 FROM users WHERE email = lower($1)", [body.data.email]);
    if (exists.rowCount) return go(reply, "/platform", "Er bestaat al een account met dit e-mailadres.");
    const password = randomToken(9);
    await createOrganization(db, { ...body.data, password });
    return send(reply, req, "Platformbeheer", await page({ org: body.data.orgName, email: body.data.email.toLowerCase(), password }));
  });
}

