/**
 * "Zelf indelen": maakt van een gewone dia de velden van een vrije dia (zie free.ts), met alle
 * onderdelen op de plek waar ze op die dia al stonden.
 */
import { freeCanvas, freeItem, itemsFor, type FreeItem } from "./free.js";
import { measureSlide, type PlacedNode } from "./render.js";
import type { SatoriFont } from "./fonts.js";
import { STYLE_FIELDS, canvas, getTemplate, pick, type Brand, type ResolvedImages, type SlideFields } from "./templates.js";

/** Soorten dia's met een knop "Zelf indelen". De andere tonen gegevens van buiten of zijn schermvullend. */
export const CONVERTIBLE = ["info", "lijst", "mededeling", "foto", "kader"];

const box = (n: PlacedNode) => ({ x: Math.floor(n.x), y: Math.floor(n.y), w: Math.ceil(n.w) + 1, h: Math.ceil(n.h) + 1 });

/**
 * `own` zijn de velden van de dia zelf, `fields` die inclusief de opmaak uit de huisstijl.
 * `images` moeten de echte afbeeldingen zijn, want zonder foto staat de tekst op een andere plek.
 */
export async function toFree(template: string, own: SlideFields, fields: SlideFields, images: ResolvedImages, brand: Brand, fonts?: SatoriFont[]): Promise<SlideFields> {
  const def = getTemplate(template);
  const portrait = !!brand.portrait;
  const { w: W, h: H } = canvas(brand);
  // De indeling van een vrije dia staat altijd in tv-maten; op een klein scherm is de dia op een kleiner vlak opgemaakt.
  const k = freeCanvas(portrait).w / W;
  const items: FreeItem[] = [];
  const out: SlideFields = {};
  const add = (i: Parameters<typeof freeItem>[0]) => items.push(freeItem(k === 1 ? i : { ...i, x: i.x! * k, y: i.y! * k, w: i.w! * k, h: i.h! * k, ...(i.size ? { size: Math.round(i.size * k) } : {}) }));

  if (template === "foto") {
    // Een foto over het hele scherm heeft geen achtergrond, streep of balk.
    Object.assign(out, { bg: "hoofdkleur", side_bar: "nee", footer: "nee" });
    if (fields.image) {
      out.image1 = fields.image;
      add({ type: "image", x: 0, y: 0, w: W, h: H, src: "image1", frame: false });
    }
    if (fields.caption) {
      const pos = pick(fields, def.fields.find((f) => f.name === "caption_pos")!);
      const pad = portrait ? 64 : 100;
      const mid = pos === "midden";
      const h = mid ? H : 260;
      const y = pos === "onder" ? H - h : 0;
      add({ type: "shape", x: 0, y, w: W, h, color: "#000000", opacity: mid ? 35 : 55, corners: "recht" });
      add({ type: "title", x: pad, y, w: W - 2 * pad, h, text: fields.caption, size: mid ? (portrait ? 96 : 110) : 64, color: "wit", valign: "midden", align: mid ? "midden" : "links" });
    }
  } else {
    for (const f of STYLE_FIELDS) if (own[f.name] && f.name !== "panel") out[f.name] = own[f.name]!;
    const centered = template === "mededeling";
    if (centered) {
      Object.assign(out, { side_bar: "nee", footer: "nee" });
      // De mededeling heeft standaard de hoofdkleur als achtergrond, een vrije dia een lichte.
      if (pick(fields, def.fields.find((f) => f.name === "bg")!) === "standaard") out.bg = "hoofdkleur";
    }
    const align = centered ? "midden" : "links";
    for (const n of await measureSlide(template, fields, images, brand, fonts)) {
      const b = box(n);
      const size = Number(n.style.fontSize ?? 48);
      const color = n.style.color === "#ffffff" ? "wit" : "donker";
      switch (n.key) {
        case "panel": {
          const dark = fields.panel === "donker";
          add({ type: "shape", ...b, color: dark ? "#0a1423" : "#ffffff", opacity: dark ? 60 : 94 });
          break;
        }
        case "title":
          // Op een mededeling heeft de kop de tekstkleur, op de andere dia's de kopkleur.
          add({ type: "title", ...b, text: fields.title ?? fields.headline ?? "", size, align, color: centered ? color : "auto" });
          break;
        case "body":
          add({
            type: "text",
            ...b,
            text: (fields.body ?? fields.subline ?? "").split(/\n+/).map((p) => p.trim()).filter(Boolean).join("\n\n"),
            size,
            align,
          });
          break;
        case "list":
          add({ type: "list", ...b, text: fields.lines ?? "", size });
          break;
        case "footnote":
          add({ type: "text", ...b, text: fields.footnote ?? "", size, color: /^#[0-9a-f]{6}$/i.test(String(n.style.color)) ? String(n.style.color) : "auto" });
          break;
        case "bar":
          add({ type: "shape", ...b, w: Math.round(n.w), h: Math.round(n.h), color: "accent", corners: "rond" });
          break;
        case "logo":
          add({ type: "logo", ...b });
          break;
        case "image": {
          const fit = def.videoFrame && fields.fit === "passend" ? "passend" : "vullen";
          const place = { x: Math.round(n.x), y: Math.round(n.y), w: Math.round(n.w), h: Math.round(n.h), fit } as const;
          if (def.videoFrame && fields.video) {
            out.video = fields.video;
            add({ type: "video", ...place });
          } else {
            if (fields.image) out.image1 = fields.image;
            add({ type: "image", ...place, src: fields.image ? "image1" : null });
          }
          break;
        }
      }
    }
  }
  out.layout = JSON.stringify({ portrait, items });
  // Door dezelfde controle als bij opslaan: alles binnen de dia, video bovenop.
  out.layout = JSON.stringify({ portrait, items: itemsFor(out.layout, portrait) });
  return out;
}
