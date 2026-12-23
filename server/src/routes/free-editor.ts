import fs from "node:fs";
import type { FastifyInstance } from "fastify";
import { sha256 } from "../auth.js";
import { BUILTIN_FONTS, CUSTOM_FONT } from "../fonts.js";
import { IMAGE_SLOTS, MAX_ITEMS, freeCanvas, type FreeItem } from "../free.js";
import { html, raw } from "../views.js";

/** De editor voor vrije dia's (zie editor/vrij.js), met een hash in het adres zodat browsers hem mogen bewaren. */
const SCRIPT = fs.readFileSync(new URL("../editor/vrij.js", import.meta.url));
export const VRIJ_EDITOR_URL = `/assets/vrij-${sha256(SCRIPT).slice(0, 12)}.js`;

export async function editorRoutes(app: FastifyInstance) {
  app.get(VRIJ_EDITOR_URL, async (_req, reply) => reply.type("text/javascript; charset=utf-8").header("cache-control", "private, max-age=31536000, immutable").send(SCRIPT));
}

type Org = { font_heading: string; font_body: string; font_regular_media_id: string | null; font_bold_media_id: string | null; logo_media_id: string | null };

/** Dezelfde lettertypekeuze als resolveFonts in fonts.ts, maar dan als @font-face voor de browser. */
function fontFaces(org: Org): string {
  const face = (family: string, weight: number, url: string) => `@font-face{font-family:${family};font-weight:${weight};src:url(${url})}`;
  const one = (family: string, choice: string) => {
    const own = choice === CUSTOM_FONT && org.font_regular_media_id;
    const key = Object.hasOwn(BUILTIN_FONTS, choice) ? choice : "inter";
    return own
      ? face(family, 400, `/media/${org.font_regular_media_id}`) + face(family, 700, `/media/${org.font_bold_media_id ?? org.font_regular_media_id}`)
      : face(family, 400, `/slide-fonts/${key}/400.woff`) + face(family, 700, `/slide-fonts/${key}/700.woff`);
  };
  return one("dia-kop", org.font_heading) + one("dia-tekst", org.font_body);
}

const css = `
main:has(.fe){max-width:1400px}
.fe{margin:16px 0}.fe-bar{display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-bottom:10px}.fe-bar button{padding:6px 12px}.fe-bar .sep{flex:1}.fe button:disabled{opacity:.45;cursor:default}
.fe-main{display:grid;grid-template-columns:minmax(0,1fr) 320px;gap:16px;align-items:start}
.fe-stage{position:relative;overflow:hidden;border-radius:8px;background:#dde3ea;user-select:none;-webkit-user-select:none;margin:0 auto;width:100%}
.fe-stage.portrait{max-width:min(100%,calc(80vh*9/16))}
.fe-canvas{position:absolute;left:0;top:0;transform-origin:0 0}.fe-bg,.fe-real{position:absolute;inset:0;width:100%;height:100%;pointer-events:none}
.fe-real{display:none}.fe-stage.real .fe-real{display:block}.fe-stage.real .fe-item>.in{visibility:hidden}.fe-stage.real .fe-item>.in.empty{visibility:visible}
.fe-item{position:absolute;cursor:move;touch-action:none;outline:0}.fe-item>.in{position:absolute;inset:0;pointer-events:none}
.fe-item .empty{display:flex;align-items:center;justify-content:center;text-align:center;border:4px dashed #7b849c;background:rgba(255,255,255,.7);color:#3c445c;font:600 30px Inter,sans-serif}
.fe-over{position:absolute;inset:0;pointer-events:none}.fe-over .hov{position:absolute;border:1px solid var(--coral)}
.fe-sel{position:absolute;border:2px solid var(--coral)}.fe-sel i{position:absolute;width:14px;height:14px;margin:-8px;background:#fff;border:2px solid var(--coral);border-radius:3px;pointer-events:auto;touch-action:none}
.fe-sel i:after{content:"";position:absolute;inset:-8px}
.fe-guide{position:absolute;background:#e0218a}.fe-guide.v{top:0;bottom:0;width:1px}.fe-guide.h{left:0;right:0;height:1px}
.fe-panel{border:1px solid var(--line);border-radius:10px;padding:12px;min-width:0}.fe-panel h3{margin:0 0 4px;font-size:16px}.fe-panel label{margin-top:10px;font-size:14px}.fe-panel textarea{min-height:96px}
.fe-panel .two{display:grid;grid-template-columns:1fr 1fr;gap:8px}.fe-panel .four{display:grid;grid-template-columns:repeat(4,1fr);gap:6px}.fe-panel .acts{display:flex;gap:6px;flex-wrap:wrap;margin-top:12px}.fe-panel .acts button{padding:5px 10px;font-size:14px}
.fe-panel .check{display:flex;gap:8px;align-items:center;font-weight:400}.fe-panel .warn{color:#8a4b00;font-weight:600;font-size:14px;margin-top:6px}
.fe-pics{display:grid;grid-template-columns:repeat(3,1fr);gap:6px;max-height:230px;overflow:auto;padding:3px}.fe-pics button{padding:0;border:2px solid var(--line);background:#fff;border-radius:6px;overflow:hidden;aspect-ratio:4/3}.fe-pics button[aria-pressed=true]{border-color:var(--coral)}.fe-pics img{width:100%;height:100%;object-fit:contain;display:block}
.fe-list{list-style:none;margin:6px 0 0;padding:0}.fe-list button{width:100%;text-align:left;background:none;border:0;color:var(--ink);font-weight:400;padding:5px 8px;border-radius:6px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:14px}.fe-list button:hover{background:var(--soft)}.fe-list button[aria-pressed=true]{background:var(--soft);font-weight:700}
@media(max-width:900px){.fe-main{grid-template-columns:minmax(0,1fr)}}
@media(max-width:700px){.fe-item{cursor:pointer;touch-action:auto}.fe-sel i{display:none}.fe-bar .add{display:none}}`;

/** De editor in het formulier van een vrije dia. De script vult f_layout, f_image1.. en f_video in. */
export function freeEditor(o: {
  slideId: string;
  portrait: boolean;
  items: Array<Omit<FreeItem, "src"> & { media: string | null }>;
  otherOrientation: boolean;
  media: Array<{ id: string; filename: string; mime: string }>;
  org: Org;
}) {
  const { w, h } = freeCanvas(o.portrait);
  const list = (kind: string) => o.media.filter((m) => m.mime.startsWith(`${kind}/`)).map((m) => ({ id: m.id, name: m.filename }));
  // JSON in een <script>: '<' escapen zodat een tekst of bestandsnaam het script niet kan afsluiten.
  const data = JSON.stringify({ ...o, org: undefined, w, h, media: undefined, images: list("image"), videos: list("video"), logo: o.org.logo_media_id, slots: IMAGE_SLOTS, maxItems: MAX_ITEMS }).replace(/</g, "\\u003c");
  const add = (type: string, label: string) => html`<button type="button" class="secondary add" data-add="${type}">+ ${label}</button>`;
  return html`<style>${raw(fontFaces(o.org) + css)}</style>
    <div class="fe" id="fe">
      ${o.otherOrientation ? html`<p class="flash">Deze indeling is gemaakt voor een ${o.portrait ? "liggend" : "staand"} scherm en staat nu verkleind op de dia. Deel hem opnieuw in en sla op.</p>` : ""}
      <div class="fe-bar">${add("title", "Titel")}${add("text", "Tekst")}${add("list", "Lijst")}${add("image", "Afbeelding")}${add("video", "Video")}${add("logo", "Logo")}${add("shape", "Vlak")}<span class="sep"></span>
        <button type="button" class="secondary" id="fe-undo" title="Ctrl+Z">Ongedaan maken</button><button type="button" class="secondary" id="fe-redo" title="Ctrl+Y">Opnieuw</button></div>
      <div class="fe-main"><div><div class="fe-stage ${o.portrait ? "portrait" : ""}" id="fe-stage" style="aspect-ratio:${w}/${h}"></div><div class="help" id="fe-note" role="status"></div></div>
        <div class="fe-panel" id="fe-panel"></div></div>
      <input type="hidden" name="f_layout">${IMAGE_SLOTS.map((s) => html`<input type="hidden" name="f_${s}">`)}<input type="hidden" name="f_video">
      <script type="application/json" id="fe-data">${raw(data)}</script>
    </div>`;
}
