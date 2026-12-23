import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Db } from "../db.js";
import { currentWindow, loadWindows, weekOverview, windowsFor, windowsOverlap, type PresentationWindow } from "../planning.js";
import { html, raw, type Raw } from "../views.js";
import { go, send, uuid } from "./common.js";

/**
 * Dagplanning van een scherm (/players/:id/planning) of een groep (/players/groups/:id/planning):
 * op vaste dagen en tijden een andere presentatie. Alleen voor beheerders, net als /players.
 */

const DAY_NAMES = ["ma", "di", "wo", "do", "vr", "za", "zo"];
const DAY_LONG = ["Maandag", "Dinsdag", "Woensdag", "Donderdag", "Vrijdag", "Zaterdag", "Zondag"];
/** Kleuren voor presentaties in het weekoverzicht (witte tekst erop is leesbaar). */
const COLORS = ["#1b2a6b", "#b8391c", "#1f6f5c", "#7a3e9d", "#8a5a00", "#0b6a94"];

type Presentation = { id: string; name: string };

/** Dagen kort opgeschreven: "elke dag", "ma t/m vr" of "di, do". */
export function daysText(days: number[]): string {
  const d = [...new Set(days)].sort((a, b) => a - b);
  if (d.length === 7) return "elke dag";
  const name = (n: number) => DAY_NAMES[n - 1]!;
  if (d.length > 2 && d.at(-1)! - d[0]! === d.length - 1) return `${name(d[0]!)} t/m ${name(d.at(-1)!)}`;
  return d.map(name).join(", ");
}

export const timesText = (w: Pick<PresentationWindow, "time_from" | "time_until">) =>
  w.time_from === w.time_until ? "de hele dag" : `${w.time_from} tot ${w.time_until === "00:00" ? "24:00" : w.time_until}`;

/** Regel op de kaart van een speler: wat er nu volgens de planning hoort te staan, met een link. */
export function planningLine(
  pl: { id: string; group_id: string | null; presentation_id: string | null; capabilities?: string[] | null; agent_version?: string | null },
  windows: PresentationWindow[],
  presentations: Presentation[],
): Raw {
  const mine = windowsFor(pl, windows);
  const link = html`<a href="/players/${pl.id}/planning">${mine.length ? "Dagplanning bekijken" : "Op vaste tijden een andere presentatie"}</a>`;
  if (!mine.length) return html`<div class="help">${link}</div>`;
  const now = currentWindow(mine, new Date());
  const name = presentations.find((p) => p.id === (now?.presentation_id ?? pl.presentation_id))?.name ?? "geen presentatie";
  const from = mine.every((w) => w.group_id) ? " (van de groep)" : "";
  return html`<div class="help"><strong>Dagplanning${from}:</strong> nu ${name}${now ? `, ${timesText(now)}` : ""}. ${link}
    ${pl.agent_version && !(pl.capabilities ?? []).includes("planning") ? html`<div class="warn-text">Deze speler heeft nog oude software en wisselt alleen als hij internet heeft. Werk hem bij om ook zonder internet te wisselen.</div>` : ""}</div>`;
}

const windowSchema = z.object({
  presentation_id: uuid,
  time_from: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  time_until: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  days: z.preprocess((v) => [...new Set(([] as unknown[]).concat(v ?? []).map(Number))].sort(), z.array(z.number().int().min(1).max(7)).min(1)),
});

type Owner = { kind: "player" | "group"; id: string; name: string; base: string; presentationId: string | null; groupId: string | null };

export async function planningRoutes(app: FastifyInstance, { db }: { db: Db }) {
  async function loadOwner(kind: Owner["kind"], id: string, orgId: string): Promise<Owner | null> {
    if (!uuid.safeParse(id).success) return null;
    const sql = kind === "player" ? "SELECT name, presentation_id, group_id FROM players WHERE id = $1 AND org_id = $2" : "SELECT name FROM player_groups WHERE id = $1 AND org_id = $2";
    const row = (await db.query(sql, [id, orgId])).rows[0];
    if (!row) return null;
    return { kind, id, name: row.name, base: kind === "player" ? `/players/${id}/planning` : `/players/groups/${id}/planning`, presentationId: row.presentation_id ?? null, groupId: kind === "group" ? id : (row.group_id ?? null) };
  }

  const own = (o: Owner, w: PresentationWindow) => (o.kind === "player" ? w.player_id === o.id : w.group_id === o.id);

  function overview(o: Owner, mine: PresentationWindow[], presentations: Presentation[]): Raw {
    const used = [...new Set(mine.map((w) => w.presentation_id))];
    const rest = o.kind === "group" ? "Gewone presentatie van het scherm" : (presentations.find((p) => p.id === o.presentationId)?.name ?? "Geen presentatie");
    const label = (w: PresentationWindow | null) => (w ? (presentations.find((p) => p.id === w.presentation_id)?.name ?? "") : rest);
    const clock = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
    return html`<div class="week">
      <div class="week-row week-hours" aria-hidden="true"><span></span><div>${[0, 6, 12, 18, 24].map((h) => html`<span style="left:${(h / 24) * 100}%">${h}</span>`)}</div></div>
      ${weekOverview(mine).map(
        (parts, d) => html`<div class="week-row"><span title="${DAY_LONG[d]!}">${DAY_NAMES[d]!}</span><div>${parts.map((p) => {
          const text = `${label(p.window)} ${clock(p.start)} tot ${clock(p.end)}`;
          return html`<span class="${p.window ? "" : "rest"}" title="${text}" style="left:${(p.start / 1440) * 100}%;width:calc(${((p.end - p.start) / 1440) * 100}% - 2px)${p.window ? `;background:${COLORS[used.indexOf(p.window.presentation_id) % COLORS.length]}` : ""}">${label(p.window)}</span>`;
        })}</div></div>`,
      )}</div>`;
  }

  function fields(presentations: Presentation[], w: PresentationWindow | null): Raw {
    const id = w?.id ?? "nieuw";
    return html`<label for="wp-${id}">Presentatie</label><select id="wp-${id}" name="presentation_id" required>${w ? "" : html`<option value="">Kies een presentatie…</option>`}${presentations.map(
        (p) => html`<option value="${p.id}" ${p.id === w?.presentation_id ? raw("selected") : ""}>${p.name}</option>`,
      )}</select>
      <div class="row"><div><label for="wf-${id}">Van</label><input id="wf-${id}" type="time" name="time_from" value="${w?.time_from ?? ""}" required></div>
        <div><label for="wu-${id}">Tot</label><input id="wu-${id}" type="time" name="time_until" value="${w?.time_until ?? ""}" required></div>
        <div class="grow"><label>Dagen</label><div>${DAY_NAMES.map(
          (d, i) => html`<label style="display:inline-block;font-weight:400;margin:0 10px 0 0"><input type="checkbox" name="days" value="${i + 1}" ${!w || w.days.includes(i + 1) ? raw("checked") : ""}> ${d}</label>`,
        )}</div></div></div>`;
  }

  for (const kind of ["player", "group"] as const) {
    const path = kind === "player" ? "/players/:id/planning" : "/players/groups/:id/planning";

    app.get<{ Params: { id: string } }>(path, async (req, reply) => {
      const orgId = req.user!.orgId;
      const o = await loadOwner(kind, req.params.id, orgId);
      if (!o) return reply.code(404).send("Niet gevonden");
      const presentations: Presentation[] = (await db.query("SELECT id, name FROM presentations WHERE org_id = $1 ORDER BY created_at", [orgId])).rows;
      const all = await loadWindows(db, orgId);
      const mine = all.filter((w) => own(o, w));
      const fromGroup = kind === "player" ? all.filter((w) => w.group_id !== null && w.group_id === o.groupId) : [];
      const group = fromGroup.length ? (await db.query("SELECT id, name FROM player_groups WHERE id = $1", [o.groupId])).rows[0] : null;
      const presName = (id: string | null) => presentations.find((p) => p.id === id)?.name;
      return send(
        reply,
        req,
        `Dagplanning ${o.name}`,
        html`<p><a href="/players">← Spelers</a></p><h1>Dagplanning: ${o.name}</h1>
        <p class="muted">${kind === "player"
          ? html`Kies hier wanneer dit scherm een andere presentatie toont. Daarbuiten draait ${presName(o.presentationId) ? html`<strong>${presName(o.presentationId)!}</strong>, de presentatie die bij Spelers is gekozen` : "niets, want bij Spelers is geen presentatie gekozen"}.`
          : "Kies hier wanneer alle schermen in deze groep een andere presentatie tonen. Daarbuiten draait op elk scherm zijn eigen presentatie. Heeft een scherm op dat moment zelf iets in zijn dagplanning staan, dan gaat dat voor."}
          De schermen wisselen na de dia die dan speelt, ook als er geen internet is.</p>
        <div class="card">${overview(o, [...mine, ...fromGroup], presentations)}</div>
        ${group ? html`<p class="muted">Ook de planning van de groep geldt hier: ${fromGroup.map((w, i) => html`${i ? "; " : ""}${presName(w.presentation_id)} ${daysText(w.days)} ${timesText(w)}`)}. <a href="/players/groups/${group.id}/planning">Planning van ${group.name} wijzigen</a></p>` : ""}
        ${mine.length ? html`<h2>Ingepland</h2>` : ""}
        ${mine.map(
          (w) => html`<details class="card window"><summary><strong>${presName(w.presentation_id)}</strong> <span class="muted">${daysText(w.days)}, ${timesText(w)}</span></summary>
            <form method="post" action="${o.base}/${w.id}">${fields(presentations, w)}
            <p class="row"><button type="submit">Opslaan</button><button class="danger" type="submit" formnovalidate formaction="${o.base}/${w.id}/delete">Verwijderen</button></p></form></details>`,
        )}
        <h2>Presentatie inplannen</h2>
        ${presentations.length
          ? html`<form class="card" method="post" action="${o.base}">${fields(presentations, null)}
            <div class="help">Een tijd na middernacht mag: 18:00 tot 02:00 loopt door in de nacht. Twee keer dezelfde tijd betekent de hele dag.</div>
            <p><button type="submit">Inplannen</button></p></form>`
          : html`<p>Maak eerst een <a href="/presentations">presentatie</a>.</p>`}`,
      );
    });

    /** Controleert het formulier; geeft een foutmelding of de waarden terug. */
    const check = async (o: Owner, orgId: string, body: unknown, exceptId: string | null) => {
      const parsed = windowSchema.safeParse(body);
      if (!parsed.success) return "Kies een presentatie, een begin- en eindtijd en minstens één dag.";
      const pres = await db.query("SELECT 1 FROM presentations WHERE id = $1 AND org_id = $2", [parsed.data.presentation_id, orgId]);
      if (!pres.rowCount) return "Onbekende presentatie.";
      const clash = (await loadWindows(db, orgId)).find((w) => own(o, w) && w.id !== exceptId && windowsOverlap(w, parsed.data));
      if (clash) {
        const name = (await db.query("SELECT name FROM presentations WHERE id = $1", [clash.presentation_id])).rows[0].name;
        return `Dit overlapt met ${name} (${daysText(clash.days)}, ${timesText(clash)}). Pas eerst de tijden aan.`;
      }
      return parsed.data;
    };

    app.post<{ Params: { id: string } }>(path, async (req, reply) => {
      const orgId = req.user!.orgId;
      const o = await loadOwner(kind, req.params.id, orgId);
      if (!o) return reply.code(404).send("Niet gevonden");
      const w = await check(o, orgId, req.body, null);
      if (typeof w === "string") return go(reply, o.base, w);
      await db.query(
        "INSERT INTO presentation_windows (org_id, player_id, group_id, presentation_id, days, time_from, time_until) VALUES ($1, $2, $3, $4, $5, $6, $7)",
        [orgId, kind === "player" ? o.id : null, kind === "group" ? o.id : null, w.presentation_id, w.days, w.time_from, w.time_until],
      );
      return go(reply, o.base, "Ingepland.");
    });

    app.post<{ Params: { id: string; window: string } }>(`${path}/:window`, async (req, reply) => {
      const orgId = req.user!.orgId;
      const o = await loadOwner(kind, req.params.id, orgId);
      if (!o || !uuid.safeParse(req.params.window).success) return reply.code(404).send("Niet gevonden");
      const w = await check(o, orgId, req.body, req.params.window);
      if (typeof w === "string") return go(reply, o.base, w);
      const { rowCount } = await db.query(
        `UPDATE presentation_windows SET presentation_id = $4, days = $5, time_from = $6, time_until = $7
          WHERE id = $1 AND org_id = $2 AND ${kind}_id = $3`,
        [req.params.window, orgId, o.id, w.presentation_id, w.days, w.time_from, w.time_until],
      );
      if (!rowCount) return reply.code(404).send("Niet gevonden");
      return go(reply, o.base, "Opgeslagen.");
    });

    app.post<{ Params: { id: string; window: string } }>(`${path}/:window/delete`, async (req, reply) => {
      const o = await loadOwner(kind, req.params.id, req.user!.orgId);
      if (!o || !uuid.safeParse(req.params.window).success) return reply.code(404).send("Niet gevonden");
      const { rowCount } = await db.query(`DELETE FROM presentation_windows WHERE id = $1 AND org_id = $2 AND ${kind}_id = $3`, [req.params.window, req.user!.orgId, o.id]);
      if (!rowCount) return reply.code(404).send("Niet gevonden");
      return go(reply, o.base, "Uit de dagplanning gehaald.");
    });
  }
}
