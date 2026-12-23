import type { FastifyInstance } from "fastify";
import type { Db } from "../db.js";
import { html } from "../views.js";
import { go, uuid } from "./common.js";

/**
 * Eén dia in meerdere presentaties van dezelfde organisatie (slides.shared_id). Inhoud, naam,
 * planning en duur zijn overal gelijk; de plek in de volgorde en aan/uit gelden per presentatie.
 * Elke zoekopdracht hier filtert op de organisatie, zodat dia's nooit tussen organisaties lopen.
 */

export type SharedUse = { id: string; presentation_id: string; name: string; enabled: boolean };

/** Per dia van een presentatie: waar dezelfde dia nog meer in staat. */
export async function sharedUses(db: Db, orgId: string, presentationId: string): Promise<Map<string, SharedUse[]>> {
  const { rows } = await db.query(
    `SELECT s.id AS slide_id, o.id, o.presentation_id, p.name, o.enabled
       FROM slides s JOIN slides o ON o.shared_id = s.shared_id AND o.id <> s.id AND o.org_id = s.org_id
       JOIN presentations p ON p.id = o.presentation_id
      WHERE s.presentation_id = $1 AND s.org_id = $2 ORDER BY lower(p.name), p.created_at`,
    [presentationId, orgId],
  );
  const out = new Map<string, SharedUse[]>();
  for (const { slide_id, ...use } of rows) out.set(slide_id, [...(out.get(slide_id) ?? []), use]);
  return out;
}

export const useNames = (uses: SharedUse[]) => uses.map((u) => u.name).join(", ");

/** Zet een dia ook in een andere presentatie, achteraan. Geeft null als dat niet kan of hij er al in staat. */
async function addToPresentation(db: Db, orgId: string, slideId: string, presentationId: string): Promise<{ id: string; label: string; enabled: boolean } | null> {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    // De dia blijft op slot tot de koppeling er is, zodat een wijziging van dit moment niet verloren gaat.
    const src = await client.query("SELECT 1 FROM slides WHERE id = $1 AND org_id = $2 AND presentation_id <> $3 FOR UPDATE", [slideId, orgId, presentationId]);
    if (src.rowCount) await client.query("UPDATE slides SET shared_id = gen_random_uuid() WHERE id = $1 AND shared_id IS NULL", [slideId]);
    const { rows } = src.rowCount
      ? await client.query(
          `INSERT INTO slides (org_id, presentation_id, position, label, template, fields, enabled, show_from, show_until, duration_s,
                               show_days, show_time_from, show_time_until, show_clock, shared_id)
           SELECT s.org_id, p.id, (SELECT coalesce(max(position) + 1, 0) FROM slides WHERE presentation_id = p.id), s.label, s.template, s.fields, s.enabled,
                  s.show_from, s.show_until, s.duration_s, s.show_days, s.show_time_from, s.show_time_until, s.show_clock, s.shared_id
             FROM slides s JOIN presentations p ON p.id = $2 AND p.org_id = s.org_id
            WHERE s.id = $1
           ON CONFLICT DO NOTHING RETURNING id, label, enabled`,
          [slideId, presentationId],
        )
      : { rows: [] };
    await client.query(rows.length ? "COMMIT" : "ROLLBACK");
    return rows[0] ?? null;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

/** Formulier bij een presentatie om een dia uit een andere presentatie te gebruiken. */
export async function existingSlideForm(db: Db, orgId: string, presentationId: string) {
  // Een gedeelde dia staat één keer in de lijst, en niet als hij al in deze presentatie staat.
  const { rows } = await db.query(
    `SELECT * FROM (
       SELECT DISTINCT ON (coalesce(s.shared_id, s.id)) s.id, s.label, s.position, p.id AS pres_id, p.name, p.created_at
         FROM slides s JOIN presentations p ON p.id = s.presentation_id
        WHERE s.org_id = $1 AND s.presentation_id <> $2
          AND NOT EXISTS (SELECT 1 FROM slides h WHERE h.presentation_id = $2 AND h.shared_id = s.shared_id)
        ORDER BY coalesce(s.shared_id, s.id), p.created_at, s.position) q
      ORDER BY lower(name), created_at, pres_id, position`,
    [orgId, presentationId],
  );
  if (!rows.length) return "";
  const groups = new Map<string, typeof rows>();
  for (const r of rows) groups.set(r.pres_id, [...(groups.get(r.pres_id) ?? []), r]);
  return html`<h2 id="bestaande-dia">Dia uit een andere presentatie gebruiken</h2>
    <form class="card" method="post" action="/presentations/${presentationId}/slides/existing">
      <label for="existing">Dia</label><select id="existing" name="slide_id">${[...groups.values()].map(
        (g) => html`<optgroup label="${g[0]!.name}">${g.map((s) => html`<option value="${s.id}">${s.label}</option>`)}</optgroup>`,
      )}</select>
      <div class="help">Het blijft één dia: pas je hem aan, dan verandert hij in alle presentaties waar hij in staat. Aan of uit en de volgorde kies je per presentatie. Wil je juist een losse kopie, voeg hem dan toe en klik in de dia op Loskoppelen.</div>
      <p><button type="submit">Toevoegen</button></p></form>`;
}

/** Kaart onder de editor: waar de dia nog meer in staat, met knoppen om hem toe te voegen of los te koppelen. */
export async function sharedCard(db: Db, orgId: string, slide: { id: string; presentation_id: string; presentation_name: string }, uses: SharedUse[]) {
  const taken = [slide.presentation_id, ...uses.map((u) => u.presentation_id)];
  const { rows: others } = await db.query("SELECT id, name FROM presentations WHERE org_id = $1 AND NOT id = ANY($2::uuid[]) ORDER BY lower(name), created_at", [orgId, taken]);
  if (!others.length && !uses.length) return "";
  return html`<div class="card" id="presentaties"><strong>In meerdere presentaties</strong>
    ${uses.length
      ? html`<p>Deze dia staat ook in ${uses.map((u, i) => html`${i ? ", " : ""}<a href="/presentations/${u.presentation_id}">${u.name}</a>${u.enabled ? "" : " (staat daar uit)"}`)}. Wat je hier opslaat, verandert daar mee. Aan of uit en de volgorde gelden per presentatie.</p>`
      : html`<p class="muted">Gebruik deze dia ook in een andere presentatie. Je hoeft hem dan maar op één plek aan te passen.</p>`}
    ${others.length
      ? html`<form class="row" method="post" action="/slides/${slide.id}/presentations"><div class="grow"><label for="topres">Ook gebruiken in</label><select id="topres" name="presentation_id">${others.map(
          (p) => html`<option value="${p.id}">${p.name}</option>`,
        )}</select></div><button class="secondary" type="submit">Toevoegen</button></form>`
      : ""}
    ${uses.length
      ? html`<form method="post" action="/slides/${slide.id}/unlink" data-confirm="Loskoppelen? De dia in “${slide.presentation_name}” wordt dan een eigen kopie. Wijzigingen gelden daarna niet meer voor ${useNames(uses)}." onsubmit="return confirm(this.dataset.confirm)"><p><button class="secondary" type="submit">Loskoppelen</button></p></form>`
      : ""}</div>`;
}

export async function sharedSlideRoutes(app: FastifyInstance, { db }: { db: Db }) {
  // Vanuit een presentatie: een bestaande dia erbij zetten.
  app.post<{ Params: { id: string } }>("/presentations/:id/slides/existing", async (req, reply) => {
    const orgId = req.user!.orgId;
    const presId = req.params.id;
    if (!uuid.safeParse(presId).success || !(await db.query("SELECT 1 FROM presentations WHERE id = $1 AND org_id = $2", [presId, orgId])).rowCount)
      return reply.code(404).send("Niet gevonden");
    const slideId = uuid.safeParse((req.body as Record<string, unknown> | undefined)?.slide_id);
    const added = slideId.success ? await addToPresentation(db, orgId, slideId.data, presId) : null;
    if (!added) return go(reply, `/presentations/${presId}`, "Kies een dia die nog niet in deze presentatie staat.");
    return go(reply, `/presentations/${presId}`, `Dia "${added.label}" staat nu ook in deze presentatie, onderaan${added.enabled ? "" : ". Hij staat uit"}.`);
  });

  // Vanuit de dia: hem ook in een andere presentatie zetten.
  app.post<{ Params: { id: string } }>("/slides/:id/presentations", async (req, reply) => {
    const orgId = req.user!.orgId;
    const slideId = req.params.id;
    if (!uuid.safeParse(slideId).success || !(await db.query("SELECT 1 FROM slides WHERE id = $1 AND org_id = $2", [slideId, orgId])).rowCount)
      return reply.code(404).send("Niet gevonden");
    const presId = uuid.safeParse((req.body as Record<string, unknown> | undefined)?.presentation_id);
    const pres = presId.success ? (await db.query("SELECT id, name FROM presentations WHERE id = $1 AND org_id = $2", [presId.data, orgId])).rows[0] : null;
    const added = pres ? await addToPresentation(db, orgId, slideId, pres.id) : null;
    if (!added) return go(reply, `/slides/${slideId}`, "Kies een presentatie waar deze dia nog niet in staat.");
    return go(reply, `/slides/${slideId}`, `De dia staat nu ook in "${pres.name}", onderaan${added.enabled ? "" : ". Hij staat daar uit"}.`);
  });

  app.post<{ Params: { id: string } }>("/slides/:id/unlink", async (req, reply) => {
    if (!uuid.safeParse(req.params.id).success) return reply.code(404).send("Niet gevonden");
    const { rowCount } = await db.query("UPDATE slides SET shared_id = NULL WHERE id = $1 AND org_id = $2", [req.params.id, req.user!.orgId]);
    if (!rowCount) return reply.code(404).send("Niet gevonden");
    return go(reply, `/slides/${req.params.id}`, "Losgekoppeld. Wijzigingen gelden nu alleen nog voor deze presentatie.");
  });
}
