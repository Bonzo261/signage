import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { config } from "../config.js";
import type { Db } from "../db.js";
import { html, type Raw } from "../views.js";
import { API_SLIDE_LABEL, newApiKey } from "./api.js";
import { go, send, uuid } from "./common.js";
import { instagramCard, instagramRoutes } from "./instagram.js";

/** Koppelingen: Instagram, en API-sleutels waarmee andere systemen een spoedmelding starten. Alleen voor beheerders. */
export async function integrationRoutes(app: FastifyInstance, { db }: { db: Db }) {
  await instagramRoutes(app, { db });

  async function page(req: FastifyRequest, reply: FastifyReply, created?: { name: string; key: string }) {
    const orgId = req.user!.orgId;
    const { rows: keys } = await db.query("SELECT id, name, prefix, created_at, last_used_at FROM api_keys WHERE org_id = $1 ORDER BY created_at", [orgId]);
    const { rows: pres } = await db.query("SELECT id, name FROM presentations WHERE org_id = $1 ORDER BY created_at", [orgId]);
    const base = config.publicUrl || `${req.protocol}://${req.headers.host}`;
    const when = (d: Date | null) => (d ? new Date(d).toLocaleString("nl-NL", { timeZone: config.timezone, dateStyle: "short", timeStyle: "short" }) : "nog nooit");
    const example = (body: string, path = "/api/v1/urgent"): Raw =>
      html`<pre class="snippet">curl -X POST ${base}${path} \\
  -H "Authorization: Bearer &lt;sleutel&gt;" \\
  -H "Content-Type: application/json" \\
  -d '${body}'</pre>`;
    return send(
      reply,
      req,
      "Koppelingen",
      html`<h1>Koppelingen</h1>
      ${created ? "" : await instagramCard(db, orgId)}
      <h2>Andere systemen</h2>
      <p class="muted">Laat een ander systeem, zoals een kassasysteem, planning of ontruimingsalarm, zelf een spoedmelding op de schermen zetten.
        Dat systeem gebruikt daarvoor een API-sleutel van deze organisatie.</p>
      ${created
        ? html`<div class="card" style="border:2px solid #1e8e3e"><strong>Sleutel "${created.name}" aangemaakt.</strong>
            <p>Kopieer hem nu; hij wordt hierna niet meer getoond.</p><pre class="snippet">${created.key}</pre></div>`
        : ""}
      <h3>API-sleutels</h3>
      ${keys.length
        ? keys.map(
            (k) => html`<div class="card row"><div class="grow"><strong>${k.name}</strong> <span class="muted">${k.prefix}…</span>
                <div class="muted">Aangemaakt ${when(k.created_at)} · laatst gebruikt ${when(k.last_used_at)}</div></div>
              <form class="inline" method="post" action="/integrations/${k.id}/delete" onsubmit="return confirm('Sleutel intrekken? Systemen die hem gebruiken, kunnen dan niets meer.')"><button class="danger" type="submit">Intrekken</button></form></div>`,
          )
        : html`<p class="muted">Nog geen sleutels.</p>`}
      <form class="card row" method="post" action="/integrations"><input class="grow" type="text" name="name" required maxlength="100" placeholder="Naam, bijvoorbeeld Ontruimingsalarm" style="width:auto">
        <button type="submit">Sleutel aanmaken</button></form>

      <h3>Zo gebruik je de API</h3>
      <div class="card">
        <p><strong>Een tekst op alle schermen</strong>, 30 minuten lang. De server maakt er een rode mededeling van ("${API_SLIDE_LABEL}"); dat duurt een paar seconden.</p>
        ${example('{"text": "Bad tijdelijk gesloten", "subtext": "Excuses voor het ongemak", "minutes": 30}')}
        <p><strong>Een dia die je al hebt gemaakt</strong>, tot hij gestopt wordt. Het snelst, want die dia is al klaar: maak bijvoorbeeld vooraf een dia "Ontruimen" en laat hem uit staan.</p>
        ${example('{"slide": "<id van de dia>"}')}
        <p><strong>Stoppen</strong> (alle presentaties, of één met <code>"presentation": "&lt;id&gt;"</code>):</p>
        ${example("{}", "/api/v1/urgent/stop")}
        <p class="muted">Velden bij starten: <code>text</code> of <code>slide</code>, en optioneel <code>subtext</code>, <code>minutes</code> en
          <code>presentation</code> (een id, of <code>"all"</code> voor alle presentaties; standaard alle). De schermen schakelen binnen een halve minuut om.
          <code>GET /api/v1/presentations</code> geeft de presentaties met hun dia's en id's; <code>GET /api/v1/players</code> de schermen en of ze online zijn.</p>
        <p><strong>Menukaart</strong>: een product op uitverkocht zetten of de prijs aanpassen, bijvoorbeeld vanuit je kassa.
          <code>GET /api/v1/menu</code> geeft alle categorieën en producten met hun id's.</p>
        ${example('{"soldOut": true}', "/api/v1/menu/items/<id van het product>")}
        <p class="muted">Velden: <code>soldOut</code> (true/false), <code>hidden</code> (true = niet op de schermen) en <code>price</code>
          (<code>"4,50"</code>, of <code>"3,50 / 5,00"</code> voor klein en groot). De menudia's worden binnen een minuut bijgewerkt.</p>
        ${pres.length
          ? html`<p class="muted">Id's van je presentaties: ${pres.map((p, i) => html`${i ? " · " : ""}${p.name}: <code>${p.id}</code>`)}</p>`
          : ""}
      </div>`,
    );
  }

  app.get("/integrations", async (req, reply) => page(req, reply));

  app.post("/integrations", async (req, reply) => {
    const body = z.object({ name: z.string().trim().min(1).max(100) }).safeParse(req.body);
    if (!body.success) return go(reply, "/integrations", "Geef de sleutel een naam.");
    const { key, hash, prefix } = newApiKey();
    await db.query("INSERT INTO api_keys (org_id, name, key_hash, prefix) VALUES ($1, $2, $3, $4)", [req.user!.orgId, body.data.name, hash, prefix]);
    // De sleutel alleen in dit antwoord tonen, niet in een adres (dat komt in logboeken terecht).
    return page(req, reply.header("cache-control", "no-store"), { name: body.data.name, key });
  });

  app.post<{ Params: { id: string } }>("/integrations/:id/delete", async (req, reply) => {
    if (!uuid.safeParse(req.params.id).success) return reply.code(404).send("Niet gevonden");
    await db.query("DELETE FROM api_keys WHERE id = $1 AND org_id = $2", [req.params.id, req.user!.orgId]);
    return go(reply, "/integrations", "Sleutel ingetrokken.");
  });
}
