import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { SESSION_COOKIE, hashPassword, randomToken, sha256, verifyPassword } from "../auth.js";
import type { Db } from "../db.js";
import { html, raw } from "../views.js";
import { go, send, uuid } from "./common.js";

const ROLES = { admin: "Beheerder", editor: "Redacteur" } as const;

/** Gebruikers van de eigen organisatie beheren (alleen beheerders) en je eigen wachtwoord wijzigen. */
export async function userRoutes(app: FastifyInstance, { db }: { db: Db }) {
  async function usersPage(orgId: string) {
    const { rows } = await db.query("SELECT id, name, email, role FROM users WHERE org_id = $1 ORDER BY name", [orgId]);
    return rows;
  }

  function renderUsers(users: Awaited<ReturnType<typeof usersPage>>, selfId: string, created?: { email: string; password: string }) {
    return html`<h1>Gebruikers</h1>
      ${created
        ? html`<div class="card" style="border-color:#f5b301"><strong>Account aangemaakt voor ${created.email}</strong>
          <p>Tijdelijk wachtwoord: <span class="code">${created.password}</span></p>
          <p class="muted">Geef dit wachtwoord persoonlijk door; het wordt maar één keer getoond. Laat de gebruiker het daarna wijzigen bij Account.</p></div>`
        : ""}
      <p class="muted">Een <strong>redacteur</strong> kan dia's en media aanpassen. Een <strong>beheerder</strong> kan daarnaast spelers, huisstijl en gebruikers beheren.</p>
      ${users.map(
        (u) => html`<div class="card row"><div class="grow"><strong>${u.name}</strong> <span class="muted">${u.email}</span>${u.id === selfId ? html` <span class="badge">jij</span>` : ""}</div>
          <form class="inline row" method="post" action="/users/${u.id}/role"><select name="role" style="width:auto">${Object.entries(ROLES).map(
            ([v, l]) => html`<option value="${v}" ${u.role === v ? raw("selected") : ""}>${l}</option>`,
          )}</select><button class="secondary" type="submit">Opslaan</button></form>
          ${u.id === selfId ? "" : html`<form class="inline" method="post" action="/users/${u.id}/delete" onsubmit="return confirm('Gebruiker verwijderen?')"><button class="danger" type="submit">Verwijderen</button></form>`}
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
    const exists = await db.query("SELECT 1 FROM users WHERE email = lower($1)", [body.data.email]);
    if (exists.rowCount) return go(reply, "/users", "Er bestaat al een account met dit e-mailadres.");
    const password = randomToken(9);
    await db.query("INSERT INTO users (org_id, email, name, password_hash, role) VALUES ($1, lower($2), $3, $4, $5)", [
      req.user!.orgId,
      body.data.email,
      body.data.name,
      await hashPassword(password),
      body.data.role,
    ]);
    // Bewust geen redirect: het wachtwoord mag niet in een URL of de browsergeschiedenis belanden.
    return send(reply, req, "Gebruikers", renderUsers(await usersPage(req.user!.orgId), req.user!.id, { email: body.data.email.toLowerCase(), password }));
  });

  async function adminCount(orgId: string) {
    const { rows } = await db.query("SELECT count(*)::int AS n FROM users WHERE org_id = $1 AND role = 'admin'", [orgId]);
    return rows[0].n as number;
  }

  app.post<{ Params: { id: string } }>("/users/:id/role", async (req, reply) => {
    const role = z.enum(["admin", "editor"]).safeParse((req.body as Record<string, string>)?.role);
    if (!uuid.safeParse(req.params.id).success || !role.success) return go(reply, "/users", "Ongeldige rol.");
    const orgId = req.user!.orgId;
    const { rows } = await db.query("SELECT role FROM users WHERE id = $1 AND org_id = $2", [req.params.id, orgId]);
    if (!rows[0]) return reply.code(404).send("Niet gevonden");
    if (rows[0].role === "admin" && role.data === "editor" && (await adminCount(orgId)) <= 1)
      return go(reply, "/users", "Er moet minstens één beheerder overblijven.");
    await db.query("UPDATE users SET role = $3 WHERE id = $1 AND org_id = $2", [req.params.id, orgId, role.data]);
    return go(reply, req.params.id === req.user!.id && role.data === "editor" ? "/presentations" : "/users", "Rol opgeslagen.");
  });

  app.post<{ Params: { id: string } }>("/users/:id/delete", async (req, reply) => {
    if (!uuid.safeParse(req.params.id).success) return reply.code(404).send("Niet gevonden");
    if (req.params.id === req.user!.id) return go(reply, "/users", "Je kunt jezelf niet verwijderen.");
    await db.query("DELETE FROM users WHERE id = $1 AND org_id = $2", [req.params.id, req.user!.orgId]);
    return go(reply, "/users", "Gebruiker verwijderd.");
  });

  app.get("/account", async (req, reply) =>
    send(
      reply,
      req,
      "Account",
      html`<h1>Account</h1><p class="muted">${req.user!.name} · ${req.user!.email} · ${ROLES[req.user!.role]}</p>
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
    if (!(await verifyPassword(body.data.current, rows[0].password_hash))) return go(reply, "/account", "Het huidige wachtwoord klopt niet.");
    await db.query("UPDATE users SET password_hash = $2 WHERE id = $1", [req.user!.id, await hashPassword(body.data.password)]);
    // Alle andere sessies van deze gebruiker beëindigen; de huidige blijft.
    await db.query("DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2", [req.user!.id, sha256(req.cookies[SESSION_COOKIE] ?? "")]);
    return go(reply, "/account", "Wachtwoord gewijzigd.");
  });
}
