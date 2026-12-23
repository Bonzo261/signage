import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import { promisify } from "node:util";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { addDays, countdownDays, daysUntil, isDay } from "../src/countdown.js";
import type { Db } from "../src/db.js";
import { pagesThatFit, parsePages } from "../src/pdf.js";
import { currentPlaylist } from "../src/presentation-playlist.js";
import { probeVideo } from "../src/render.js";
import { exportPresentation, importPresentation } from "../src/routes/transfer.js";
import { clipPath, mediaPath, previewPath } from "../src/storage.js";
import { getTemplate, qrSvg, qrText } from "../src/templates.js";
import { queueNewDay, renderNext, renderNextDay } from "../src/worker.js";
import { multipart, post, setupTestApp, signup } from "./helpers.js";

const run = promisify(execFile);
const TZ = "Europe/Amsterdam";
let db: Db;
let app: FastifyInstance;

/** Kleine pdf met zoveel liggende pagina's; elke pagina een eigen grijstint. */
function makePdf(pages: number): Buffer {
  const objs = ["<</Type/Catalog/Pages 2 0 R>>", `<</Type/Pages/Count ${pages}/Kids[${Array.from({ length: pages }, (_, i) => `${3 + i * 2} 0 R`).join(" ")}]>>`];
  for (let i = 0; i < pages; i++) {
    const draw = `${(i + 1) / (pages + 1)} g 0 0 320 180 re f`;
    objs.push(`<</Type/Page/Parent 2 0 R/MediaBox[0 0 320 180]/Contents ${4 + i * 2} 0 R>>`, `<</Length ${draw.length}>>stream\n${draw}\nendstream`);
  }
  let out = "%PDF-1.4\n";
  const at = objs.map((o, i) => {
    const pos = out.length;
    out += `${i + 1} 0 obj${o}endobj\n`;
    return pos;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${at.map((p) => `${String(p).padStart(10, "0")} 00000 n \n`).join("")}trailer<</Size ${objs.length + 1}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(out, "latin1");
}

/** Alle tekst op een dia, in volgorde. */
function texts(el: unknown): string[] {
  if (typeof el === "string") return [el];
  if (Array.isArray(el)) return el.flatMap(texts);
  return el && typeof el === "object" ? texts((el as { props?: { children?: unknown } }).props?.children) : [];
}

const BRAND = { orgName: "Test", primary: "#0b5fa5", accent: "#96d6f2", logo: null };
const countdown = (fields: Record<string, string>, today: string) => texts(getTemplate("aftellen").build({ footer: "nee", ...fields }, {}, BRAND, { today })).join(" ");

let n = 0;
async function setup() {
  const name = `Nieuw ${++n}`;
  const cookie = await signup(app, name, `nieuw${n}@test.nl`);
  const { rows } = await db.query("SELECT p.id, p.org_id FROM presentations p JOIN organizations o ON o.id = p.org_id WHERE o.name = $1", [name]);
  const presId = rows[0].id as string;
  const orgId = rows[0].org_id as string;
  await db.query("DELETE FROM slides WHERE presentation_id = $1", [presId]);
  const add = async (template: string, fields: Record<string, string>) => {
    const res = await post(app, cookie, `/presentations/${presId}/slides`, { template, label: template });
    const id = /\/slides\/([0-9a-f-]+)/.exec(String(res.headers.location))![1]!;
    await save(id, fields);
    return id;
  };
  const save = (id: string, fields: Record<string, string>) =>
    post(app, cookie, `/slides/${id}`, { label: "Dia", enabled: "1", duration_s: "3", ...Object.fromEntries(Object.entries(fields).map(([k, v]) => [`f_${k}`, v])) });
  const slide = async (id: string) => (await db.query("SELECT * FROM slides WHERE id = $1", [id])).rows[0];
  const upload = async (filename: string, data: Buffer) => {
    const mp = multipart({ field: "file", filename, type: "application/pdf", data });
    const res = await app.inject({ method: "POST", url: "/media", headers: { cookie, ...mp.headers }, payload: mp.payload });
    return decodeURIComponent(String(res.headers.location));
  };
  const work = async () => {
    while (await renderNext(db, orgId));
    while (await renderNextDay(db, orgId));
  };
  const shown = async () => (await currentPlaylist(db, presId, orgId, TZ)).slides.map((s) => s.clip_sha);
  return { cookie, presId, orgId, add, save, slide, upload, work, shown };
}

beforeAll(async () => {
  ({ db, app } = await setupTestApp());
});
afterAll(async () => {
  await app.close();
  await db.end();
});

describe("rekenen met dagen", () => {
  it("telt kalenderdagen, ook over de zomertijd en de jaarwisseling", () => {
    expect(daysUntil("2027-01-02", "2026-12-30")).toBe(3);
    expect(daysUntil("2026-03-30", "2026-03-28")).toBe(2);
    expect(daysUntil("2026-03-01", "2026-03-02")).toBe(-1);
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect([isDay("2026-02-28"), isDay("2026-02-30"), isDay("morgen"), isDay(undefined)]).toEqual([true, false, false, false]);
  });

  it("maakt clips voor vandaag en zeven dagen vooruit, maar niet na de datum", () => {
    expect(countdownDays({ date: "2026-06-30" }, "2026-06-01")).toHaveLength(8);
    expect(countdownDays({ date: "2026-06-03" }, "2026-06-01")).toEqual(["2026-06-01", "2026-06-02", "2026-06-03"]);
    expect(countdownDays({ date: "2026-05-31" }, "2026-06-01")).toEqual([]);
    expect(countdownDays({}, "2026-06-01")).toEqual([]);
  });

  it("schrijft enkelvoud, meervoud en de dag zelf goed", () => {
    const f = { event: "diplomazwemmen", date: "2026-06-06" };
    expect(countdown(f, "2026-06-01")).toBe("Nog 5 dagen tot diplomazwemmen zaterdag 6 juni");
    expect(countdown({ ...f, show_date: "nee" }, "2026-06-05")).toBe("Nog 1 dag tot diplomazwemmen");
    expect(countdown({ ...f, unit: "nachtjes", show_date: "nee" }, "2026-06-04")).toBe("Nog 2 nachtjes slapen tot diplomazwemmen");
    expect(countdown(f, "2026-06-06")).toBe("Vandaag is het zover! diplomazwemmen");
    expect(countdown({ ...f, today_text: "Succes allemaal!" }, "2026-06-06")).toBe("Succes allemaal!");
  });
});

describe("aftel-dia op het scherm", () => {
  beforeEach(() => {
    // Alleen de klok; timers (ook die van de database) lopen gewoon door.
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-06-01T12:00:00+02:00") });
    return () => vi.useRealTimers();
  });

  it("wisselt om middernacht naar de clip die al klaarstaat, en verdwijnt na de datum", async () => {
    const o = await setup();
    const id = await o.add("aftellen", { event: "diplomazwemmen", date: "2026-06-03" });
    await o.work();
    const s = await o.slide(id);
    expect(Object.keys(s.day_clips).sort()).toEqual(["2026-06-01", "2026-06-02", "2026-06-03"]);
    expect(new Set(Object.values(s.day_clips)).size).toBe(3);
    expect(await o.shown()).toEqual([s.day_clips["2026-06-01"]]);

    // Eén minuut voor en na middernacht, zonder dat de worker iets gedaan heeft.
    vi.setSystemTime(new Date("2026-06-01T23:59:00+02:00"));
    expect(await o.shown()).toEqual([s.day_clips["2026-06-01"]]);
    vi.setSystemTime(new Date("2026-06-02T00:01:00+02:00"));
    expect(await o.shown()).toEqual([s.day_clips["2026-06-02"]]);

    // De worker zet het voorbeeld op vandaag, zonder nieuwe clip, en ruimt die van gisteren op.
    expect(await queueNewDay(db, o.orgId)).toBe(1);
    await o.work();
    const next = await o.slide(id);
    expect(next.clip_sha).toBe(s.day_clips["2026-06-02"]);
    expect(Object.keys(next.day_clips).sort()).toEqual(["2026-06-02", "2026-06-03"]);
    await expect(fs.stat(clipPath(s.day_clips["2026-06-01"]))).rejects.toThrow();
    expect(await queueNewDay(db, o.orgId)).toBe(0);

    vi.setSystemTime(new Date("2026-06-04T00:01:00+02:00"));
    expect(await o.shown()).toEqual([]);
  });

  it("toont liever niets dan een verkeerd aantal dagen, en niets zonder datum", async () => {
    const o = await setup();
    const id = await o.add("aftellen", { event: "de vakantie", date: "2026-07-20" });
    const empty = await o.add("aftellen", { event: "iets", date: "2026-02-30" });
    await o.work();
    expect((await o.slide(empty)).fields.date).toBeUndefined();
    expect(await o.shown()).toEqual([(await o.slide(id)).clip_sha]);
    // Worker heeft twee weken stilgestaan.
    vi.setSystemTime(new Date("2026-06-15T12:00:00+02:00"));
    expect(await o.shown()).toEqual([]);
  });

  it("maakt na een wijziging alle dagen opnieuw en ruimt de oude clips op", async () => {
    const o = await setup();
    const id = await o.add("aftellen", { event: "zomerfeest", date: "2026-06-02" });
    await o.work();
    const old = Object.values((await o.slide(id)).day_clips) as string[];
    await o.save(id, { event: "winterfeest", date: "2026-06-02" });
    await o.work();
    const now = Object.values((await o.slide(id)).day_clips) as string[];
    expect(now).toHaveLength(2);
    for (const sha of old) {
      expect(now).not.toContain(sha);
      await expect(fs.stat(clipPath(sha))).rejects.toThrow();
    }
  });

  it("werkt als dezelfde dia in twee presentaties staat; verwijderen in de ene laat de andere heel", async () => {
    const o = await setup();
    const id = await o.add("aftellen", { event: "het schoolfeest", date: "2026-06-02" });
    const second = (await db.query("INSERT INTO presentations (org_id, name) VALUES ($1, 'Kantine') RETURNING id", [o.orgId])).rows[0].id;
    await post(app, o.cookie, `/slides/${id}/presentations`, { presentation_id: second });
    await o.work();
    const other = (await db.query("SELECT day_clips FROM slides WHERE presentation_id = $1", [second])).rows[0];
    expect(Object.keys(other.day_clips).sort()).toEqual(["2026-06-01", "2026-06-02"]);
    await post(app, o.cookie, `/slides/${id}/delete`, {});
    vi.setSystemTime(new Date("2026-06-02T00:01:00+02:00"));
    const { slides } = await currentPlaylist(db, second, o.orgId, TZ);
    expect(slides.map((s) => s.clip_sha)).toEqual([other.day_clips["2026-06-02"]]);
    await fs.stat(clipPath(slides[0]!.clip_sha!));
  });

  it("laat een speler ook de clips van de komende dagen downloaden, maar niet die van een ander", async () => {
    const o = await setup();
    const id = await o.add("aftellen", { event: "het toernooi", date: "2026-06-02" });
    await o.work();
    const sha = (await o.slide(id)).day_clips["2026-06-02"];
    const get = async (orgId: string) => {
      const reg = (await app.inject({ method: "POST", url: "/api/player/register", payload: {} })).json();
      await db.query("UPDATE players SET org_id = $2 WHERE id = $1", [reg.playerId, orgId]);
      return (await app.inject({ method: "GET", url: `/api/player/clips/${sha}.mp4`, headers: { authorization: `Bearer ${reg.secret}` } })).statusCode;
    };
    expect(await get(o.orgId)).toBe(200);
    expect(await get((await setup()).orgId)).toBe(404);
  });
});

describe("QR-code", () => {
  it("zet https:// voor een los adres en laat andere tekst staan", () => {
    expect(qrText(" www.dialoop.nl/aanmelden ")).toBe("https://www.dialoop.nl/aanmelden");
    expect(qrText("http://test.nl")).toBe("http://test.nl");
    expect(qrText("mailto:info@test.nl")).toBe("mailto:info@test.nl");
    expect(qrText("info@test.nl")).toBe("info@test.nl");
    expect(qrText("Tafel 12")).toBe("Tafel 12");
  });

  it("heeft een witte rand van vier blokjes", () => {
    // 21 blokjes voor de kleinste code, plus twee keer vier.
    expect(qrSvg("A")).toContain('viewBox="0 0 29 29"');
  });

  it("komt als dia op het scherm; een te lange link geeft een melding op de dia", async () => {
    const o = await setup();
    const id = await o.add("qr", { url: "www.dialoop.nl", title: "Scan mij" });
    await o.work();
    expect((await o.slide(id)).render_status).toBe("done");
    const long = texts(getTemplate("qr").build({ url: `https://test.nl/${"a".repeat(300)}` }, {}, BRAND));
    expect(long.join(" ")).toContain("te lang");
  });
});

describe("pdf", () => {
  it("leest een keuze van pagina's", () => {
    expect(parsePages("", 3)).toEqual([1, 2, 3]);
    expect(parsePages("1-2, 5", 9)).toEqual([1, 2, 5]);
    expect(parsePages("2-99999", 4)).toEqual([2, 3, 4]);
    expect(() => parsePages("7", 3)).toThrow("3 pagina's");
    expect(() => parsePages("een", 3)).toThrow("geen pagina");
  });

  it("toont de gekozen pagina's na elkaar, elk even lang", async () => {
    const o = await setup();
    expect(await o.upload("rooster.pdf", makePdf(3))).toContain("Geüpload");
    const media = (await db.query("SELECT id, mime, stored_name FROM media WHERE org_id = $1", [o.orgId])).rows[0];
    expect(media.mime).toBe("application/pdf");
    const id = await o.add("pdf", { pdf: media.id });
    await o.work();
    let s = await o.slide(id);
    expect([s.render_status, s.render_error, s.clip_duration_ms]).toEqual(["done", null, 9000]);
    const info = await probeVideo(clipPath(s.clip_sha));
    expect([info!.width, info!.height]).toEqual([1920, 1080]);
    expect(Math.abs(info!.durationMs - 9000)).toBeLessThan(150);
    // Midden in elke pagina een andere grijstint: 1/4, 2/4 en 3/4.
    const shade = async (at: string) =>
      Number((await run("ffmpeg", ["-loglevel", "error", "-ss", at, "-i", clipPath(s.clip_sha), "-frames:v", "1", "-vf", "scale=1:1,format=gray", "-f", "rawvideo", "-"], { encoding: "buffer" })).stdout[0]);
    const [a, b, c] = [await shade("1.5"), await shade("4.5"), await shade("7.5")];
    expect(a).toBeLessThan(b - 30);
    expect(b).toBeLessThan(c - 30);

    await o.save(id, { pdf: media.id, pages: "2" });
    await o.work();
    s = await o.slide(id);
    expect(s.clip_duration_ms).toBe(3000);
    await o.save(id, { pdf: media.id, pages: "8" });
    await o.work();
    expect((await o.slide(id)).render_error).toContain("de pdf heeft 3 pagina's");
    expect((await fs.stat(previewPath(id))).size).toBeGreaterThan(0);
  });

  it("beperkt het aantal pagina's tot wat er in tien minuten past, en hoogstens dertig", () => {
    expect([pagesThatFit(10, 600), pagesThatFit(60, 600), pagesThatFit(400, 600)]).toEqual([30, 10, 1]);
  });

  it("weigert een kapotte pdf", async () => {
    const o = await setup();
    expect(await o.upload("kapot.pdf", Buffer.from("%PDF-1.4\nonzin"))).toContain("kan niet worden gelezen");
  });

  it("gaat mee in een export", async () => {
    const o = await setup();
    await o.upload("folder.pdf", makePdf(1));
    const media = (await db.query("SELECT id, stored_name FROM media WHERE org_id = $1", [o.orgId])).rows[0];
    await o.add("pdf", { pdf: media.id });
    const other = await setup();
    const presId = await importPresentation(db, other.orgId, (await exportPresentation(db, o.orgId, o.presId))!, { applyBrand: false });
    const { rows } = await db.query("SELECT m.stored_name, m.mime, s.enabled FROM slides s JOIN media m ON m.id = (s.fields->>'pdf')::uuid WHERE s.presentation_id = $1", [presId]);
    expect([rows[0].mime, rows[0].enabled]).toEqual(["application/pdf", true]);
    expect(await fs.readFile(mediaPath(rows[0].stored_name))).toEqual(await fs.readFile(mediaPath(media.stored_name)));
  });
});
