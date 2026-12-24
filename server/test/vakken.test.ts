import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "../src/db.js";
import { currentPlaylist } from "../src/presentation-playlist.js";
import { planTicker, probeVideo } from "../src/render.js";
import { clipPath } from "../src/storage.js";
import { getTemplate, zoneBoxes, type LiveData } from "../src/templates.js";
import { queueFeedRefresh, renderNext } from "../src/worker.js";
import { multipart, post, setupTestApp, signup } from "./helpers.js";

const run = promisify(execFile);
let db: Db;
let app: FastifyInstance;
let server: http.Server;
let base = "";

const day = new Date().toISOString().slice(0, 10).replaceAll("-", "");
const ICS = `BEGIN:VCALENDAR\nVERSION:2.0\nBEGIN:VEVENT\nUID:a\nSUMMARY:Zwemles\nDTSTART;VALUE=DATE:${day}\nEND:VEVENT\nEND:VCALENDAR`;

function texts(el: unknown): string[] {
  if (typeof el === "string") return [el];
  if (Array.isArray(el)) return el.flatMap(texts);
  return el && typeof el === "object" ? texts((el as { props?: { children?: unknown } }).props?.children) : [];
}
const BRAND = { orgName: "Test", primary: "#0b5fa5", accent: "#96d6f2", logo: null };
const shown = (fields: Record<string, string>, data?: LiveData) => texts(getTemplate("vakken").build(fields, {}, BRAND, data)).join(" | ");

/** Grijswaarden van één beeld uit een clip, op 192x108. */
async function frame(file: string, at: number): Promise<Buffer> {
  const { stdout } = await run("ffmpeg", ["-loglevel", "error", "-ss", String(at), "-i", file, "-frames:v", "1", "-vf", "scale=192:108,format=gray", "-f", "rawvideo", "-"], { encoding: "buffer" });
  return stdout as unknown as Buffer;
}
/** Gemiddeld verschil tussen twee beelden binnen een rechthoek (op 192x108). */
function difference(a: Buffer, b: Buffer, x: number, y: number, w: number, h: number): number {
  let sum = 0;
  for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) sum += Math.abs(a[j * 192 + i]! - b[j * 192 + i]!);
  return sum / (w * h);
}

beforeAll(async () => {
  ({ db, app } = await setupTestApp());
  server = http.createServer((_req, res) => res.writeHead(200, { "content-type": "text/calendar" }).end(ICS));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.FEED_ALLOW_PRIVATE = "true";
});
afterAll(async () => {
  delete process.env.FEED_ALLOW_PRIVATE;
  server.close();
  await app.close();
  await db.end();
});

let n = 0;
async function setup() {
  const name = `Vakken ${++n}`;
  const cookie = await signup(app, name, `vakken${n}@test.nl`);
  const { rows } = await db.query("SELECT p.id, p.org_id FROM presentations p JOIN organizations o ON o.id = p.org_id WHERE o.name = $1", [name]);
  const { id: presId, org_id: orgId } = rows[0] as { id: string; org_id: string };
  await db.query("DELETE FROM slides WHERE presentation_id = $1", [presId]);
  const res = await post(app, cookie, `/presentations/${presId}/slides`, { template: "vakken", label: "Vakken" });
  const id = /\/slides\/([0-9a-f-]+)/.exec(String(res.headers.location))![1]!;
  const save = (fields: Record<string, string>, extra: Record<string, string> = {}) =>
    post(app, cookie, `/slides/${id}`, { label: "Vakken", enabled: "1", show_clock: "1", ...extra, ...Object.fromEntries(Object.entries(fields).map(([k, v]) => [`f_${k}`, v])) });
  const slide = async () => (await db.query("SELECT * FROM slides WHERE id = $1", [id])).rows[0];
  const work = async () => {
    while (await renderNext(db, orgId));
    return slide();
  };
  return { cookie, presId, orgId, id, save, slide, work };
}

describe("indeling van de vakken", () => {
  it("vult het hele scherm, met en zonder lichtkrant", () => {
    const area = (b: { w: number; h: number } | null) => (b ? b.w * b.h : 0);
    for (const portrait of [false, true])
      for (const f of [{}, { ticker: "Hallo" }, { ticker: "Hallo", side_place: "links" }]) {
        const { main, side, ticker } = zoneBoxes(f as Record<string, string>, { portrait });
        expect(area(main) + area(side) + area(ticker)).toBe(1920 * 1080);
        expect(ticker !== null).toBe("ticker" in f);
        for (const v of [main.x, main.y, main.w, main.h]) expect(v % 2).toBe(0);
      }
  });

  it("haalt alleen op wat het vak nodig heeft", () => {
    const feedOf = (f: Record<string, string>) => getTemplate("vakken").feedFor!(f)?.feed ?? null;
    expect([feedOf({}), feedOf({ side: "weer" }), feedOf({ side: "nieuws" }), feedOf({ side: "tekst" })]).toEqual(["agenda", "weather", "news", null]);
  });

  it("telt afspraken die niet passen mee in de laatste regel", () => {
    const items = Array.from({ length: 12 }, (_, i) => ({ time: `${8 + i}:00 – ${9 + i}:00`, title: `Afspraak ${i + 1} met een wat langere omschrijving erbij`, location: "Zaal 1" }));
    const text = shown({}, { agenda: { days: [{ label: "Vandaag", items }], more: 3 } });
    const visible = items.filter((i) => text.includes(i.title)).length;
    expect(visible).toBeGreaterThan(2);
    expect(visible).toBeLessThan(12);
    expect(text).toContain(`En nog ${12 - visible + 3} afspraken`);
  });

  it("houdt in de lichtkrant ruimte vrij voor de klok", () => {
    const box = (clock: string | null) => getTemplate("vakken").ticker!({ ticker: "Hallo" }, BRAND, clock)!.box;
    expect(box(null)).toMatchObject({ x: 0, w: 1920 });
    expect(box("top-right")).toMatchObject({ x: 0, w: 1920 });
    expect(box("footer").x).toBe(0);
    expect(box("footer").w).toBeLessThan(1700);
    expect(box("bottom-left").x).toBeGreaterThan(200);
  });
});

describe("lichtkrant", () => {
  it("gaat precies een heel aantal keer rond als dat kan", () => {
    for (const [textW, seconds] of [[900, 10], [2489, 30], [700, 45]] as const) {
      const p = planTicker(textW, 1920, seconds);
      expect(p.loop).toBeGreaterThanOrEqual(textW);
      const travel = seconds * 30 * p.step;
      expect(travel - Math.round(travel / p.loop) * p.loop).toBeLessThan(Math.round(travel / p.loop) + 1);
      expect(p.tooLong).toBe(false);
    }
  });
  it("meldt het als niet de hele tekst voorbijkomt", () => {
    expect(planTicker(3000, 1920, 10).tooLong).toBe(false);
    expect(planTicker(9000, 1920, 10).tooLong).toBe(true);
  });
});

describe("dia met vakken", () => {
  it("maakt één clip met video, agenda en lichtkrant", async () => {
    const t = await setup();
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "vakken-"));
    await run("ffmpeg", ["-y", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc2=s=640x360:r=25:d=4", "-pix_fmt", "yuv420p", path.join(dir, "v.mp4")]);
    const mp = multipart({ field: "file", filename: "v.mp4", type: "video/mp4", data: await fs.readFile(path.join(dir, "v.mp4")) });
    await app.inject({ method: "POST", url: "/media", headers: { cookie: t.cookie, ...mp.headers }, payload: mp.payload });
    const video = (await db.query("SELECT id FROM media WHERE org_id = $1 AND mime LIKE 'video/%'", [t.orgId])).rows[0].id as string;
    await t.save({ video, side: "agenda", ical_url: `${base}/a.ics`, ticker: "Welkom bij ons\nTot ziens" });
    const s = await t.work();
    expect(s).toMatchObject({ render_status: "done", render_error: null, clip_duration_ms: 4000 });
    const file = clipPath(s.clip_sha);
    expect(await probeVideo(file)).toMatchObject({ width: 1920, height: 1080 });
    // De video en de lichtkrant bewegen, het vak ernaast staat stil.
    const [a, b] = [await frame(file, 1), await frame(file, 2.5)];
    expect(difference(a, b, 0, 0, 130, 94)).toBeGreaterThan(2);
    expect(difference(a, b, 0, 98, 190, 9)).toBeGreaterThan(2);
    expect(difference(a, b, 136, 2, 54, 90)).toBeLessThan(1);
    expect((await currentPlaylist(db, t.presId, t.orgId, "Europe/Amsterdam")).slides.map((x) => x.id)).toEqual([t.id]);

    // Opnieuw ophalen zonder nieuws: dezelfde clip.
    await db.query("UPDATE slides SET data_refreshed_at = now() - interval '31 minutes' WHERE id = $1", [t.id]);
    expect(await queueFeedRefresh(db, t.orgId)).toBe(1);
    expect((await t.work()).clip_sha).toBe(s.clip_sha);
  });

  it("werkt zonder video, ververst eigen tekst niet en ruimt de oude clip op", async () => {
    const t = await setup();
    await t.save({ side: "tekst", side_title: "Welkom", side_body: "Eerste versie" }, { duration_s: "3" });
    const first = await t.work();
    expect(first).toMatchObject({ render_status: "done", clip_duration_ms: 3000 });
    await db.query("UPDATE slides SET data_refreshed_at = now() - interval '1 day' WHERE id = $1", [t.id]);
    expect(await queueFeedRefresh(db, t.orgId)).toBe(0);
    await t.save({ side: "tekst", side_title: "Welkom", side_body: "Tweede versie" }, { duration_s: "3" });
    const second = await t.work();
    expect(second.clip_sha).not.toBe(first.clip_sha);
    await expect(fs.stat(clipPath(first.clip_sha))).rejects.toThrow();
    await fs.stat(clipPath(second.clip_sha));
  });

  it("duurt lang genoeg voor de hele lichtkrant, of meldt dat hij te lang is", async () => {
    const t = await setup();
    const ticker = "Dit is een lange lichtkrant met veel tekst die in tien seconden niet voorbij kan komen. ".repeat(3);
    await t.save({ side: "tekst", side_body: "Hallo", ticker });
    const auto = await t.work();
    expect(auto.render_error).toBeNull();
    expect(auto.clip_duration_ms).toBeGreaterThan(20_000);
    await t.save({ side: "tekst", side_body: "Hallo", ticker }, { duration_s: "4" });
    expect(await t.work()).toMatchObject({ clip_duration_ms: 4000, render_error: expect.stringContaining("lichtkrant is te lang") });
  });

  it("maakt de dia opnieuw als de klok verandert", async () => {
    const t = await setup();
    await t.save({ side: "tekst", side_body: "Hallo", ticker: "Welkom" }, { duration_s: "3" });
    const before = await t.work();
    await post(app, t.cookie, `/presentations/${t.presId}/clock`, { clock_enabled: "1", clock_position: "footer" });
    expect((await t.slide()).render_status).toBe("pending");
    expect((await t.work()).clip_sha).not.toBe(before.clip_sha);
  });

  it("zegt wat er mist als de agenda nog niet is ingevuld, en toont dat in het voorbeeld", async () => {
    const t = await setup();
    await t.save({});
    expect(await t.work()).toMatchObject({ render_status: "error", render_error: expect.stringContaining("iCal-link") });
    const live = await post(app, t.cookie, `/slides/${t.id}/live-preview.png`, { f_side: "agenda" });
    expect(live.headers["content-type"]).toBe("image/png");
  });
});
