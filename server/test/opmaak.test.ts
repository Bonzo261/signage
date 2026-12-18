import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "../src/db.js";
import { probeVideo, renderSlidePng } from "../src/render.js";
import { clipPath, previewPath } from "../src/storage.js";
import { luminance, resolveFields, templates } from "../src/templates.js";
import { renderNext } from "../src/worker.js";
import { multipart, post, setupTestApp, signup } from "./helpers.js";

const run = promisify(execFile);
let db: Db;
let app: FastifyInstance;
let tmpDir: string;
let PORTRAIT: Buffer;

const brand = { orgName: "Zwemschool Test", primary: "#0057a3", accent: "#96d6f2", logo: null };

beforeAll(async () => {
  ({ db, app } = await setupTestApp());
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "signage-test-"));
  const file = path.join(tmpDir, "staand.mp4");
  // Staande video (telefoon): geeft zonder bijsnijden zwarte balken op een 16:9-scherm.
  await run("ffmpeg", ["-y", "-loglevel", "error", "-f", "lavfi", "-i", "color=c=red:size=360x640:rate=30:duration=2", "-pix_fmt", "yuv420p", file]);
  PORTRAIT = await fs.readFile(file);
});
afterAll(async () => {
  await app.close();
  await db.end();
  await fs.rm(tmpDir, { recursive: true, force: true });
});

/** Gemiddelde kleur van een vlak uit een beeld van de clip, als [r, g, b]. */
async function pixel(clip: string, x: number, y: number): Promise<number[]> {
  const { stdout } = await run(
    "ffmpeg",
    ["-loglevel", "error", "-ss", "1", "-i", clip, "-frames:v", "1", "-vf", `crop=8:8:${x}:${y},scale=1:1`, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
    { encoding: "buffer" },
  );
  return [...(stdout as unknown as Buffer)];
}

/** Kleur van één pixel uit een PNG. */
async function pixelPng(file: string, x: number, y: number): Promise<number[]> {
  const { stdout } = await run("ffmpeg", ["-loglevel", "error", "-i", file, "-vf", `crop=1:1:${x}:${y}`, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { encoding: "buffer" });
  return [...(stdout as unknown as Buffer)];
}

async function setup(orgName: string, email: string) {
  const cookie = await signup(app, orgName, email);
  const { rows } = await db.query("SELECT p.id, p.org_id FROM presentations p JOIN organizations o ON o.id = p.org_id WHERE o.name = $1", [orgName]);
  const presentationId = rows[0].id as string;
  const orgId = rows[0].org_id as string;
  const mp = multipart({ field: "file", filename: "staand.mp4", type: "video/mp4", data: PORTRAIT });
  await app.inject({ method: "POST", url: "/media", headers: { cookie, ...mp.headers }, payload: mp.payload });
  const mediaId = (await db.query("SELECT id FROM media WHERE org_id = $1", [orgId])).rows[0].id as string;
  return { cookie, presentationId, orgId, mediaId };
}

async function addSlide(cookie: string, presentationId: string, template: string, label: string) {
  const res = await post(app, cookie, `/presentations/${presentationId}/slides`, { template, label });
  return /\/slides\/([0-9a-f-]+)/.exec(String(res.headers.location))![1]!;
}

async function drain(orgId: string) {
  while (await renderNext(db, orgId)) {
    /* alles renderen */
  }
}

describe("opmaakopties", () => {
  it("elk sjabloon rendert met alle achtergronden en kaderopties", async () => {
    const red = "data:image/png;base64," + (await run("ffmpeg", ["-loglevel", "error", "-f", "lavfi", "-i", "color=c=red:size=64x64", "-frames:v", "1", "-f", "image2pipe", "-c:v", "png", "-"], { encoding: "buffer" })).stdout.toString("base64");
    for (const t of Object.values(templates)) {
      for (const bg of ["standaard", "kleur", "verloop", "afbeelding"]) {
        const png = await renderSlidePng(
          t.id,
          { title: "Titel", body: "Tekst", lines: "a | b", headline: "Hallo", caption: "Foto", bg, panel: "wit", frame_border: "dik", frame_corners: "rond", layout: "links", footer: "nee" },
          { image: red, bg_image: red },
          brand,
        );
        expect(png.readUInt32BE(16)).toBe(1920);
      }
    }
  });

  it("ongeldige keuzes en kleuren (bijv. uit een import) vallen terug op de standaard", async () => {
    const png = await renderSlidePng("info", { title: "x", bg: "kleur", bg_color: "rood; drop", frame_corners: "???" }, {}, brand);
    expect(png.subarray(1, 4).toString()).toBe("PNG");
  });

  it("rekent de helderheid van een kleur uit", () => {
    expect(luminance("#000000")).toBe(0);
    expect(luminance("#ffffff")).toBeCloseTo(1);
  });

  it("de editor slaat keuzes en kleuren op en weigert ongeldige waarden", async () => {
    const { cookie, presentationId } = await setup("Opmaak", "opmaak@test.nl");
    const slideId = await addSlide(cookie, presentationId, "info", "Betalen");
    const form = await app.inject({ method: "GET", url: `/slides/${slideId}`, headers: { cookie } });
    expect(form.body).toContain("Kaders en opmaak");
    expect(form.body).toContain('type="color"');
    await post(app, cookie, `/slides/${slideId}`, {
      label: "Betalen",
      f_title: "Betalen",
      f_bg: "verloop",
      f_bg_color: "#112233",
      f_bg_color2: "geen-kleur",
      f_frame_border: "heel-dik",
      f_panel: "geen",
    });
    const { rows } = await db.query("SELECT fields FROM slides WHERE id = $1", [slideId]);
    // Ongeldige waarden worden niet opgeslagen; een gekozen opmaak wel, ook als het de standaard is.
    expect(rows[0].fields).toEqual({ title: "Betalen", bg: "verloop", bg_color: "#112233", panel: "geen" });
  });
});

describe("standaardopmaak bij Huisstijl", () => {
  it("een dia volgt de huisstijl, behalve waar hij zelf iets kiest", () => {
    const def = templates.info!;
    const org = { bg: "verloop", bg_color: "#111111", bg_color2: "#222222", footer: "nee" };
    // Oude kleur in de dia zonder eigen achtergrondkeuze: de kleuren komen uit de huisstijl.
    expect(resolveFields(def, org, { title: "x", bg_color: "#999999" })).toEqual({ title: "x", bg: "verloop", bg_color: "#111111", bg_color2: "#222222", footer: "nee" });
    // Eigen keuze in de dia, met eigen kleur.
    expect(resolveFields(def, org, { bg: "kleur", bg_color: "#999999" })).toMatchObject({ bg: "kleur", bg_color: "#999999", footer: "nee" });
    // Mededeling heeft geen balk onderin: die optie wordt niet overgenomen.
    expect(resolveFields(templates.mededeling!, org, {})).not.toHaveProperty("footer");
  });

  it("opmaak bij Huisstijl geldt voor alle dia's die hem volgen", async () => {
    const { cookie, presentationId, orgId } = await setup("Huisstijlopmaak", "huisstijl@test.nl");
    const page = await app.inject({ method: "GET", url: "/settings", headers: { cookie } });
    expect(page.body).toContain("Opmaak van dia");
    const follows = await addSlide(cookie, presentationId, "info", "Volgt");
    const own = await addSlide(cookie, presentationId, "info", "Eigen");
    await post(app, cookie, `/slides/${follows}`, { label: "Volgt", f_title: "Volgt", f_bg: "", enabled: "1" });
    await post(app, cookie, `/slides/${own}`, { label: "Eigen", f_title: "Eigen", f_bg: "kleur", f_bg_color: "#ff0000", enabled: "1" });

    const res = await post(app, cookie, "/settings/style", { f_bg: "hoofdkleur", f_footer: "nee", f_side_bar: "nee", f_frame_corners: "fout" });
    expect(decodeURIComponent(String(res.headers.location))).toContain("Opmaak opgeslagen");
    const org = (await db.query("SELECT slide_style, brand_primary FROM organizations WHERE id = $1", [orgId])).rows[0];
    expect(org.slide_style).toEqual({ bg: "hoofdkleur", footer: "nee", side_bar: "nee" });

    // De editor laat zien wat de huisstijl kiest.
    const form = await app.inject({ method: "GET", url: `/slides/${follows}`, headers: { cookie } });
    expect(form.body).toContain("Zoals bij Huisstijl (Hoofdkleur van de huisstijl)");

    await drain(orgId);
    // Rechtsonder: geen balk meer, dus de achtergrond van de dia.
    const primary = [1, 3, 5].map((i) => parseInt(org.brand_primary.slice(i, i + 2), 16));
    const follow = await pixelPng(previewPath(follows), 1800, 1040);
    follow.forEach((c, i) => expect(Math.abs(c - primary[i]!)).toBeLessThan(6));
    expect(await pixelPng(previewPath(own), 1800, 1040)).toEqual([255, 0, 0]);

    const preview = await app.inject({ method: "GET", url: "/settings/style-preview.png", headers: { cookie } });
    expect(preview.headers["content-type"]).toBe("image/png");
  });
});

describe("video zonder zwarte balken", () => {
  it("een staande video vult standaard het hele scherm", async () => {
    const { cookie, presentationId, orgId, mediaId } = await setup("Vullen", "vullen@test.nl");
    const slideId = await addSlide(cookie, presentationId, "video", "Staand");
    await post(app, cookie, `/slides/${slideId}`, { label: "Staand", f_video: mediaId, enabled: "1" });
    await drain(orgId);
    const slide = (await db.query("SELECT * FROM slides WHERE id = $1", [slideId])).rows[0];
    expect(slide.render_status).toBe("done");
    const [r, g, b] = await pixel(clipPath(slide.clip_sha), 20, 540);
    expect(r).toBeGreaterThan(180);
    expect(g! + b!).toBeLessThan(80);

    // Met "zwarte balken" is de rand wel zwart.
    await post(app, cookie, `/slides/${slideId}`, { label: "Staand", f_video: mediaId, f_fit: "zwart", enabled: "1" });
    await drain(orgId);
    const black = (await db.query("SELECT clip_sha FROM slides WHERE id = $1", [slideId])).rows[0];
    expect(Math.max(...(await pixel(clipPath(black.clip_sha), 20, 540)))).toBeLessThan(30);
  });

  it("een video speelt binnen het kader, met de dia eromheen", async () => {
    const { cookie, presentationId, orgId, mediaId } = await setup("Kader", "kader@test.nl");
    const slideId = await addSlide(cookie, presentationId, "kader", "Filmpje in kader");
    await post(app, cookie, `/slides/${slideId}`, { label: "Filmpje in kader", f_title: "Zwemles", f_video: mediaId, enabled: "1" });
    await drain(orgId);
    const slide = (await db.query("SELECT * FROM slides WHERE id = $1", [slideId])).rows[0];
    expect(slide.render_status).toBe("done");
    expect(slide.clip_duration_ms).toBe(2000);
    const clip = clipPath(slide.clip_sha);
    expect(await probeVideo(clip)).toMatchObject({ width: 1920, height: 1080 });
    expect((await fs.stat(previewPath(slideId))).size).toBeGreaterThan(1000);

    const box = templates.kader!.videoFrame!({});
    // Midden van het kader: de (rode) video, ook al is die staand en het kader breed.
    const [r, g, b] = await pixel(clip, box.x + box.w / 2, box.y + box.h / 2);
    expect(r).toBeGreaterThan(180);
    expect(g! + b!).toBeLessThan(80);
    const [lr, , lb] = await pixel(clip, box.x + 10, box.y + box.h / 2);
    expect(lr).toBeGreaterThan(180);
    expect(lb).toBeLessThan(80);
    // Buiten het kader: de lichte achtergrond van de dia.
    expect(Math.min(...(await pixel(clip, 40, 300)))).toBeGreaterThan(200);
  });
});

describe("live voorbeeld", () => {
  it("toont wijzigingen direct, zonder ze op te slaan", async () => {
    const { cookie, presentationId, orgId, mediaId } = await setup("Live", "live@test.nl");
    const slideId = await addSlide(cookie, presentationId, "info", "Live");
    const page = await app.inject({ method: "GET", url: `/slides/${slideId}`, headers: { cookie } });
    expect(page.body).toContain(`data-live-url="/slides/${slideId}/live-preview.png"`);
    // Geen automatisch herladen meer: dat zou gooien wat je aan het typen bent.
    expect(page.body).not.toContain('http-equiv="refresh"');

    const res = await post(app, cookie, `/slides/${slideId}/live-preview.png`, { label: "Live", f_title: "Nog niet opgeslagen", f_bg: "kleur", f_bg_color: "#ff0000", f_footer: "nee" });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("image/png");
    const file = path.join(tmpDir, "live.png");
    await fs.writeFile(file, res.rawPayload);
    expect(await pixelPng(file, 1800, 1040)).toEqual([255, 0, 0]);
    const { rows } = await db.query("SELECT fields, render_status FROM slides WHERE id = $1", [slideId]);
    expect(rows[0].fields).toEqual({});

    // Ook voor een video-dia (een beeld uit de video) en voor de opmaak bij Huisstijl.
    const videoSlide = await addSlide(cookie, presentationId, "kader", "Video");
    const vid = await post(app, cookie, `/slides/${videoSlide}/live-preview.png`, { label: "Video", f_video: mediaId });
    expect(vid.headers["content-type"]).toBe("image/png");
    const style = await post(app, cookie, "/settings/live-preview.png", { f_bg: "kleur", f_bg_color: "#00ff00", f_footer: "nee" });
    await fs.writeFile(file, style.rawPayload);
    expect(await pixelPng(file, 1800, 1040)).toEqual([0, 255, 0]);
    expect((await db.query("SELECT slide_style FROM organizations WHERE id = $1", [orgId])).rows[0].slide_style).toEqual({});
  });

  it("een dia van een andere organisatie geeft geen voorbeeld", async () => {
    const a = await setup("LiveA", "livea@test.nl");
    const b = await setup("LiveB", "liveb@test.nl");
    const slideId = await addSlide(a.cookie, a.presentationId, "info", "Van A");
    const res = await post(app, b.cookie, `/slides/${slideId}/live-preview.png`, { label: "x" });
    expect(res.statusCode).toBe(404);
  });
});
