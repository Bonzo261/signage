/**
 * Leest een .pptx-bestand: een zip met XML-onderdelen die naar elkaar verwijzen. Dit bestand weet
 * alleen hoe je bij die onderdelen komt; wat ze betekenen staat in pptx.ts.
 */
import fs from "node:fs/promises";
import path from "node:path";
import type { Readable } from "node:stream";
import { SaxesParser } from "saxes";
import yauzl from "yauzl";

/** Fout met een melding die de gebruiker mag zien. */
export class PptxError extends Error {}

/** Grootste XML-onderdeel en grootste afbeelding na uitpakken; een grotere is geen gewone presentatie. */
const MAX_XML = 20 * 1024 * 1024;
const MAX_IMAGE = 60 * 1024 * 1024;
const MAX_DEPTH = 200;

/**
 * Een XML-element. Namen zijn zonder voorvoegsel ("sp", niet "p:sp"); attributen die naar een ander
 * onderdeel verwijzen heten "r:id", "r:embed" enzovoort, welk voorvoegsel het bestand ook gebruikt.
 */
export class Node {
  children: Node[] = [];
  text = "";
  constructor(
    readonly name: string,
    readonly attrs: Record<string, string> = {},
  ) {}

  /** Eerste kind op een pad van namen, bijvoorbeeld get("spPr", "xfrm", "off"). */
  get(...names: string[]): Node | undefined {
    let n: Node | undefined = this;
    for (const name of names) n = n?.children.find((c) => c.name === name);
    return n;
  }
  all(name: string): Node[] {
    return this.children.filter((c) => c.name === name);
  }
  /** Eerste element met deze naam, op elke diepte. */
  find(name: string): Node | undefined {
    for (const c of this.children) {
      const hit = c.name === name ? c : c.find(name);
      if (hit) return hit;
    }
    return undefined;
  }
  /** Getal uit een attribuut, of undefined als het ontbreekt of geen getal is. */
  num(attr: string): number | undefined {
    const v = this.attrs[attr];
    const n = v === undefined || v === "" ? NaN : Number(v);
    return Number.isFinite(n) ? n : undefined;
  }
  /** Ja/nee-attribuut; XML schrijft dat als 1/0 of true/false. */
  bool(attr: string): boolean | undefined {
    const v = this.attrs[attr];
    return v === undefined ? undefined : v === "1" || v === "true" || v === "on";
  }
}

export function parseXml(xml: string): Node {
  const root = new Node("");
  const stack = [root];
  const parser = new SaxesParser({ xmlns: true });
  parser.on("error", (err) => {
    throw err;
  });
  parser.on("doctype", () => {
    throw new Error("DOCTYPE hoort niet in een presentatie");
  });
  parser.on("opentag", (tag) => {
    if (stack.length > MAX_DEPTH) throw new Error("te diep genest");
    const attrs: Record<string, string> = {};
    for (const a of Object.values(tag.attributes)) attrs[a.uri.endsWith("/relationships") ? `r:${a.local}` : a.local] = a.value;
    const node = new Node(tag.local, attrs);
    stack.at(-1)!.children.push(node);
    stack.push(node);
  });
  parser.on("closetag", () => {
    const node = stack.pop()!;
    // Nieuwere onderdelen (3D, formules) hebben een vervanger die elke versie kan tonen; neem die.
    if (node.name === "AlternateContent") {
      const choice = node.all("Choice");
      // Bij een nieuw soort grafiek (cx) is de vervanger alleen een tekst dat hij niet te tonen is.
      const chart = choice.some((c) => /^cx/.test(c.attrs.Requires ?? ""));
      const branch = [...(chart ? [] : node.all("Fallback")), ...choice].find((b) => b.children.length);
      stack.at(-1)!.children.splice(-1, 1, ...(branch?.children ?? []));
    }
  });
  parser.on("text", (t) => (stack.at(-1)!.text += t));
  parser.on("cdata", (t) => (stack.at(-1)!.text += t));
  parser.write(xml).close();
  return root.children[0]!;
}

/** Verwijzing van een onderdeel naar een ander onderdeel; `part` is null bij een adres op internet. */
export type Rel = { type: string; part: string | null };

export class PptxPackage {
  private xmlCache = new Map<string, Promise<Node | null>>();
  private relCache = new Map<string, Promise<Map<string, Rel>>>();
  private constructor(
    private zip: yauzl.ZipFile,
    private entries: Map<string, yauzl.Entry>,
  ) {}

  static async open(file: string): Promise<PptxPackage> {
    const fh = await fs.open(file);
    const head = Buffer.alloc(8);
    await fh.read(head, 0, 8, 0).finally(() => fh.close());
    // Het oude .ppt-formaat, en ook een .pptx met een wachtwoord erop.
    if (head.equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])))
      throw new PptxError("Dit is een oude PowerPoint (.ppt) of een bestand met een wachtwoord. Open het in PowerPoint en sla het zonder wachtwoord op als .pptx.");
    const invalid = new PptxError("Dit is geen PowerPoint-bestand (.pptx).");
    const zip = await new Promise<yauzl.ZipFile>((resolve, reject) =>
      yauzl.open(file, { lazyEntries: true, autoClose: false }, (err, z) => (err ? reject(invalid) : resolve(z))),
    );
    const entries = new Map<string, yauzl.Entry>();
    try {
      await new Promise<void>((resolve, reject) => {
        zip.on("entry", (e: yauzl.Entry) => {
          entries.set(e.fileName.toLowerCase(), e);
          if (entries.size > 20_000) reject(invalid);
          else zip.readEntry();
        });
        zip.on("end", resolve);
        zip.on("error", () => reject(invalid));
        zip.readEntry();
      });
      const pkg = new PptxPackage(zip, entries);
      if (!pkg.has("ppt/presentation.xml")) throw invalid;
      return pkg;
    } catch (err) {
      zip.close();
      throw err;
    }
  }

  close() {
    this.zip.close();
  }
  has(part: string): boolean {
    return this.entries.has(part.toLowerCase());
  }

  stream(part: string): Promise<Readable> {
    const entry = this.entries.get(part.toLowerCase());
    if (!entry) return Promise.reject(new Error(`${part} ontbreekt`));
    return new Promise((resolve, reject) => this.zip.openReadStream(entry, (err, s) => (err ? reject(err) : resolve(s))));
  }

  /** Inhoud van een onderdeel, of null als het ontbreekt, te groot of beschadigd is. */
  async read(part: string, max = MAX_IMAGE): Promise<Buffer | null> {
    const entry = this.entries.get(part.toLowerCase());
    // yauzl controleert tijdens het uitpakken dat de inhoud niet groter is dan hier staat.
    if (!entry || entry.uncompressedSize > max) return null;
    try {
      const chunks: Buffer[] = [];
      for await (const c of await this.stream(part)) chunks.push(c as Buffer);
      return Buffer.concat(chunks);
    } catch {
      return null;
    }
  }

  xml(part: string): Promise<Node | null> {
    let hit = this.xmlCache.get(part);
    if (!hit) {
      hit = this.read(part, MAX_XML).then((buf) => {
        if (!buf) return null;
        try {
          return parseXml(new TextDecoder(buf[0] === 0xff && buf[1] === 0xfe ? "utf-16le" : "utf-8").decode(buf));
        } catch {
          return null;
        }
      });
      this.xmlCache.set(part, hit);
    }
    return hit;
  }

  /** De verwijzingen van een onderdeel, op id. */
  rels(part: string): Promise<Map<string, Rel>> {
    let hit = this.relCache.get(part);
    if (!hit) {
      hit = this.xml(path.posix.join(path.posix.dirname(part), "_rels", `${path.posix.basename(part)}.rels`)).then((node) => {
        const out = new Map<string, Rel>();
        for (const r of node?.all("Relationship") ?? []) {
          const target = r.attrs.Target ?? "";
          const external = r.attrs.TargetMode === "External";
          const abs = target.startsWith("/") ? target.slice(1) : path.posix.join(path.posix.dirname(part), target);
          out.set(r.attrs.Id ?? "", { type: (r.attrs.Type ?? "").split("/").pop()!, part: external ? null : abs });
        }
        return out;
      });
      this.relCache.set(part, hit);
    }
    return hit;
  }

  /** Het onderdeel van een bepaalde soort waar `part` naar verwijst, zoals de indeling van een dia. */
  async related(part: string, type: string): Promise<string | null> {
    for (const r of (await this.rels(part)).values()) if (r.type === type) return r.part;
    return null;
  }
}
