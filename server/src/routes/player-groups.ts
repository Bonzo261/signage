import crypto from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Db } from "../db.js";
import { html, raw, type Raw } from "../views.js";
import { go, uuid } from "./common.js";
import type { PlayerCommand } from "./player.js";

/**
 * Spelers groeperen, bijvoorbeeld per locatie: kopjes op de pagina Spelers en acties voor alle
 * schermen van een groep tegelijk. Alle paden vallen onder /players en zijn dus alleen voor beheerders.
 */

export type PlayerGroup = { id: string; name: string };
type GroupPlayer = { group_id: string | null; presentation_id: string | null; online: boolean | null };

/** Opdrachten die voor een hele groep zin hebben. */
const GROUP_COMMANDS = {
  "tv-on": { button: "Tv's nu aan" },
  "tv-off": { button: "Tv's nu uit", confirm: "Alle tv's in deze groep uitzetten? Ze gaan weer aan bij het volgende aan-moment van hun schema, of met Tv's nu aan." },
  restart: { button: "Spelers herstarten", confirm: "Alle spelers in deze groep herstarten? De schermen zijn dan een paar seconden zwart." },
  reboot: { button: "Apparaten opnieuw opstarten", confirm: "Alle apparaten in deze groep opnieuw opstarten? De schermen zijn dan ongeveer een minuut zwart." },
} satisfies Partial<Record<PlayerCommand, { button: string; confirm?: string }>>;
type GroupCommand = keyof typeof GROUP_COMMANDS;

const screens = (n: number) => (n === 1 ? "1 scherm" : `${n} schermen`);

export async function loadGroups(db: Db, orgId: string): Promise<PlayerGroup[]> {
  return (await db.query("SELECT id, name FROM player_groups WHERE org_id = $1 ORDER BY lower(name)", [orgId])).rows;
}

/** Bestaat deze groep binnen de organisatie? Geen groep (null) mag altijd. */
export async function ownGroup(db: Db, orgId: string, groupId: string | null): Promise<boolean> {
  if (!groupId) return true;
  return Boolean((await db.query("SELECT 1 FROM player_groups WHERE id = $1 AND org_id = $2", [groupId, orgId])).rowCount);
}

export const groupOptions = (groups: PlayerGroup[], selected: string | null) =>
  html`<option value="">Geen groep</option>${groups.map((g) => html`<option value="${g.id}" ${g.id === selected ? raw("selected") : ""}>${g.name}</option>`)}`;

/** De spelerskaarten, onder een kopje per groep. Zonder groepen gewoon onder elkaar. */
export function groupedPlayers<P extends GroupPlayer>(groups: PlayerGroup[], players: P[], presentations: Array<{ id: string; name: string }>, card: (pl: P) => Raw): Raw {
  if (!groups.length) return html`${players.map(card)}`;
  const loose = players.filter((pl) => !pl.group_id);
  const count = (list: P[]) => {
    const online = list.filter((pl) => pl.online).length;
    return html`<span class="badge ${online === list.length ? "ok" : "err"}">${online} van ${list.length} online</span>`;
  };
  return html`${groups.map((g) => {
    const mine = players.filter((pl) => pl.group_id === g.id);
    return html`<details class="pgroup" open><summary><h2>${g.name}</h2>${mine.length ? count(mine) : ""}</summary>
      ${mine.length ? html`${groupActions(g, mine, presentations)}${mine.map(card)}` : html`<p class="muted">Nog geen schermen in deze groep. Kies bij een speler deze groep en sla op.</p>`}</details>`;
  })}
  ${loose.length ? html`<details class="pgroup" open><summary><h2>Zonder groep</h2>${count(loose)}</summary>${loose.map(card)}</details>` : ""}`;
}

function groupActions(g: PlayerGroup, players: GroupPlayer[], presentations: Array<{ id: string; name: string }>): Raw {
  // Hebben alle schermen dezelfde presentatie, dan staat die voorgeselecteerd.
  const same = players.every((pl) => pl.presentation_id === players[0]!.presentation_id) ? players[0]!.presentation_id : null;
  return html`<details class="opts group-actions"><summary>Alles in ${g.name} tegelijk (${screens(players.length)})</summary>
    <form method="post" action="/players/groups/${g.id}/presentation"><label for="gp-${g.id}">Presentatie op alle schermen</label>
      <div class="row"><div class="grow"><select id="gp-${g.id}" name="presentation_id" required>
        ${same ? "" : html`<option value="">Kies een presentatie…</option>`}${presentations.map((p) => html`<option value="${p.id}" ${p.id === same ? raw("selected") : ""}>${p.name}</option>`)}</select></div>
        <button type="submit">Op alle schermen zetten</button></div></form>
    <div class="help"><a href="/players/groups/${g.id}/planning">Dagplanning van ${g.name}</a>: op vaste tijden een andere presentatie op alle schermen.</div>
    <form method="post" action="/players/groups/${g.id}/command" class="row" style="margin-top:12px">${(Object.keys(GROUP_COMMANDS) as GroupCommand[]).map((c) => {
      const cmd: { button: string; confirm?: string } = GROUP_COMMANDS[c];
      return html`<button class="secondary" type="submit" name="type" value="${c}" ${cmd.confirm ? html`onclick="return confirm(${JSON.stringify(cmd.confirm)})"` : ""}>${cmd.button}</button>`;
    })}</form></details>`;
}

/** Groepen maken, hernoemen en verwijderen (onderdeel van de pagina Spelers). */
export function groupsSection(groups: PlayerGroup[]): Raw {
  return html`<h2>Groepen</h2>
    <div class="card"><p class="muted" style="margin-top:0">Zet schermen bij elkaar, bijvoorbeeld per locatie. Je kiest de groep bij de speler. Daarna zet je in één keer een presentatie op alle schermen van de groep.</p>
      ${groups.map(
        (g) => html`<form class="row" style="margin-bottom:8px" method="post" action="/players/groups/${g.id}"><div class="grow"><input type="text" name="name" value="${g.name}" aria-label="Naam van groep ${g.name}" required maxlength="100"></div>
          <button class="secondary" type="submit">Hernoemen</button>
          <button class="danger" type="submit" formnovalidate formaction="/players/groups/${g.id}/delete" onclick="return confirm('Groep verwijderen? De schermen blijven gekoppeld en spelen gewoon door.')">Verwijderen</button></form>`,
      )}
      <form class="row" method="post" action="/players/groups"><div class="grow"><input type="text" name="name" placeholder="Bijvoorbeeld Locatie Drunen" aria-label="Naam van de nieuwe groep" required maxlength="100"></div>
        <button type="submit">Groep maken</button></form></div>`;
}

const nameSchema = z.object({ name: z.string().trim().min(1).max(100) });

export async function playerGroupRoutes(app: FastifyInstance, { db }: { db: Db }) {
  app.post("/players/groups", async (req, reply) => {
    const body = nameSchema.safeParse(req.body);
    if (!body.success) return go(reply, "/players", "Vul een naam in voor de groep.");
    const { rowCount } = await db.query("INSERT INTO player_groups (org_id, name) VALUES ($1, $2) ON CONFLICT DO NOTHING", [req.user!.orgId, body.data.name]);
    if (!rowCount) return go(reply, "/players", `Er is al een groep ${body.data.name}.`);
    return go(reply, "/players", `Groep ${body.data.name} gemaakt. Kies hem nu bij de spelers die erbij horen.`);
  });

  app.post<{ Params: { id: string } }>("/players/groups/:id", async (req, reply) => {
    if (!uuid.safeParse(req.params.id).success) return reply.code(404).send("Niet gevonden");
    const body = nameSchema.safeParse(req.body);
    if (!body.success) return go(reply, "/players", "Vul een naam in voor de groep.");
    const orgId = req.user!.orgId;
    if (!(await ownGroup(db, orgId, req.params.id))) return reply.code(404).send("Niet gevonden");
    try {
      await db.query("UPDATE player_groups SET name = $3 WHERE id = $1 AND org_id = $2", [req.params.id, orgId, body.data.name]);
    } catch (err) {
      if ((err as { code?: string }).code !== "23505") throw err;
      return go(reply, "/players", `Er is al een groep ${body.data.name}.`);
    }
    return go(reply, "/players", "Opgeslagen.");
  });

  app.post<{ Params: { id: string } }>("/players/groups/:id/delete", async (req, reply) => {
    if (!uuid.safeParse(req.params.id).success) return reply.code(404).send("Niet gevonden");
    const { rowCount } = await db.query("DELETE FROM player_groups WHERE id = $1 AND org_id = $2", [req.params.id, req.user!.orgId]);
    if (!rowCount) return reply.code(404).send("Niet gevonden");
    return go(reply, "/players", "Groep verwijderd. De schermen staan nu bij Zonder groep.");
  });

  app.post<{ Params: { id: string } }>("/players/groups/:id/presentation", async (req, reply) => {
    const { id } = req.params;
    const orgId = req.user!.orgId;
    if (!uuid.safeParse(id).success || !(await ownGroup(db, orgId, id))) return reply.code(404).send("Niet gevonden");
    const presId = uuid.safeParse((req.body as Record<string, string> | undefined)?.presentation_id);
    if (!presId.success) return go(reply, "/players", "Kies een presentatie.");
    const pres = (await db.query("SELECT name FROM presentations WHERE id = $1 AND org_id = $2", [presId.data, orgId])).rows[0];
    if (!pres) return go(reply, "/players", "Onbekende presentatie.");
    const { rowCount } = await db.query("UPDATE players SET presentation_id = $3 WHERE group_id = $1 AND org_id = $2", [id, orgId, presId.data]);
    return go(reply, "/players", `${pres.name} staat klaar voor ${screens(rowCount ?? 0)}; ze schakelen binnen een halve minuut om.`);
  });

  app.post<{ Params: { id: string } }>("/players/groups/:id/command", async (req, reply) => {
    const { id } = req.params;
    const orgId = req.user!.orgId;
    if (!uuid.safeParse(id).success || !(await ownGroup(db, orgId, id))) return reply.code(404).send("Niet gevonden");
    const type = String((req.body as Record<string, string> | undefined)?.type ?? "");
    if (!Object.hasOwn(GROUP_COMMANDS, type)) return go(reply, "/players", "Onbekende opdracht.");
    const command = { id: crypto.randomUUID(), type, at: new Date().toISOString() };
    const { rowCount } = await db.query("UPDATE players SET command = $3 WHERE group_id = $1 AND org_id = $2", [id, orgId, command]);
    return go(reply, "/players", `${GROUP_COMMANDS[type as GroupCommand].button}: ${screens(rowCount ?? 0)} in deze groep. Schermen die online zijn doen dit binnen een halve minuut, de andere zodra ze weer online zijn.`);
  });
}
