import type { Db } from "./db.js";
import { hashPassword } from "./auth.js";

/** Basisdia's waarmee elke nieuwe organisatie begint. Ze staan uit tot de eigenaar de tekst heeft aangepast. */
export const STARTER_SLIDES: Array<{ label: string; template: string; fields: Record<string, string> }> = [
  {
    label: "Betalen",
    template: "info",
    fields: {
      title: "Betalen",
      body: "Het lesgeld betaal je per maand via automatische incasso.\nVragen over betalen? Loop even langs de balie.",
    },
  },
  {
    label: "Diplomazwemmen",
    template: "lijst",
    fields: {
      title: "Diplomazwemmen",
      lines: "Datum | A-diploma\nDatum | B-diploma\nDatum | C-diploma",
      footnote: "Toegangskaarten zijn verkrijgbaar bij de balie.",
    },
  },
  {
    label: "Huisregels",
    template: "lijst",
    fields: {
      title: "Huisregels",
      lines: "Eerst douchen, dan zwemmen\nNiet rennen op de badrand\nOuders kijken vanaf de tribune",
    },
  },
  {
    label: "Vakanties",
    template: "lijst",
    fields: {
      title: "Vakanties: geen les",
      lines: "Kerstvakantie | datum t/m datum\nVoorjaarsvakantie | datum t/m datum\nMeivakantie | datum t/m datum",
    },
  },
];

export async function createOrganization(
  db: Db,
  input: { orgName: string; userName: string; email: string; password: string; /** Bestaand account met dit e-mailadres als beheerder koppelen. */ linkExisting?: boolean },
): Promise<{ orgId: string; userId: string; presentationId: string; linked: boolean }> {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const org = await client.query("INSERT INTO organizations (name) VALUES ($1) RETURNING id", [input.orgName]);
    const orgId: string = org.rows[0].id;
    const existing = input.linkExisting ? await client.query("SELECT id FROM users WHERE email = lower($1)", [input.email]) : null;
    const user = existing?.rowCount
      ? existing
      : await client.query("INSERT INTO users (email, name, password_hash) VALUES (lower($1), $2, $3) RETURNING id", [
          input.email,
          input.userName,
          await hashPassword(input.password),
        ]);
    await client.query("INSERT INTO memberships (user_id, org_id, role) VALUES ($1, $2, 'admin')", [user.rows[0].id, orgId]);
    const pres = await client.query("INSERT INTO presentations (org_id, name) VALUES ($1, 'Hoofdscherm') RETURNING id", [orgId]);
    const presentationId: string = pres.rows[0].id;
    for (const [i, s] of STARTER_SLIDES.entries()) {
      await client.query(
        "INSERT INTO slides (org_id, presentation_id, position, label, template, fields, enabled) VALUES ($1, $2, $3, $4, $5, $6, false)",
        [orgId, presentationId, i, s.label, s.template, s.fields],
      );
    }
    await client.query("COMMIT");
    return { orgId, userId: user.rows[0].id, presentationId, linked: !!existing?.rowCount };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}
