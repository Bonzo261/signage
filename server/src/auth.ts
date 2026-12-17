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
  const { rows } = await db.query(
    `SELECT u.id, u.org_id, u.email, u.name, u.role, o.name AS org_name
       FROM sessions s JOIN users u ON u.id = s.user_id JOIN organizations o ON o.id = u.org_id
      WHERE s.token_hash = $1 AND s.expires_at > now()`,
    [sha256(token)],
  );
  const r = rows[0];
  if (!r) return null;
  return {
    id: r.id,
    orgId: r.org_id,
    email: r.email,
    name: r.name,
    role: r.role,
    orgName: r.org_name,
    platformAdmin: config.platformAdmins.includes(r.email),
  };
}

export async function deleteSession(db: Db, token: string | undefined): Promise<void> {
  if (token) await db.query("DELETE FROM sessions WHERE token_hash = $1", [sha256(token)]);
}
