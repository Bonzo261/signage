import fs from "node:fs";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "../src/db.js";
import { clipPath, previewPath } from "../src/storage.js";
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

const get = (url: string, cookie: string) => app.inject({ method: "GET", url, headers: { cookie } });
const fill = (label: string, title: string) => ({ label, f_title: title, enabled: "1", duration_s: "3", show_from: "", show_until: "", show_clock: "1" });

describe("dia verwijderen", () => {
  it("kan elke dia vanuit de lijst verwijderen en ruimt filmpje, voorbeeld en opmerkingen op", async () => {
    const cookie = await signup(app, "Wisschool", "w@wis.nl");
    const { rows: pres } = await db.query("SELECT p.id, p.org_id FROM presentations p JOIN organizations o ON o.id = p.org_id WHERE o.name = 'Wisschool'");
    const first = (await db.query("SELECT id FROM slides WHERE presentation_id = $1 AND template = 'info' ORDER BY position LIMIT 1", [pres[0].id])).rows[0];
    await post(app, cookie, `/slides/${first.id}/duplicate`, {});
    await post(app, cookie, `/slides/${first.id}/duplicate`, {});
    const { rows: slides } = await db.query("SELECT id FROM slides WHERE presentation_id = $1 AND template = 'info' ORDER BY position", [pres[0].id]);
    const [a, b, c] = slides as Array<{ id: string }>;
    // b en c hebben precies dezelfde inhoud en dus hetzelfde filmpje.
    await post(app, cookie, `/slides/${a!.id}`, fill("Welkom", "Welkom"));
    await post(app, cookie, `/slides/${b!.id}`, fill("Zelfde 1", "Zelfde"));
    await post(app, cookie, `/slides/${c!.id}`, fill("Zelfde 2", "Zelfde"));
    while (await renderNext(db, pres[0].org_id));
    const sha = async (id: string) => (await db.query("SELECT clip_sha FROM slides WHERE id = $1", [id])).rows[0]?.clip_sha as string;
    const shaA = await sha(a!.id);
    const shaB = await sha(b!.id);
    expect(shaB).toBe(await sha(c!.id));
    expect(fs.existsSync(clipPath(shaA))).toBe(true);

    // In de lijst staat bij elke dia een knop Verwijderen met bevestiging, ook bij een dia die uit staat.
    const page = await get(`/presentations/${pres[0].id}`, cookie);
    const total = (await db.query("SELECT count(*)::int AS n FROM slides WHERE presentation_id = $1", [pres[0].id])).rows[0].n;
    expect(page.body.split(`action="/slides/`).filter((p) => p.split('"')[0]!.endsWith("/delete")).length).toBe(total);
    expect(page.body).toContain("Dia “Welkom” verwijderen?");

    // Een open opmerking over dia a wordt afgehandeld en blijft bewaard.
    const share = await post(app, cookie, `/presentations/${pres[0].id}/shares`, { label: "Directie", duration: "7d", scope: "tv" });
    expect(share.statusCode).toBe(303);
    const { rows: sh } = await db.query("SELECT token FROM presentation_shares WHERE presentation_id = $1", [pres[0].id]);
    const res = await app.inject({
      method: "POST",
      url: `/bekijk/${sh[0].token}/opmerkingen`,
      headers: { "content-type": "application/json" },
      payload: { slideId: a!.id, name: "Els", text: "Tikfout" },
    });
    expect(res.statusCode).toBeLessThan(300);

    const del = await post(app, cookie, `/slides/${a!.id}/delete`, {});
    expect(del.statusCode).toBe(303);
    expect((await db.query("SELECT 1 FROM slides WHERE id = $1", [a!.id])).rowCount).toBe(0);
    expect(fs.existsSync(clipPath(shaA))).toBe(false);
    expect(fs.existsSync(previewPath(a!.id))).toBe(false);
    const { rows: comments } = await db.query("SELECT slide_id, slide_label, resolved_at FROM share_comments WHERE presentation_id = $1", [pres[0].id]);
    expect(comments).toHaveLength(1);
    expect(comments[0]).toMatchObject({ slide_id: null, slide_label: "Welkom" });
    expect(comments[0].resolved_at).not.toBeNull();

    // Een filmpje dat een andere dia nog gebruikt, blijft staan.
    await post(app, cookie, `/slides/${b!.id}/delete`, {});
    expect(fs.existsSync(clipPath(shaB))).toBe(true);
    await post(app, cookie, `/slides/${c!.id}/delete`, {});
    expect(fs.existsSync(clipPath(shaB))).toBe(false);
  });

  it("kan geen dia van een andere organisatie verwijderen", async () => {
    await signup(app, "Eigenaar", "e@eig.nl");
    const ander = await signup(app, "Ander", "a@and.nl");
    const { rows } = await db.query("SELECT s.id FROM slides s JOIN organizations o ON o.id = s.org_id WHERE o.name = 'Eigenaar' LIMIT 1");
    expect((await post(app, ander, `/slides/${rows[0].id}/delete`, {})).statusCode).toBe(404);
    expect((await db.query("SELECT 1 FROM slides WHERE id = $1", [rows[0].id])).rowCount).toBe(1);
  });
});
