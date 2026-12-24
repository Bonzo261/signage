import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "../src/db.js";
import { cleanFreeFields, freeItem, initialLayout, itemsFor, parseLayout, shapeBehind } from "../src/free.js";
import { exportPresentation, exportSchema, importPresentation } from "../src/routes/transfer.js";
import { clipPath, previewPath } from "../src/storage.js";
import { templates } from "../src/templates.js";
import { renderNext } from "../src/worker.js";
import { multipart, post, setupTestApp, signup } from "./helpers.js";

const run = promisify(execFile);
let db: Db;
let app: FastifyInstance;
let dir: string;
let cookie: string;
let pres: string;
let orgId: string;
let red: string;
let video: string;

beforeAll(async () => {
  ({ db, app } = await setupTestApp());
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "signage-vrij-"));
  cookie = await signup(app, "Vrij", "vrij@test.nl");
  const { rows } = await db.query("SELECT p.id, p.org_id FROM presentations p LIMIT 1");
  pres = rows[0].id;
  orgId = rows[0].org_id;
  await db.query("DELETE FROM slides WHERE org_id = $1", [orgId]);
  red = await upload("rood.png", "image/png", ["-i", "color=c=red:size=400x300", "-frames:v", "1"]);
  video = await upload("groen.mp4", "video/mp4", ["-i", "color=c=lime:size=640x360:rate=30:duration=2", "-pix_fmt", "yuv420p"]);
});
afterAll(async () => {
  await app.close();
  await db.end();
  await fs.rm(dir, { recursive: true, force: true });
});

async function upload(filename: string, type: string, args: string[]) {
  const file = path.join(dir, filename);
  await run("ffmpeg", ["-y", "-loglevel", "error", "-f", "lavfi", ...args, file]);
  const mp = multipart({ field: "file", filename, type, data: await fs.readFile(file) });
  await app.inject({ method: "POST", url: "/media", headers: { cookie, ...mp.headers }, payload: mp.payload });
  return (await db.query("SELECT id FROM media WHERE filename = $1", [filename])).rows[0].id as string;
}

async function pixel(file: string, x: number, y: number, at?: string): Promise<number[]> {
  const { stdout } = await run(
    "ffmpeg",
    ["-loglevel", "error", ...(at ? ["-ss", at] : []), "-i", file, "-frames:v", "1", "-vf", `format=rgb24,crop=1:1:${x}:${y}`, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
    { encoding: "buffer" },
  );
  return [...(stdout as unknown as Buffer)];
}
const near = (a: number[], b: number[]) => a.every((v, i) => Math.abs(v - b[i]!) < 24);

async function add(template: string, label = template) {
  const res = await post(app, cookie, `/presentations/${pres}/slides`, { template, label });
  return /\/slides\/([0-9a-f-]+)/.exec(String(res.headers.location))![1]!;
}
const slide = async (id: string) => (await db.query("SELECT * FROM slides WHERE id = $1", [id])).rows[0];
const drain = async () => {
  while (await renderNext(db, orgId));
};
const plain = { frame_shadow: "nee", frame_corners: "recht" };
const formOf = (fields: Record<string, string>) => Object.fromEntries(Object.entries(fields).map(([k, v]) => [`f_${k}`, v]));

describe("indeling lezen", () => {
  it("houdt onderdelen binnen de dia, laat rommel weg en houdt één video over, bovenop", () => {
    const l = parseLayout(
      JSON.stringify({
        portrait: false,
        items: [
          { type: "video", x: 5, y: 5, w: 301, h: 201 },
          { type: "video", x: 0, y: 0, w: 100, h: 100 },
          { type: "title", x: 1900, y: -50, w: 500, h: 100, text: "Hoi", color: "url(x)" },
          { type: "onbekend", x: 0, y: 0, w: 10, h: 10 },
          { type: "text", x: "a", y: 0, w: 10, h: 10 },
        ],
      }),
    )!;
    expect(l.items.map((i) => i.type)).toEqual(["title", "video"]);
    expect(l.items[0]).toMatchObject({ x: 1420, y: 0, color: "auto", size: 48 });
    for (const k of ["x", "y", "w", "h"] as const) expect(l.items[1]![k] % 2).toBe(0);
    expect(parseLayout("{kapot")).toBeNull();
    expect(parseLayout("null")).toBeNull();
  });

  it("zet een indeling voor de andere stand verkleind in het midden", () => {
    const raw = JSON.stringify({ portrait: false, items: [freeItem({ type: "shape", x: 0, y: 0, w: 1920, h: 1080 })] });
    const [i] = itemsFor(raw, true);
    expect(i).toMatchObject({ x: 0, w: 1080, h: 608 });
    expect(Math.abs(i!.y - 656)).toBeLessThanOrEqual(1);
  });

  it("ruimt media op die niet meer op de dia staan", () => {
    const layout = JSON.stringify({ portrait: false, items: [freeItem({ type: "image", x: 0, y: 0, w: 100, h: 100, src: "image2" })] });
    const f = cleanFreeFields({ layout, image1: "a", image2: "b", video: "c", bg: "licht" });
    expect(Object.keys(f).sort()).toEqual(["bg", "image2", "layout"]);
  });

  it("vindt het vlak achter een tekst, maar niet een vlak ervoor of een heel doorzichtig vlak", () => {
    const shape = (opacity: number) => freeItem({ type: "shape", x: 0, y: 0, w: 500, h: 500, opacity });
    const text = freeItem({ type: "text", x: 100, y: 100, w: 100, h: 100 });
    expect(shapeBehind([shape(80), text], 1)).not.toBeNull();
    expect(shapeBehind([shape(20), text], 1)).toBeNull();
    expect(shapeBehind([text, shape(80)], 0)).toBeNull();
  });
});

describe("vrije dia", () => {
  it("begint met een indeling voor de stand van het scherm", async () => {
    const s = await slide(await add("vrij"));
    expect(s.fields.layout).toBe(initialLayout(false));
  });

  it("zet onderdelen precies op hun plek, en alleen media van de eigen organisatie", async () => {
    const id = await add("vrij");
    const layout = JSON.stringify({
      portrait: false,
      items: [
        freeItem({ type: "shape", x: 100, y: 100, w: 300, h: 200, color: "#0000ff", corners: "recht" }),
        freeItem({ type: "image", x: 1000, y: 200, w: 400, h: 300, src: "image1", frame: false }),
      ],
    });
    await post(app, cookie, `/slides/${id}`, { label: "Vrij", ...formOf({ layout, image1: red, image2: "00000000-0000-4000-8000-000000000000", ...plain }) });
    expect((await slide(id)).fields).toMatchObject({ image1: red });
    expect((await slide(id)).fields.image2).toBeUndefined();
    await drain();
    expect((await slide(id)).render_status).toBe("done");
    const png = previewPath(id);
    for (const [x, y] of [[102, 102], [397, 297]] as const) expect(near(await pixel(png, x, y), [0, 0, 255])).toBe(true);
    for (const [x, y] of [[1003, 203], [1396, 496]] as const) expect(near(await pixel(png, x, y), [255, 0, 0])).toBe(true);
    for (const [x, y] of [[96, 102], [404, 250], [995, 250], [1404, 400]] as const) expect(near(await pixel(png, x, y), [246, 248, 251])).toBe(true);

    // Media ziet dat de foto nog gebruikt wordt.
    await post(app, cookie, `/media/${red}/delete`, {});
    expect((await db.query("SELECT 1 FROM media WHERE id = $1", [red])).rowCount).toBe(1);
  });

  it("speelt een video op de gekozen plek, zo lang als de video", async () => {
    const id = await add("vrij");
    const layout = JSON.stringify({ portrait: false, items: [freeItem({ type: "video", x: 300, y: 240, w: 640, h: 360 })] });
    await post(app, cookie, `/slides/${id}`, { label: "Video", ...formOf({ layout, video, ...plain }) });
    await drain();
    const s = await slide(id);
    expect(s.render_error).toBeNull();
    expect(s.clip_duration_ms).toBe(2000);
    const clip = clipPath(s.clip_sha);
    expect(near(await pixel(clip, 310, 250, "1"), [0, 255, 0])).toBe(true);
    expect(near(await pixel(clip, 930, 590, "1"), [0, 255, 0])).toBe(true);
    expect(near(await pixel(clip, 290, 250, "1"), [246, 248, 251])).toBe(true);
    expect(near(await pixel(clip, 950, 590, "1"), [246, 248, 251])).toBe(true);
  });

  it("geeft de editor zijn script, lettertypen en de lege dia", async () => {
    const id = await add("vrij");
    const evil = JSON.stringify({ portrait: false, items: [freeItem({ type: "text", x: 0, y: 0, w: 100, h: 100, text: "</script><b>x" })] });
    await post(app, cookie, `/slides/${id}`, { label: "x", f_layout: evil });
    const page = await app.inject({ url: `/slides/${id}`, headers: { cookie } });
    expect(page.body).not.toContain("</script><b>x");
    const src = /src="(\/assets\/vrij-[0-9a-f]+\.js)"/.exec(page.body)![1]!;
    expect((await app.inject({ url: src, headers: { cookie } })).statusCode).toBe(200);
    expect((await app.inject({ url: "/slide-fonts/inter/700.woff", headers: { cookie } })).statusCode).toBe(200);
    expect((await app.inject({ url: "/slide-fonts/constructor/700.woff", headers: { cookie } })).statusCode).toBe(404);
    const stage = (await post(app, cookie, `/slides/${id}/stage.json`, { f_layout: evil, f_bg: "hoofdkleur" })).json();
    expect(stage.background).toMatch(/^data:image\/png/);
    expect(stage.ink).toBe("#ffffff");
    const other = await signup(app, "Ander", "ander@test.nl");
    expect((await post(app, other, `/slides/${id}/stage.json`, {})).statusCode).toBe(404);
    expect((await post(app, other, `/slides/${id}/free`, {})).statusCode).toBe(404);
  });

  it("gaat met afbeeldingen mee in een export en weer terug", async () => {
    const data = exportSchema.parse(JSON.parse(JSON.stringify(await exportPresentation(db, orgId, pres))));
    const copy = await importPresentation(db, orgId, data, { applyBrand: false });
    const { rows } = await db.query("SELECT fields FROM slides WHERE presentation_id = $1 AND fields ? 'image1'", [copy]);
    expect(rows).toHaveLength(1);
    expect(rows[0].fields.image1).not.toBe(red);
    expect(parseLayout(rows[0].fields.layout)!.items[1]!.src).toBe("image1");
  });
});

describe("Zelf indelen", () => {
  const cases: Array<[string, Record<string, string>]> = [
    ["info", { title: "Betalen", body: "Eerste alinea met wat tekst.\nTweede alinea.", image: "RED" }],
    ["info", { title: "Met vlak", body: "Tekst", panel: "donker", bg: "accent" }],
    ["lijst", { title: "Data", lines: "za 17 januari | A-diploma\nza 24 januari | B-diploma", footnote: "Onder voorbehoud" }],
    ["lijst", { title: "Regels", lines: "Niet rennen\nEerst douchen" }],
    ["mededeling", { headline: "Vandaag gesloten vanwege onderhoud aan het bad", subline: "Morgen zijn we er weer" }],
    ["kader", { title: "Kader", body: "Naast het kader", image: "RED", frame_border: "dik" }],
    ["kader", { title: "Video", body: "Naast de video", video: "VIDEO" }],
  ];
  /** Voorbeeld van de opgeslagen dia, zoals de editor het maakt (zonder filmpje, dus snel). */
  async function preview(id: string, name: string) {
    const res = await post(app, cookie, `/slides/${id}/live-preview.png`, formOf((await slide(id)).fields));
    const file = path.join(dir, name);
    await fs.writeFile(file, res.rawPayload);
    return file;
  }

  for (const orientation of ["liggend", "staand-rechtsom", "klein"])
    it.each(cases)(`ziet er hetzelfde uit als het origineel (${orientation}): %s %o`, async (template, f) => {
      await db.query("UPDATE presentations SET orientation = $2 WHERE id = $1", [pres, orientation]);
      const fields = Object.fromEntries(Object.entries(f).map(([k, v]) => [k, v === "RED" ? red : v === "VIDEO" ? video : v]));
      const id = await add(template);
      await post(app, cookie, `/slides/${id}`, { label: template, ...formOf(fields) });
      const before = await slide(id);
      const res = await post(app, cookie, `/slides/${id}/free`, {});
      const copyId = /\/slides\/([0-9a-f-]+)/.exec(String(res.headers.location))![1]!;
      expect(await slide(copyId)).toMatchObject({ template: "vrij", enabled: false, position: before.position + 1 });
      expect((await slide(id)).fields).toEqual(before.fields);
      // Klein scherm: het vlak van de dia hangt af van hoeveel tekst erop staat (fitSmall).
      const size = orientation === "klein" ? "scale=1280:720:flags=area," : "";
      // Grootste gemiddelde verschil (0-255) in een vakje van 40x40; een regel die verspringt geeft 80 of meer.
      // Klein scherm: afronden op een kleiner vlak scheelt een pixel, bij grotere letters.
      const { stdout } = await run(
        "ffmpeg",
        ["-loglevel", "error", "-i", await preview(id, "a.png"), "-i", await preview(copyId, "b.png"), "-filter_complex", `[0]${size}format=gray[a];[1]${size}format=gray[b];[a][b]blend=all_mode=difference,scale=iw/40:ih/40:flags=area`, "-f", "rawvideo", "-pix_fmt", "gray", "-"],
        { encoding: "buffer" },
      );
      expect(Math.max(...(stdout as unknown as Buffer))).toBeLessThanOrEqual(orientation === "klein" ? 60 : 35);
      await db.query("UPDATE presentations SET orientation = 'liggend' WHERE id = $1", [pres]);
    });

  it("alleen bij soorten dia's die dat kunnen", async () => {
    const id = await add("weer");
    expect((await app.inject({ url: `/slides/${id}`, headers: { cookie } })).body).not.toContain("Zelf indelen");
    await post(app, cookie, `/slides/${id}/free`, {});
    expect((await db.query("SELECT 1 FROM slides WHERE label LIKE 'weer (zelf%'")).rowCount).toBe(0);
    expect(templates.vrij).toBeDefined();
  });
});
