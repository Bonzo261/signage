import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.js";
import { createPool, type Db } from "../src/db.js";
import { migrate } from "../src/migrate.js";
import { ensureDirs } from "../src/storage.js";

export async function setupTestApp(): Promise<{ db: Db; app: FastifyInstance }> {
  const db = createPool();
  await db.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
  await migrate(db);
  await ensureDirs();
  const app = await buildApp(db);
  return { db, app };
}

export function form(data: Record<string, string | string[]>): string {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(data)) for (const item of ([] as string[]).concat(v)) params.append(k, item);
  return params.toString();
}

/** Maakt een organisatie via /signup en geeft de sessiecookie terug. */
export async function signup(app: FastifyInstance, orgName: string, email: string): Promise<string> {
  const res = await app.inject({
    method: "POST",
    url: "/signup",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    payload: form({ orgName, userName: "Test", email, password: "geheim-wachtwoord" }),
  });
  if (res.statusCode !== 303) throw new Error(`signup faalde: ${res.statusCode} ${res.body}`);
  const cookie = res.cookies.find((c) => c.name === "signage_session");
  if (!cookie) throw new Error("geen sessiecookie");
  return `signage_session=${cookie.value}`;
}

export async function post(app: FastifyInstance, cookie: string, url: string, data: Record<string, string | string[]>) {
  return app.inject({ method: "POST", url, headers: { cookie, "content-type": "application/x-www-form-urlencoded" }, payload: form(data) });
}

/** Inloggen en de sessiecookie teruggeven. */
export async function login(app: FastifyInstance, email: string, password: string): Promise<string | null> {
  const res = await app.inject({
    method: "POST",
    url: "/login",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    payload: form({ email, password }),
  });
  const cookie = res.cookies.find((c) => c.name === "signage_session");
  return cookie ? `signage_session=${cookie.value}` : null;
}

/** Multipart-formulier met één bestand en eventuele extra velden. */
export function multipart(file: { field: string; filename: string; type: string; data: Buffer }, fields: Record<string, string> = {}) {
  const boundary = "----signagetest" + Math.random().toString(16).slice(2);
  const parts: Buffer[] = [];
  for (const [k, v] of Object.entries(fields)) parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${file.field}"; filename="${file.filename}"\r\nContent-Type: ${file.type}\r\n\r\n`));
  parts.push(file.data, Buffer.from(`\r\n--${boundary}--\r\n`));
  return { payload: Buffer.concat(parts), headers: { "content-type": `multipart/form-data; boundary=${boundary}` } };
}
