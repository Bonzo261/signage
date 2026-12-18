import { config } from "./config.js";
import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import type { Db } from "./db.js";

export const SESSION_COOKIE = "signage_session";
const SESSION_DAYS = 30;

export type SessionUser = {
  /** Mag het hele platform beheren (PLATFORM_ADMINS). */
  platformAdmin?: boolean;
  id: string;
  orgId: string;
  email: string;
  name: string;
  role: "admin" | "editor";
  orgName: string;
  /** Alle organisaties waar deze gebruiker bij hoort, voor de bedrijfskiezer. */
  orgs: { id: string; name: string }[];
};

export function sha256(input: string | Buffer): string {
  return crypto.createHash("sha256").update(input).digest("hex");
}

export function randomToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString("base64url");
}

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, 12);
}

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  return bcrypt.compare(password, hash);
}

export async function createSession(db: Db, userId: string): Promise<string> {
  const token = randomToken();
  await db.query(
    `INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + make_interval(days => $3))`,
    [sha256(token), userId, SESSION_DAYS],
  );
  return token;
}

export async function getSessionUser(db: Db, token: string | undefined): Promise<SessionUser | null> {
  if (!token) return null;
  // De organisatie van de sessie, of anders de eerste waar de gebruiker (nog) bij hoort.
  const { rows } = await db.query(
    `SELECT u.id, u.email, u.name, m.org_id, m.role, o.name AS org_name, s.org_id AS session_org
       FROM sessions s JOIN users u ON u.id = s.user_id
       JOIN memberships m ON m.user_id = u.id JOIN organizations o ON o.id = m.org_id
      WHERE s.token_hash = $1 AND s.expires_at > now()
      ORDER BY (m.org_id = s.org_id) IS TRUE DESC, m.created_at, o.name`,
    [sha256(token)],
  );
  const r = rows[0];
  if (!r) return null;
  if (r.session_org !== r.org_id) await db.query("UPDATE sessions SET org_id = $2 WHERE token_hash = $1", [sha256(token), r.org_id]);
  return {
    id: r.id,
    orgId: r.org_id,
    email: r.email,
    name: r.name,
    role: r.role,
    orgName: r.org_name,
    orgs: rows.map((x) => ({ id: x.org_id, name: x.org_name })).sort((a, b) => a.name.localeCompare(b.name, "nl")),
    platformAdmin: config.platformAdmins.includes(r.email),
  };
}

/** Zet de organisatie waarmee deze sessie werkt; alleen als de gebruiker er lid van is. */
export async function switchSessionOrg(db: Db, token: string | undefined, userId: string, orgId: string): Promise<boolean> {
  if (!token) return false;
  const { rowCount } = await db.query(
    `UPDATE sessions SET org_id = $3 WHERE token_hash = $1 AND user_id = $2
        AND EXISTS (SELECT 1 FROM memberships WHERE user_id = $2 AND org_id = $3)`,
    [sha256(token), userId, orgId],
  );
  return rowCount === 1;
}

/**
 * Voegt iemand toe aan een organisatie. Bestaat het e-mailadres al, dan krijgt dat account
 * er een organisatie bij en blijft het eigen wachtwoord; anders komt er een nieuw account
 * met een tijdelijk wachtwoord.
 */
export async function addMember(
  db: Db,
  input: { orgId: string; name: string; email: string; role: "admin" | "editor" },
): Promise<{ status: "created"; password: string } | { status: "linked" } | { status: "already" }> {
  const email = input.email.trim().toLowerCase();
  const { rows } = await db.query("SELECT id FROM users WHERE email = $1", [email]);
  if (rows[0]) {
    const { rowCount } = await db.query(
      "INSERT INTO memberships (user_id, org_id, role) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING",
      [rows[0].id, input.orgId, input.role],
    );
    return rowCount ? { status: "linked" } : { status: "already" };
  }
  const password = randomToken(9);
  const user = await db.query("INSERT INTO users (email, name, password_hash) VALUES ($1, $2, $3) RETURNING id", [
    email,
    input.name,
    await hashPassword(password),
  ]);
  await db.query("INSERT INTO memberships (user_id, org_id, role) VALUES ($1, $2, $3)", [user.rows[0].id, input.orgId, input.role]);
  return { status: "created", password };
}

export async function deleteSession(db: Db, token: string | undefined): Promise<void> {
  if (token) await db.query("DELETE FROM sessions WHERE token_hash = $1", [sha256(token)]);
}
