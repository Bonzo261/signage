import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import zlib from "node:zlib";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "../src/db.js";
import type { FreeItem } from "../src/free.js";
import { parseXml } from "../src/pptx-package.js";
import { previewPath } from "../src/storage.js";
import { renderNext } from "../src/worker.js";
import { multipart, setupTestApp, signup } from "./helpers.js";

const run = promisify(execFile);
let db: Db;
let app: FastifyInstance;
let dir: string;
let cookie: string;
let photo: Buffer;
let video: Buffer;

beforeAll(async () => {
  ({ db, app } = await setupTestApp());
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "signage-pptx-test-"));
  cookie = await signup(app, "Pptx", "pptx@test.nl");
  // Links rood, rechts blauw, zodat bijsnijden te zien is.
  photo = await ffmpeg("foto.jpg", ["-i", "color=c=red:size=200x200", "-f", "lavfi", "-i", "color=c=blue:size=200x200", "-filter_complex", "hstack", "-frames:v", "1"]);
  video = await ffmpeg("film.mp4", ["-i", "color=c=lime:size=640x360:rate=30:duration=2", "-pix_fmt", "yuv420p"]);
});
afterAll(async () => {
  await app.close();
  await db.end();
  await fs.rm(dir, { recursive: true, force: true });
});

async function ffmpeg(name: string, args: string[]) {
  await run("ffmpeg", ["-y", "-loglevel", "error", "-f", "lavfi", ...args, path.join(dir, name)]);
  return fs.readFile(path.join(dir, name));
}

/** Zip zonder compressie; genoeg om een .pptx na te maken. */
function zip(files: Record<string, string | Buffer>): Buffer {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content);
    const meta = Buffer.alloc(26);
    meta.writeUInt16LE(20, 0);
    meta.writeUInt32LE(zlib.crc32(data), 10);
    meta.writeUInt32LE(data.length, 14);
    meta.writeUInt32LE(data.length, 18);
    meta.writeUInt16LE(name.length, 22);
    const local = Buffer.concat([Buffer.from("PK\x03\x04"), meta, Buffer.from(name), data]);
    const tail = Buffer.alloc(14);
    tail.writeUInt32LE(offset, 10);
    central.push(Buffer.concat([Buffer.from("PK\x01\x02\x14\x00"), meta, tail, Buffer.from(name)]));
    parts.push(local);
    offset += local.length;
  }
  const dirBytes = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.write("PK\x05\x06", "latin1");
  end.writeUInt16LE(central.length, 8);
  end.writeUInt16LE(central.length, 10);
  end.writeUInt32LE(dirBytes.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, dirBytes, end]);
}

const NS = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
const rels = (list: Array<[id: string, type: string, target: string]>) =>
  `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list.map(([id, type, target]) => `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/>`).join("")}</Relationships>`;
// 6350 EMU is één pixel op een dia van 12192000 breed.
const PX = 6350;
const xfrm = (x: number, y: number, w: number, h: number, tag = "a:xfrm", extra = "") => `<${tag} ${extra}><a:off x="${x * PX}" y="${y * PX}"/><a:ext cx="${w * PX}" cy="${h * PX}"/></${tag}>`;
const sp = (o: { ph?: string; pr?: string; body?: string; bodyPr?: string }) =>
  `<p:sp><p:nvSpPr><p:cNvPr id="1" name="x"/><p:cNvSpPr/><p:nvPr>${o.ph ? `<p:ph ${o.ph}/>` : ""}</p:nvPr></p:nvSpPr><p:spPr>${o.pr ?? ""}</p:spPr>${o.body ? `<p:txBody><a:bodyPr ${o.bodyPr ?? ""}/><a:lstStyle/>${o.body}</p:txBody>` : ""}</p:sp>`;
const para = (text: string, rPr = "", pPr = "") => `<a:p>${pPr}<a:r><a:rPr ${rPr}/><a:t>${text}</a:t></a:r></a:p>`;
const solid = (c: string) => `<a:solidFill>${c.length === 6 ? `<a:srgbClr val="${c}"/>` : `<a:schemeClr val="${c}"/>`}</a:solidFill>`;
const rect = (x: number, y: number, w: number, h: number, c: string) => sp({ pr: `${xfrm(x, y, w, h)}<a:prstGeom prst="rect"/>${solid(c)}` });
const pic = (box: string, o: { crop?: string; nv?: string } = {}) =>
  `<p:pic><p:nvPicPr><p:cNvPr id="2" name="x"/><p:cNvPicPr/><p:nvPr>${o.nv ?? ""}</p:nvPr></p:nvPicPr><p:blipFill><a:blip r:embed="img"/>${o.crop ?? ""}<a:stretch/></p:blipFill><p:spPr>${box}<a:prstGeom prst="rect"/></p:spPr></p:pic>`;
const cSld = (shapes: string, bg = "") => `<p:cSld>${bg}<p:spTree><p:nvGrpSpPr/><p:grpSpPr/>${shapes}</p:spTree></p:cSld>`;

type SlideXml = { shapes: string; attrs?: string; after?: string; rels?: Array<[string, string, string]> };
function pptx(slides: SlideXml[], o: { size?: [number, number]; master?: string } = {}): Buffer {
  const files: Record<string, string | Buffer> = {
    "ppt/presentation.xml": `<p:presentation ${NS}><p:sldIdLst>${slides.map((_, i) => `<p:sldId id="${256 + i}" r:id="s${i}"/>`).join("")}</p:sldIdLst><p:sldSz cx="${(o.size?.[0] ?? 1920) * PX}" cy="${(o.size?.[1] ?? 1080) * PX}"/></p:presentation>`,
    "ppt/_rels/presentation.xml.rels": rels(slides.map((_, i) => [`s${i}`, "slide", `slides/slide${i + 1}.xml`])),
    "ppt/slideLayouts/slideLayout1.xml": `<p:sldLayout ${NS}>${cSld(sp({ ph: 'type="body" idx="7"', pr: xfrm(100, 300, 1500, 500) }))}</p:sldLayout>`,
    "ppt/slideLayouts/_rels/slideLayout1.xml.rels": rels([["m", "slideMaster", "../slideMasters/slideMaster1.xml"]]),
    "ppt/slideMasters/slideMaster1.xml": `<p:sldMaster ${NS}>${cSld(
      sp({ ph: 'type="title"', pr: xfrm(100, 50, 1700, 160) }) + sp({ ph: 'type="body"', pr: xfrm(0, 0, 10, 10) }) + (o.master ?? ""),
      `<p:bg><p:bgPr>${solid("bg2")}</p:bgPr></p:bg>`,
    )}<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2"/><p:txStyles>
      <p:titleStyle><a:lvl1pPr algn="ctr"><a:defRPr sz="4400">${solid("accent1")}</a:defRPr></a:lvl1pPr></p:titleStyle>
      <p:bodyStyle><a:lvl1pPr><a:buChar char="•"/><a:defRPr sz="2800">${solid("tx1")}</a:defRPr></a:lvl1pPr></p:bodyStyle></p:txStyles></p:sldMaster>`,
    "ppt/slideMasters/_rels/slideMaster1.xml.rels": rels([["t", "theme", "../theme/theme1.xml"]]),
    "ppt/theme/theme1.xml": `<a:theme ${NS}><a:themeElements><a:clrScheme name="x"><a:dk1><a:srgbClr val="112233"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1><a:lt2><a:srgbClr val="EEF4FA"/></a:lt2><a:accent1><a:srgbClr val="0057A3"/></a:accent1></a:clrScheme></a:themeElements></a:theme>`,
    "ppt/media/foto.jpg": photo,
    "ppt/media/film.mp4": video,
  };
  slides.forEach((s, i) => {
    files[`ppt/slides/slide${i + 1}.xml`] = `<p:sld ${NS} ${s.attrs ?? ""}>${cSld(s.shapes)}${s.after ?? ""}</p:sld>`;
    files[`ppt/slides/_rels/slide${i + 1}.xml.rels`] = rels([["l", "slideLayout", "../slideLayouts/slideLayout1.xml"], ["img", "image", "../media/foto.jpg"], ...(s.rels ?? [])]);
  });
  return zip(files);
}

async function upload(data: Buffer, filename = "Mijn_presentatie.pptx") {
  const mp = multipart({ field: "file", filename, type: "application/octet-stream", data });
  const res = await app.inject({ method: "POST", url: "/presentations/import-pptx", headers: { cookie, ...mp.headers }, payload: mp.payload });
  expect(res.statusCode).toBe(303);
  const url = new URL(String(res.headers.location), "http://x");
  return { id: url.pathname.split("/")[2], msg: url.searchParams.get("msg") ?? "" };
}
type SlideRow = { id: string; label: string; template: string; enabled: boolean; duration_s: number | null; render_status: string; fields: Record<string, string>; items: FreeItem[] };
async function slidesOf(id: string | undefined): Promise<SlideRow[]> {
  const { rows } = await db.query("SELECT * FROM slides WHERE presentation_id = $1 ORDER BY position", [id]);
  return rows.map((r) => ({ ...r, items: JSON.parse(r.fields.layout).items }));
}
const mediaCount = async () => (await db.query("SELECT count(*)::int AS n FROM media")).rows[0].n as number;
async function pixel(slideId: string, x: number, y: number) {
  const { stdout } = await run("ffmpeg", ["-loglevel", "error", "-i", previewPath(slideId), "-vf", `scale=1920:1080,format=rgb24,crop=1:1:${x}:${y}`, "-frames:v", "1", "-f", "rawvideo", "-"], { encoding: "buffer" });
  return [...(stdout as unknown as Buffer)];
}
const near = (a: number[], b: number[]) => a.every((v, i) => Math.abs(v - b[i]!) < 24);

describe("PowerPoint importeren", () => {
  it("neemt tekst, kleuren en plekken over, ook die uit het model en de indeling komen", async () => {
    const { id, msg } = await upload(
      pptx([
        {
          shapes:
            sp({ ph: 'type="title"', body: para("Welkom &amp; hallo") }) +
            sp({ ph: 'idx="7"', body: para("Eerst douchen") + para("Niet rennen") + para("Let op", 'b="1"', "<a:pPr><a:buNone/></a:pPr>") }) +
            rect(200, 850, 300, 100, "FF6B4A") +
            sp({ ph: 'type="sldNum"', pr: xfrm(0, 0, 100, 50), body: para("1") }),
        },
      ]),
    );
    expect(msg).toContain("1 dia");
    const pres = (await db.query("SELECT * FROM presentations WHERE id = $1", [id])).rows[0];
    expect(pres).toMatchObject({ name: "Mijn presentatie", orientation: "liggend" });
    const [s] = await slidesOf(id);
    expect(s).toMatchObject({ label: "Welkom & hallo", template: "vrij", enabled: true, duration_s: null });
    expect(s!.fields).toMatchObject({ bg: "kleur", bg_color: "#eef4fa", footer: "nee", side_bar: "nee" });
    expect(s!.items).toHaveLength(4);
    expect(s!.items[0]).toMatchObject({ type: "title", text: "Welkom & hallo", size: 88, color: "#0057a3", align: "midden" });
    expect(s!.items[1]).toMatchObject({ type: "text", text: "• Eerst douchen\n• Niet rennen", size: 56, color: "#112233", bold: false });
    expect(s!.items[1]!.y).toBeGreaterThanOrEqual(300);
    // Een alinea met andere opmaak wordt een eigen onderdeel, direct eronder.
    expect(s!.items[2]).toMatchObject({ text: "Let op", bold: true });
    expect(s!.items[2]!.y).toBeGreaterThan(s!.items[1]!.y + 100);
    expect(s!.items[3]).toMatchObject({ type: "shape", x: 200, y: 850, w: 300, h: 100, color: "#ff6b4a", corners: "recht" });

    while (await renderNext(db)) {}
    const done = (await slidesOf(id))[0]!;
    expect(done.render_status).toBe("done");
    expect(near(await pixel(done.id, 350, 900), [255, 107, 74])).toBe(true);
    expect(near(await pixel(done.id, 1800, 1000), [238, 244, 250])).toBe(true);
  });

  it("snijdt foto's bij en bewaart dezelfde foto maar één keer", async () => {
    const before = await mediaCount();
    const right = pic(xfrm(100, 100, 400, 400), { crop: '<a:srcRect l="50000"/>' });
    const { id } = await upload(pptx([{ shapes: right + pic(xfrm(-400, 600, 800, 400)) }, { shapes: right }]));
    // De rechterhelft (blauw), en nog eens de rechterhelft omdat de andere foto half buiten de dia staat.
    expect((await mediaCount()) - before).toBe(1);
    const [a, b] = await slidesOf(id);
    expect(a!.items.map((i) => [i.type, i.x, i.y, i.w, i.h])).toEqual([["image", 100, 100, 400, 400], ["image", 0, 600, 400, 400]]);
    expect(b!.fields.image1).toBe(a!.fields.image1);
    while (await renderNext(db)) {}
    expect(near(await pixel(a!.id, 150, 300), [0, 0, 255])).toBe(true);
    expect(near(await pixel(a!.id, 50, 800), [0, 0, 255])).toBe(true);
  });

  it("maakt van een foto achter alles de achtergrond", async () => {
    const { id } = await upload(pptx([{ shapes: pic(xfrm(0, 0, 1920, 1080)) + rect(0, 900, 1920, 180, "000000") }]));
    const [s] = await slidesOf(id);
    expect(s!.fields).toMatchObject({ bg: "afbeelding", bg_dim: "geen" });
    expect(s!.fields.bg_image).toMatch(/^[0-9a-f-]{36}$/);
    expect(s!.items.map((i) => i.type)).toEqual(["shape"]);
  });

  it("neemt een video mee, en zet een tabel met twee kolommen om in een lijst", async () => {
    const cell = (t: string) => `<a:tc><a:txBody><a:bodyPr/>${para(t)}</a:txBody><a:tcPr/></a:tc>`;
    const table = `<p:graphicFrame><p:nvGraphicFramePr/>${xfrm(100, 100, 1400, 300, "p:xfrm")}<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr/><a:tblGrid><a:gridCol w="${700 * PX}"/><a:gridCol w="${700 * PX}"/></a:tblGrid>${[["Maandag", "16:00"], ["Zaterdag", "09:00"]].map((r) => `<a:tr h="${150 * PX}">${r.map(cell).join("")}</a:tr>`).join("")}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
    const { id } = await upload(
      pptx([{ shapes: table }, { shapes: pic(xfrm(400, 200, 640, 360), { nv: '<a:videoFile r:link="film"/>' }), rels: [["film", "video", "../media/film.mp4"]] }]),
    );
    const [t, v] = await slidesOf(id);
    expect(t!.items).toMatchObject([{ type: "list", text: "Maandag | 16:00\nZaterdag | 09:00" }]);
    expect(v!.items).toMatchObject([{ type: "video", x: 400, y: 200, w: 640, h: 360 }]);
    expect((await db.query("SELECT mime FROM media WHERE id = $1", [v!.fields.video])).rows[0].mime).toBe("video/mp4");
  });

  it("zet verborgen dia's uit, neemt de tijd per dia over en meldt wat niet meekan", async () => {
    const chart = `<p:graphicFrame><p:nvGraphicFramePr/>${xfrm(0, 0, 500, 500, "p:xfrm")}<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"/></a:graphic></p:graphicFrame>`;
    const { id, msg } = await upload(pptx([{ shapes: rect(0, 0, 100, 100, "FF0000"), attrs: 'show="0"' }, { shapes: chart, after: '<p:transition advTm="12000"/>' }]));
    const [a, b] = await slidesOf(id);
    expect([a!.enabled, b!.enabled, a!.duration_s, b!.duration_s]).toEqual([false, true, null, 12]);
    expect(b!.label).toBe("Dia 2");
    expect(msg).toContain("grafiek (dia 2)");
    expect(msg).toContain("Verborgen dia's staan uit (1)");
  });

  it("voegt vormen samen als er te veel zijn, laat tekst los en ruimt overbodige bestanden op", async () => {
    const before = await mediaCount();
    const arrows = Array.from({ length: 50 }, (_, i) => sp({ pr: `${xfrm(20 + 180 * (i % 10), 20 + 150 * Math.floor(i / 10), 100 + i, 60)}<a:prstGeom prst="rightArrow"/>${solid("00AA00")}` })).join("");
    const { id, msg } = await upload(pptx([{ shapes: arrows + sp({ pr: xfrm(100, 850, 900, 100), body: para("Deze kant op") }) }]));
    const [s] = await slidesOf(id);
    expect(s!.items.map((i) => [i.type, i.text])).toEqual([["image", ""], ["text", "Deze kant op"]]);
    expect((await mediaCount()) - before).toBe(1);
    expect(msg).toContain("samengevoegd");
    const files = await fs.readdir(path.join(process.env.DATA_DIR!, "media"));
    expect(files).toHaveLength(await mediaCount());
  });

  it("maakt tekst kleiner als die in ons lettertype niet in het vak past", async () => {
    const long = "Een flinke zin die in het vak van de PowerPoint nog net op drie regels paste maar bij ons niet";
    const { id } = await upload(pptx([{ shapes: sp({ pr: xfrm(100, 100, 700, 200), body: para(long, 'sz="2400"') }) }]));
    const [it] = (await slidesOf(id))[0]!.items;
    expect(it!.size).toBeLessThan(48);
    expect(it!.size).toBeGreaterThanOrEqual(28);
  });

  it("maakt van een staande PowerPoint een staande presentatie en centreert 4:3", async () => {
    const tall = await upload(pptx([{ shapes: rect(0, 0, 540, 100, "FF0000") }], { size: [1080, 1920] }));
    expect((await db.query("SELECT orientation FROM presentations WHERE id = $1", [tall.id])).rows[0].orientation).toBe("staand-rechtsom");
    expect(JSON.parse((await slidesOf(tall.id))[0]!.fields.layout!).portrait).toBe(true);
    const old = await upload(pptx([{ shapes: rect(0, 0, 100, 100, "FF0000") }], { size: [1440, 1080] }));
    expect((await slidesOf(old.id))[0]!.items[0]).toMatchObject({ x: 240, y: 0, w: 100, h: 100 });
  });

  it("weigert andere bestanden met een begrijpelijke melding", async () => {
    const before = (await db.query("SELECT count(*)::int AS n FROM presentations")).rows[0].n;
    expect((await upload(Buffer.from("d0cf11e0a1b11ae1" + "00".repeat(100), "hex"), "oud.ppt")).msg).toContain("sla het zonder wachtwoord op als .pptx");
    expect((await upload(Buffer.from("zomaar tekst"))).msg).toContain("geen PowerPoint-bestand");
    expect((await upload(zip({ "word/document.xml": "<a/>" }))).msg).toContain("geen PowerPoint-bestand");
    expect((await upload(pptx([]))).msg).toContain("geen dia's");
    expect((await upload(pptx([{ shapes: "<kapot" }]))).msg).toContain("beschadigd");
    expect((await db.query("SELECT count(*)::int AS n FROM presentations")).rows[0].n).toBe(before);
  });

  it("leest XML zonder entiteiten uit een DOCTYPE", () => {
    expect(() => parseXml('<!DOCTYPE a [<!ENTITY x "y">]><a>&x;</a>')).toThrow();
    expect(parseXml("<a><b>1</b></a>").get("b")?.text).toBe("1");
  });
});
