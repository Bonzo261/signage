import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { hashPassword, randomToken, sha256 } from "../auth.js";
import { BRAND } from "../brand.js";
import { config } from "../config.js";
import type { Db } from "../db.js";
import { mailConfigured, sendMail } from "../mail.js";
import { contactSettings } from "../settings.js";
import { html, layout, type Raw } from "../views.js";
import { go } from "./common.js";

/** Hoe lang een link uit de mail geldig is. */
const VALID_MINUTES = 60;
/** Hoeveel mails iemand per uur kan krijgen, zodat niemand een ander kan bestoken. */
const MAILS_PER_HOUR = 3;

/**
 * Kan er een resetmail verstuurd worden? Nodig zijn een mailserver en PUBLIC_URL. Het adres in de link
 * komt bewust niet uit het verzoek: met een vervalste Host-header zou de code dan bij een ander terechtkomen.
 */
export const passwordMailReady = async (db: Db) => Boolean(config.publicUrl) && (await mailConfigured(db));

/** Wachtwoord vergeten: een link per mail aanvragen en daarmee een nieuw wachtwoord kiezen. */
export async function passwordRoutes(app: FastifyInstance, { db }: { db: Db }) {
  const show = (reply: FastifyReply, title: string, body: Raw, code = 200) =>
    reply
      .code(code)
      .header("x-robots-tag", "noindex")
      .header("cache-control", "no-store")
      // De code staat in het adres; geef dat niet door aan andere sites.
      .header("referrer-policy", "same-origin")
      .type("text/html; charset=utf-8")
      .send(layout({ title, body: html`<div class="card" style="max-width:420px;margin:40px auto">${body}</div>`, path: "/login" }));

  async function requestPage(reply: FastifyReply, error = "", code = 200) {
    if (!(await passwordMailReady(db))) {
      const { email } = await contactSettings(db);
      return show(
        reply,
        "Wachtwoord vergeten",
        html`<h1>Wachtwoord vergeten</h1><p>Op deze server kan dat nog niet per mail. Neem contact op met de beheerder van ${BRAND.name}${email ? html`: <a href="mailto:${email}">${email}</a>` : ""}.</p>
        <p><a href="/login">Terug naar inloggen</a></p>`,
      );
    }
    return show(
      reply,
      "Wachtwoord vergeten",
      html`<h1>Wachtwoord vergeten</h1>
      ${error ? html`<div class="flash" role="alert">${error}</div>` : ""}
      <p>Vul je e-mailadres in. Je krijgt een mail met een link om een nieuw wachtwoord te kiezen.</p>
      <form method="post" action="/wachtwoord-vergeten"><label for="email">E-mailadres</label><input id="email" type="email" name="email" required autofocus autocomplete="username">
      <p><button type="submit">Mail versturen</button></p></form>
      <p><a href="/login">Terug naar inloggen</a></p>`,
      code,
    );
  }

  /** Maakt een link en mailt die, als het account bestaat en er niet net al genoeg mails zijn verstuurd. */
  async function mailLink(email: string) {
    await db.query("DELETE FROM password_resets WHERE created_at < now() - interval '1 day'");
    const token = randomToken();
    const { rows } = await db.query(
      `INSERT INTO password_resets (token_hash, user_id, expires_at)
       SELECT $1, u.id, now() + make_interval(mins => $3) FROM users u
        WHERE u.email = lower($2)
          AND (SELECT count(*) FROM password_resets r WHERE r.user_id = u.id AND r.created_at > now() - interval '1 hour') < $4
       RETURNING (SELECT name FROM users WHERE id = user_id) AS name, (SELECT email FROM users WHERE id = user_id) AS email`,
      [sha256(token), email, VALID_MINUTES, MAILS_PER_HOUR],
    );
    if (!rows[0]) return;
    await sendMail(
      db,
      [rows[0].email],
      `Nieuw wachtwoord voor ${BRAND.name}`,
      `Hallo ${rows[0].name},

Je hebt gevraagd om een nieuw wachtwoord voor ${BRAND.name}. Kies het via deze link:

${config.publicUrl}/wachtwoord-herstellen/${token}

De link werkt één keer en is ${VALID_MINUTES} minuten geldig.

Heb je dit niet gevraagd? Dan hoef je niets te doen. Je wachtwoord blijft hetzelfde.
`,
    );
  }

  app.get("/wachtwoord-vergeten", async (_req, reply) => requestPage(reply));

  app.post("/wachtwoord-vergeten", async (req, reply) => {
    if (!(await passwordMailReady(db))) return requestPage(reply);
    const email = z.string().trim().email().safeParse((req.body as Record<string, unknown> | undefined)?.email);
    if (!email.success) return requestPage(reply, "Vul een geldig e-mailadres in.", 400);
    // Niet op het versturen wachten: de responstijd mag niet verraden of het account bestaat.
    void mailLink(email.data).catch((err) => console.error("Mail voor nieuw wachtwoord versturen mislukt:", err));
    return go(reply, "/wachtwoord-vergeten/verstuurd");
  });

  app.get("/wachtwoord-vergeten/verstuurd", async (_req, reply) =>
    show(
      reply,
      "Kijk in je mail",
      html`<h1>Kijk in je mail</h1><p>Hoort er een account bij dit e-mailadres, dan krijg je binnen een paar minuten een mail met een link. De link is ${VALID_MINUTES} minuten geldig.</p>
      <p class="muted">Geen mail? Kijk bij ongewenste mail, of controleer of je het goede e-mailadres hebt ingevuld. Je kunt hooguit ${MAILS_PER_HOUR} mails per uur aanvragen.</p>
      <p><a href="/login">Terug naar inloggen</a></p>`,
    ),
  );

  const expired = (reply: FastifyReply) =>
    show(
      reply,
      "Link werkt niet meer",
      html`<h1>Deze link werkt niet meer</h1><p>De link is al gebruikt of verlopen.</p><p><a class="btn" href="/wachtwoord-vergeten">Nieuwe link aanvragen</a></p>`,
      410,
    );

  const resetPage = (reply: FastifyReply, token: string, email: string, error = "", code = 200) =>
    show(
      reply,
      "Nieuw wachtwoord kiezen",
      html`<h1>Nieuw wachtwoord kiezen</h1><p class="muted">Voor ${email}</p>
      ${error ? html`<div class="flash" role="alert">${error}</div>` : ""}
      <form method="post" action="/wachtwoord-herstellen/${token}">
      <label for="password">Nieuw wachtwoord</label><input id="password" type="password" name="password" required minlength="10" autofocus autocomplete="new-password">
      <label for="repeat">Nieuw wachtwoord herhalen</label><input id="repeat" type="password" name="repeat" required minlength="10" autocomplete="new-password">
      <div class="help">Minstens 10 tekens. Je wordt op alle apparaten uitgelogd.</div>
      <p><button type="submit">Opslaan</button></p></form>`,
      code,
    );

  async function emailOf(token: string): Promise<string | null> {
    const { rows } = await db.query(
      "SELECT u.email FROM password_resets r JOIN users u ON u.id = r.user_id WHERE r.token_hash = $1 AND r.expires_at > now()",
      [sha256(token)],
    );
    return rows[0]?.email ?? null;
  }

  // logLevel: de code staat in het adres en hoort niet in het serverlog.
  app.get<{ Params: { token: string } }>("/wachtwoord-herstellen/:token", { logLevel: "warn" }, async (req, reply) => {
    // Openen verbruikt de link niet: mailscanners openen links ook.
    const email = await emailOf(req.params.token);
    return email ? resetPage(reply, req.params.token, email) : expired(reply);
  });

  app.post<{ Params: { token: string } }>("/wachtwoord-herstellen/:token", { logLevel: "warn" }, async (req, reply) => {
    const { token } = req.params;
    const email = await emailOf(token);
    if (!email) return expired(reply);
    const body = z.object({ password: z.string().min(10).max(200), repeat: z.string() }).safeParse(req.body);
    if (!body.success) return resetPage(reply, token, email, "Het nieuwe wachtwoord moet minstens 10 tekens hebben.", 400);
    if (body.data.password !== body.data.repeat) return resetPage(reply, token, email, "De wachtwoorden zijn niet gelijk.", 400);
    const hash = await hashPassword(body.data.password);

    const client = await db.connect();
    try {
      await client.query("BEGIN");
      // Weghalen en controleren in één keer, zodat een link echt maar één keer werkt.
      const { rows } = await client.query("DELETE FROM password_resets WHERE token_hash = $1 AND expires_at > now() RETURNING user_id", [sha256(token)]);
      if (rows[0]) {
        await client.query("UPDATE users SET password_hash = $2 WHERE id = $1", [rows[0].user_id, hash]);
        await client.query("DELETE FROM password_resets WHERE user_id = $1", [rows[0].user_id]);
        await client.query("DELETE FROM sessions WHERE user_id = $1", [rows[0].user_id]);
      }
      await client.query("COMMIT");
      if (!rows[0]) return expired(reply);
      app.loginGuard.clear(rows[0].user_id);
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
    return go(reply, "/login", "Je nieuwe wachtwoord is opgeslagen. Log ermee in.");
  });
}
