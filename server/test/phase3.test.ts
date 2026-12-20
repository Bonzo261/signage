import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "../src/db.js";
import { probeVideo } from "../src/render.js";
import { clipPath, previewPath } from "../src/storage.js";
import { exportPresentation, importPresentation } from "../src/routes/transfer.js";
import { renderNext } from "../src/worker.js";
import { multipart, post, setupTestApp, signup } from "./helpers.js";

const run = promisify(execFile);
let db: Db;
let app: FastifyInstance;
let tmpDir: string;
let VIDEO: Buffer;

beforeAll(async () => {
  ({ db, app } = await setupTestApp());
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "signage-test-"));
  const file = path.join(tmpDir, "test.mp4");
  // Testvideo van 2 seconden, 640x360 (dus 4:3-randen niet nodig, wel opschalen).
  await run("ffmpeg", ["-y", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc=duration=2:size=640x360:rate=30", "-pix_fmt", "yuv420p", file]);
  VIDEO = await fs.readFile(file);
});
afterAll(async () => {
  await app.close();
  await db.end();
  await fs.rm(tmpDir, { recursive: true, force: true });
});

async function upload(cookie: string, filename: string, type: string, data: Buffer) {
  const mp = multipart({ field: "file", filename, type, data });
  const res = await app.inject({ method: "POST", url: "/media", headers: { cookie, ...mp.headers }, payload: mp.payload });
  return decodeURIComponent(String(res.headers.location ?? ""));
}

async function setup(orgName: string, email: string) {
  const cookie = await signup(app, orgName, email);
  const { rows } = await db.query("SELECT p.id, p.org_id FROM presentations p JOIN organizations o ON o.id = p.org_id WHERE o.name = $1", [orgName]);
  return { cookie, presentationId: rows[0].id as string, orgId: rows[0].org_id as string };
}

async function addSlide(cookie: string, presentationId: string, template: string, label: string) {
  const res = await post(app, cookie, `/presentations/${presentationId}/slides`, { template, label });
  return /\/slides\/([0-9a-f-]+)/.exec(String(res.headers.location))![1];
}

async function drain(orgId: string) {
  while (await renderNext(db, orgId)) {
    /* alles renderen */
  }
}

describe("video als dia", () => {
  it("een video uploaden slaat type en lengte op; andere bestanden worden geweigerd", async () => {
    const { cookie, orgId } = await setup("Video", "video@test.nl");
    expect(await upload(cookie, "film.mp4", "video/mp4", VIDEO)).toContain("Geüpload");
    expect(await upload(cookie, "nep.mp4", "video/mp4", Buffer.from("dit is geen video"))).toContain("Alleen PNG");
    const { rows } = await db.query("SELECT mime, duration_ms, stored_name FROM media WHERE org_id = $1", [orgId]);
    expect(rows).toHaveLength(1);
    expect(rows[0].mime).toBe("video/mp4");
    expect(rows[0].stored_name).toMatch(/\.mp4$/);
    expect(Math.abs(rows[0].duration_ms - 2000)).toBeLessThan(100);
    const page = await app.inject({ method: "GET", url: "/media", headers: { cookie } });
    expect(page.body).toContain("<video");
  });

  it("de worker maakt van een video een clip van 1920x1080, standaard zo lang als de video", async () => {
    const { cookie, presentationId, orgId } = await setup("Videodia", "dia@video.nl");
    await upload(cookie, "film.mp4", "video/mp4", VIDEO);
    const mediaId = (await db.query("SELECT id FROM media WHERE org_id = $1", [orgId])).rows[0].id;
    const slideId = await addSlide(cookie, presentationId, "video", "Filmpje");

    // In het dia-formulier staan alleen video's in de keuzelijst.
    const form = await app.inject({ method: "GET", url: `/slides/${slideId}`, headers: { cookie } });
    expect(form.body).toContain(mediaId);

    await post(app, cookie, `/slides/${slideId}`, { label: "Filmpje", f_video: mediaId, enabled: "1", duration_s: "" });
    await drain(orgId);
    let slide = (await db.query("SELECT * FROM slides WHERE id = $1", [slideId])).rows[0];
    expect(slide.render_status).toBe("done");
    expect(slide.clip_duration_ms).toBe(2000);
    const info = await probeVideo(clipPath(slide.clip_sha));
    expect(info).toMatchObject({ width: 1920, height: 1080 });
    expect(Math.abs(info!.durationMs - 2000)).toBeLessThan(150);
    expect((await fs.stat(previewPath(slideId))).size).toBeGreaterThan(1000);

    // Langere duur ingesteld: de video wordt herhaald.
    await post(app, cookie, `/slides/${slideId}`, { label: "Filmpje", f_video: mediaId, enabled: "1", duration_s: "5" });
    await drain(orgId);
    slide = (await db.query("SELECT * FROM slides WHERE id = $1", [slideId])).rows[0];
    expect(slide.clip_duration_ms).toBe(5000);
    expect(Math.abs((await probeVideo(clipPath(slide.clip_sha)))!.durationMs - 5000)).toBeLessThan(150);

    // Een video in gebruik kan niet worden verwijderd.
    const del = await post(app, cookie, `/media/${mediaId}/delete`, {});
    expect(decodeURIComponent(String(del.headers.location))).toContain("Wordt nog gebruikt in: Filmpje");
  });

  it("een afbeelding kan niet als video worden gekozen", async () => {
    const { cookie, presentationId, orgId } = await setup("Verkeerd", "fout@video.nl");
    const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=", "base64");
    await upload(cookie, "foto.png", "image/png", PNG);
    const imageId = (await db.query("SELECT id FROM media WHERE org_id = $1", [orgId])).rows[0].id;
    const slideId = await addSlide(cookie, presentationId, "video", "Geen video");
    await post(app, cookie, `/slides/${slideId}`, { label: "Geen video", f_video: imageId, enabled: "1" });
    expect((await db.query("SELECT fields FROM slides WHERE id = $1", [slideId])).rows[0].fields).toEqual({});
  });
});

describe("planning per dia", () => {
  it("dagen en tijden worden opgeslagen, getoond en gaan mee in export en import", async () => {
    const { cookie, presentationId, orgId } = await setup("Planning", "plan@test.nl");
    const slideId = await addSlide(cookie, presentationId, "mededeling", "Aquavitaal");
    const res = await post(app, cookie, `/slides/${slideId}`, {
      label: "Aquavitaal",
      f_headline: "Aquavitaal",
      enabled: "1",
      show_days: ["5", "1", "1"],
      show_time_from: "08:00",
      show_time_until: "11:00",
    });
    expect(decodeURIComponent(String(res.headers.location))).toContain("Opgeslagen");
    const slide = (await db.query("SELECT show_days, show_time_from, show_time_until FROM slides WHERE id = $1", [slideId])).rows[0];
    expect(slide).toEqual({ show_days: [1, 5], show_time_from: "08:00", show_time_until: "11:00" });

    const list = await app.inject({ method: "GET", url: `/presentations/${presentationId}`, headers: { cookie } });
    expect(list.body).toContain("alleen ma, vr");
    expect(list.body).toContain("08:00-11:00");

    // Alle dagen aangevinkt telt als "elke dag"; een ongeldige tijd wordt geweigerd.
    await post(app, cookie, `/slides/${slideId}`, { label: "Aquavitaal", show_days: ["1", "2", "3", "4", "5", "6", "7"] });
    expect((await db.query("SELECT show_days FROM slides WHERE id = $1", [slideId])).rows[0].show_days).toBeNull();
    const bad = await post(app, cookie, `/slides/${slideId}`, { label: "Aquavitaal", show_time_from: "25:00" });
    expect(decodeURIComponent(String(bad.headers.location))).toContain("Controleer");

    await post(app, cookie, `/slides/${slideId}`, { label: "Aquavitaal", f_headline: "Aquavitaal", enabled: "1", show_days: ["2"], show_time_from: "18:00" });
    await post(app, cookie, `/presentations/${presentationId}/clock`, { clock_enabled: "1", clock_position: "top-left" });
    const exported = await exportPresentation(db, orgId, presentationId);
    const aqua = exported!.slides.find((s) => s.label === "Aquavitaal")!;
    // Klok: aan bij de presentatie, uit op deze dia (geen vinkje meegestuurd); gaat mee in de export.
    expect(aqua).toMatchObject({ show_days: [2], show_time_from: "18:00", show_time_until: null, show_clock: false });
    expect(exported!.presentation).toMatchObject({ clock_enabled: true, clock_position: "top-left" });
    const newId = await importPresentation(db, orgId, exported!, { applyBrand: false });
    const imported = (await db.query("SELECT show_days, show_time_from, show_clock FROM slides WHERE presentation_id = $1 AND label = 'Aquavitaal'", [newId])).rows[0];
    expect(imported).toEqual({ show_days: [2], show_time_from: "18:00", show_clock: false });
    expect((await db.query("SELECT clock_enabled, clock_position FROM presentations WHERE id = $1", [newId])).rows[0]).toEqual({ clock_enabled: true, clock_position: "top-left" });
  });

  it("een video-dia komt zonder video binnen en staat dan uit", async () => {
    const { cookie, presentationId, orgId } = await setup("Export", "export@video.nl");
    await upload(cookie, "film.mp4", "video/mp4", VIDEO);
    const mediaId = (await db.query("SELECT id FROM media WHERE org_id = $1", [orgId])).rows[0].id;
    const slideId = await addSlide(cookie, presentationId, "video", "Filmpje");
    await post(app, cookie, `/slides/${slideId}`, { label: "Filmpje", f_video: mediaId, enabled: "1" });
    const exported = await exportPresentation(db, orgId, presentationId);
    expect(Object.keys(exported!.media)).not.toContain(mediaId);
    const newId = await importPresentation(db, orgId, exported!, { applyBrand: false });
    const slide = (await db.query("SELECT enabled, fields FROM slides WHERE presentation_id = $1 AND label = 'Filmpje'", [newId])).rows[0];
    expect(slide).toEqual({ enabled: false, fields: {} });
  });
});
