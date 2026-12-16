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
