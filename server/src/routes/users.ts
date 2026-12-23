import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { SESSION_COOKIE, addMember, hashPassword, sha256, verifyPassword } from "../auth.js";
import { waitText } from "../login-guard.js";
import type { Db } from "../db.js";
import { html, raw } from "../views.js";
import { go, send, uuid } from "./common.js";

const ROLES = { admin: "Beheerder", editor: "Redacteur" } as const;

/** Gebruikers van de eigen organisatie beheren (alleen beheerders) en je eigen wachtwoord wijzigen. */
export async function userRoutes(app: FastifyInstance, { db }: { db: Db }) {
  async function usersPage(orgId: string) {
    const { rows } = await db.query(
      "SELECT u.id, u.name, u.email, m.role FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.org_id = $1 ORDER BY u.name",
      [orgId],
    );
    return rows;
  }

  function renderUsers(
    users: Awaited<ReturnType<typeof usersPage>>,
    selfId: string,
    created?: { email: string; password: string } | { email: string; linked: true },
  ) {
    return html`<h1>Gebruikers</h1>
      ${created && "linked" in created
        ? html`<div class="card" style="border-color:#f5b301"><strong>${created.email} is toegevoegd</strong>
          <p class="muted">Deze persoon had al een account en logt in met het eigen wachtwoord. Bovenin kiest die tussen de organisaties.</p></div>`
        : created
        ? html`<div class="card" style="border-color:#f5b301"><strong>Account aangemaakt voor ${created.email}</strong>
          <p>Tijdelijk wachtwoord: <span class="code">${created.password}</span></p>
          <p class="muted">Geef dit wachtwoord persoonlijk door; het wordt maar één keer getoond. Laat de gebruiker het daarna wijzigen bij Account.</p></div>`
        : ""}
      <p class="muted">Een <strong>redacteur</strong> kan dia's en media aanpassen. Een <strong>beheerder</strong> kan daarnaast spelers, huisstijl en gebruikers beheren.
        Heeft iemand al een account bij een andere organisatie, vul dan hetzelfde e-mailadres in: die krijgt er deze organisatie bij.</p>
      ${users.map(
        (u) => html`<div class="card row"><div class="grow"><strong>${u.name}</strong> <span class="muted">${u.email}</span>${u.id === selfId ? html` <span class="badge">jij</span>` : ""}</div>
          <form class="inline row" method="post" action="/users/${u.id}/role"><select name="role" style="width:auto">${Object.entries(ROLES).map(
            ([v, l]) => html`<option value="${v}" ${u.role === v ? raw("selected") : ""}>${l}</option>`,
          )}</select><button class="secondary" type="submit">Opslaan</button></form>
          ${u.id === selfId ? "" : html`<form class="inline" method="post" action="/users/${u.id}/delete" onsubmit="return confirm('Gebruiker uit deze organisatie verwijderen?')"><button class="danger" type="submit">Verwijderen</button></form>`}
        </div>`,
      )}
      <h2>Gebruiker toevoegen</h2>
      <form class="card" method="post" action="/users">
        <div class="row"><div class="grow"><label for="n">Naam</label><input id="n" type="text" name="name" required></div>
          <div class="grow"><label for="e">E-mailadres</label><input id="e" type="email" name="email" required></div>
          <div><label for="r">Rol</label><select id="r" name="role" style="width:auto"><option value="editor">Redacteur</option><option value="admin">Beheerder</option></select></div></div>
        <p><button type="submit">Toevoegen</button></p></form>`;
  }

  app.get("/users", async (req, reply) => send(reply, req, "Gebruikers", renderUsers(await usersPage(req.user!.orgId), req.user!.id)));

  app.post("/users", async (req, reply) => {
    const body = z.object({ name: z.string().trim().min(1).max(100), email: z.string().trim().email(), role: z.enum(["admin", "editor"]) }).safeParse(req.body);
    if (!body.success) return go(reply, "/users", "Vul een naam en een geldig e-mailadres in.");
    const orgId = req.user!.orgId;
    const result = await addMember(db, { orgId, ...body.data });
    if (result.status === "already") return go(reply, "/users", "Deze persoon hoort al bij deze organisatie.");
    const email = body.data.email.toLowerCase();
    // Bewust geen redirect: het wachtwoord mag niet in een URL of de browsergeschiedenis belanden.
    return send(
      reply,
      req,
      "Gebruikers",
      renderUsers(await usersPage(orgId), req.user!.id, result.status === "created" ? { email, password: result.password } : { email, linked: true }),
    );
  });

  async function adminCount(orgId: string) {
    const { rows } = await db.query("SELECT count(*)::int AS n FROM memberships WHERE org_id = $1 AND role = 'admin'", [orgId]);
    return rows[0].n as number;
  }

  app.post<{ Params: { id: string } }>("/users/:id/role", async (req, reply) => {
    const role = z.enum(["admin", "editor"]).safeParse((req.body as Record<string, string>)?.role);
    if (!uuid.safeParse(req.params.id).success || !role.success) return go(reply, "/users", "Ongeldige rol.");
    const orgId = req.user!.orgId;
    const { rows } = await db.query("SELECT role FROM memberships WHERE user_id = $1 AND org_id = $2", [req.params.id, orgId]);
    if (!rows[0]) return reply.code(404).send("Niet gevonden");
    if (rows[0].role === "admin" && role.data === "editor" && (await adminCount(orgId)) <= 1)
      return go(reply, "/users", "Er moet minstens één beheerder overblijven.");
    await db.query("UPDATE memberships SET role = $3 WHERE user_id = $1 AND org_id = $2", [req.params.id, orgId, role.data]);
    return go(reply, req.params.id === req.user!.id && role.data === "editor" ? "/presentations" : "/users", "Rol opgeslagen.");
  });

  app.post<{ Params: { id: string } }>("/users/:id/delete", async (req, reply) => {
    if (!uuid.safeParse(req.params.id).success) return reply.code(404).send("Niet gevonden");
    if (req.params.id === req.user!.id) return go(reply, "/users", "Je kunt jezelf niet verwijderen.");
    // Alleen uit deze organisatie halen; het account verdwijnt pas als het nergens meer bij hoort.
    const { rowCount } = await db.query("DELETE FROM memberships WHERE user_id = $1 AND org_id = $2", [req.params.id, req.user!.orgId]);
    if (rowCount) await db.query("DELETE FROM users WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM memberships WHERE user_id = $1)", [req.params.id]);
    return go(reply, "/users", "Gebruiker verwijderd.");
  });

  app.get("/account", async (req, reply) =>
    send(
      reply,
      req,
      "Account",
      html`<h1>Account</h1><p class="muted">${req.user!.name} · ${req.user!.email} · ${ROLES[req.user!.role]}</p>
      ${req.user!.role === "admin" ? html`<p><a href="/facturen">Facturen van ${req.user!.orgName} &rarr;</a></p>` : ""}
      <form class="card" method="post" action="/account/password" style="max-width:480px"><h2 style="margin-top:0">Wachtwoord wijzigen</h2>
        <label for="c">Huidig wachtwoord</label><input id="c" type="password" name="current" required>
        <label for="n">Nieuw wachtwoord</label><input id="n" type="password" name="password" required minlength="10">
        <label for="r">Nieuw wachtwoord herhalen</label><input id="r" type="password" name="repeat" required minlength="10">
        <div class="help">Minstens 10 tekens. Je wordt op andere apparaten uitgelogd.</div>
        <p><button type="submit">Wijzigen</button></p></form>`,
    ),
  );

  app.post("/account/password", async (req, reply) => {
    const body = z.object({ current: z.string(), password: z.string().min(10).max(200), repeat: z.string() }).safeParse(req.body);
    if (!body.success) return go(reply, "/account", "Het nieuwe wachtwoord moet minstens 10 tekens hebben.");
    if (body.data.password !== body.data.repeat) return go(reply, "/account", "De nieuwe wachtwoorden zijn niet gelijk.");
    const { rows } = await db.query("SELECT password_hash FROM users WHERE id = $1", [req.user!.id]);
    const wait = app.loginGuard.attempt(req.user!.id, req.ip);
    if (wait) return go(reply, "/account", `Er is te vaak een verkeerd wachtwoord ingevuld. Wacht ${waitText(wait)} en probeer het opnieuw.`);
    if (!(await verifyPassword(body.data.current, rows[0].password_hash))) return go(reply, "/account", "Het huidige wachtwoord klopt niet.");
    app.loginGuard.success(req.user!.id, req.ip);
    await db.query("UPDATE users SET password_hash = $2 WHERE id = $1", [req.user!.id, await hashPassword(body.data.password)]);
    // Een link uit een eerdere mail "wachtwoord vergeten" werkt daarna niet meer.
    await db.query("DELETE FROM password_resets WHERE user_id = $1", [req.user!.id]);
    // Alle andere sessies van deze gebruiker beëindigen; de huidige blijft.
    await db.query("DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2", [req.user!.id, sha256(req.cookies[SESSION_COOKIE] ?? "")]);
    return go(reply, "/account", "Wachtwoord gewijzigd.");
  });
}
