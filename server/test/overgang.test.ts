import { execFileSync } from "node:child_process";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "../src/db.js";
import { clipPath } from "../src/storage.js";
import { renderNext } from "../src/worker.js";
import { post, setupTestApp, signup } from "./helpers.js";

let db: Db;
let app: FastifyInstance;

beforeAll(async () => {
  ({ db, app } = await setupTestApp());
});
afterAll(async () => {
  await app.close();
  await db.end();
});

/** Gemiddelde helderheid (0-255) van het eerste beeld van een clip. */
function firstFrameLuma(file: string): number {
  const raw = execFileSync("ffmpeg", ["-loglevel", "error", "-i", file, "-frames:v", "1", "-vf", "scale=64:36,format=gray", "-f", "rawvideo", "-"]);
  return raw.reduce((sum, v) => sum + v, 0) / raw.length;
}

describe("overgang tussen dia's", () => {
  it("is standaard via zwart en kan per presentatie op direct", async () => {
    const cookie = await signup(app, "Overgangschool", "o@overgang.nl");
    const { rows: pres } = await db.query(
      "SELECT p.id, p.org_id, p.name, p.default_duration_s, p.transition FROM presentations p JOIN organizations o ON o.id = p.org_id WHERE o.name = 'Overgangschool'",
    );
    const p = pres[0];
    expect(p.transition).toBe("fade");
    const slide = (await db.query("SELECT id FROM slides WHERE presentation_id = $1 AND template = 'info' ORDER BY position LIMIT 1", [p.id])).rows[0];
    await db.query("UPDATE slides SET render_status = 'done' WHERE presentation_id = $1 AND id <> $2", [p.id, slide.id]);
    while (await renderNext(db, p.org_id));
    const clip = async () => (await db.query("SELECT clip_sha, render_hash FROM slides WHERE id = $1", [slide.id])).rows[0];
    const before = await clip();
    expect(firstFrameLuma(clipPath(before.clip_sha))).toBeLessThan(20);

    const page = await app.inject({ method: "GET", url: `/presentations/${p.id}`, headers: { cookie } });
    expect(page.body).toContain("Overgang tussen dia's");

    const res = await post(app, cookie, `/presentations/${p.id}`, { name: p.name, default_duration_s: String(p.default_duration_s), orientation: "liggend", transition: "direct" });
    expect(res.statusCode).toBe(303);
    expect((await db.query("SELECT transition FROM presentations WHERE id = $1", [p.id])).rows[0].transition).toBe("direct");
    while (await renderNext(db, p.org_id));
    const after = await clip();
    expect(after.render_hash).not.toBe(before.render_hash);
    expect(firstFrameLuma(clipPath(after.clip_sha))).toBeGreaterThan(40);

    // Terug naar via zwart: dezelfde hash als eerst, dus geen onnodig nieuw filmpje voor bestaande presentaties.
    await post(app, cookie, `/presentations/${p.id}`, { name: p.name, default_duration_s: String(p.default_duration_s), orientation: "liggend", transition: "fade" });
    while (await renderNext(db, p.org_id));
    expect((await clip()).render_hash).toBe(before.render_hash);

    // De overgang gaat mee in een export.
    const exp = await app.inject({ method: "GET", url: `/presentations/${p.id}/export.json`, headers: { cookie } });
    expect(JSON.parse(exp.body).presentation.transition).toBe("fade");
  });
});
