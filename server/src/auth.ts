import { config } from "./config.js";
import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import type { Db } from "./db.js";
import { hasMenu } from "./menu.js";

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
  /** De actieve organisatie heeft een menukaart of menudia: dan staat Menukaart in het menu bovenin. */
  hasMenu?: boolean;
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

/** Hash waar geen wachtwoord bij past, om ook zonder account even lang te rekenen. Moet precies 60 tekens zijn. */
export const DUMMY_HASH = `$2a$12$${"invalid".repeat(8).slice(0, 53)}`;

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
  const { rows: users } = await db.query(
    `SELECT u.id, u.email, u.name, s.org_id AS session_org
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = $1 AND s.expires_at > now()`,
    [sha256(token)],
  );
  const u = users[0];
  if (!u) return null;
  const platformAdmin = isPlatformAdmin(u.email);
  // Een platformbeheerder kan in elke organisatie werken, als beheerder, ook zonder er lid van te zijn.
  // Anderen alleen in de organisaties waar ze bij horen.
  const { rows } = await db.query(
    platformAdmin
      ? `SELECT o.id AS org_id, o.name AS org_name, 'admin' AS role, m.created_at AS member_since
           FROM organizations o LEFT JOIN memberships m ON m.org_id = o.id AND m.user_id = $1`
      : `SELECT m.org_id, o.name AS org_name, m.role, m.created_at AS member_since
           FROM memberships m JOIN organizations o ON o.id = m.org_id WHERE m.user_id = $1`,
    [u.id],
  );
  if (!rows.length) return null;
  // De organisatie van de sessie, of anders de eerste waar de gebruiker bij hoort (dan de eerste op naam).
  const r =
    rows.find((x) => x.org_id === u.session_org) ??
    [...rows].sort((a, b) => (a.member_since && b.member_since ? a.member_since - b.member_since : a.member_since ? -1 : b.member_since ? 1 : a.org_name.localeCompare(b.org_name, "nl")))[0];
  if (u.session_org !== r.org_id) await db.query("UPDATE sessions SET org_id = $2 WHERE token_hash = $1", [sha256(token), r.org_id]);
  return {
    id: u.id,
    orgId: r.org_id,
    email: u.email,
    name: u.name,
    role: r.role,
    orgName: r.org_name,
    orgs: rows.map((x) => ({ id: x.org_id, name: x.org_name })).sort((a, b) => a.name.localeCompare(b.name, "nl")),
    platformAdmin,
    hasMenu: await hasMenu(db, r.org_id),
  };
}

export function isPlatformAdmin(email: string): boolean {
  return config.platformAdmins.includes(email.toLowerCase());
}

/** Zet de organisatie waarmee deze sessie werkt: een eigen organisatie, of elke voor een platformbeheerder. */
export async function switchSessionOrg(db: Db, token: string | undefined, user: SessionUser, orgId: string): Promise<boolean> {
  if (!token) return false;
  const { rowCount } = await db.query(
    `UPDATE sessions SET org_id = $3 WHERE token_hash = $1 AND user_id = $2
        AND ${user.platformAdmin ? "EXISTS (SELECT 1 FROM organizations WHERE id = $3)" : "EXISTS (SELECT 1 FROM memberships WHERE user_id = $2 AND org_id = $3)"}`,
    [sha256(token), user.id, orgId],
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
