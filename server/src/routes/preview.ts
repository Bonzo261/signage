import fs from "node:fs";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { config } from "../config.js";
import type { Db } from "../db.js";
import { CLOCK_POSITIONS, currentPlaylist, usesClip } from "../presentation-playlist.js";
import { clipPath } from "../storage.js";
import { BRAND } from "../brand.js";
import { escapeHtml } from "../views.js";
import { uuid } from "./common.js";

/** Een clip in het voorbeeld in de browser. */
export type PreviewClip = { id: string; label: string; url: string; footer: boolean; clock: boolean };

/** Opmerking van een kijker via een deellink, zoals de kijkpagina hem toont. */
export type ReviewComment = { slideId: string | null; name: string; text: string; at: string };

export type PlayerPageOptions = {
  title: string;
  playlistUrl: string;
  clips: PreviewClip[];
  /** Plek van de klok, of null voor geen klok. */
  clock: string | null;
  screen: string;
  /** Link terug naar de beheeromgeving; null op een deellink. */
  back: { href: string; label: string } | null;
  /** Kijkpagina van een deellink: welkomstkaartje en opmerkingen per dia. */
  review?: { orgName: string; presentationName: string; commentUrl: string; comments: ReviewComment[] };
};

/** Clips van een presentatie voor het voorbeeld, met de klok zoals bij de presentatie. */
export function previewClips(slides: Array<{ id: string; label: string; clip_sha: string | null; footer: boolean; show_clock: boolean }>, clipUrl: (sha: string) => string): PreviewClip[] {
  return slides.map((s) => ({ id: s.id, label: s.label, url: clipUrl(s.clip_sha!), footer: s.footer, clock: s.show_clock }));
}

/**
 * Stuurt een clip, met ondersteuning voor Range-verzoeken: Safari (iPhone, iPad, Mac) speelt
 * video alleen af als de server stukjes van het bestand kan geven.
 */
export function sendClip(req: FastifyRequest, reply: FastifyReply, file: string, cacheControl: string) {
  const size = fs.statSync(file).size;
  reply.type("video/mp4").header("cache-control", cacheControl).header("accept-ranges", "bytes");
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? ""));
  if (m && (m[1] || m[2])) {
    let start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
    let end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
    if (start >= size || start > end) return reply.code(416).header("content-range", `bytes */${size}`).send();
    start = Math.max(0, start);
    end = Math.max(start, end);
    return reply
      .code(206)
      .header("content-range", `bytes ${start}-${end}/${size}`)
      .header("content-length", end - start + 1)
      .send(fs.createReadStream(file, { start, end }));
  }
  return reply.header("content-length", size).send(fs.createReadStream(file));
}

/**
 * De pagina die een presentatie in de browser afspeelt zoals op de tv: dezelfde clips, dezelfde
 * volgorde en de klok op dezelfde plek. Gebruikt door Voorbeeld afspelen en door deellinks.
 */
export function playerPage(o: PlayerPageOptions): string {
  const review = o.review ?? null;
  // JSON in een <script>: '<' escapen zodat een dia-naam of opmerking het script niet kan afsluiten.
  const data = JSON.stringify({
    playlistUrl: o.playlistUrl,
    clips: o.clips,
    clock: o.clock,
    screen: o.screen,
    review: review ? { commentUrl: review.commentUrl, comments: review.comments } : null,
  }).replace(/</g, "\\u003c");
  // Staand scherm: de clips staan gedraaid in een liggend beeld; hier draaien we ze terug.
  const turn = o.screen === "staand-rechtsom" ? 90 : o.screen === "staand-linksom" ? -90 : 0;
  const videoCss = turn
    ? `video{position:fixed;left:50%;top:50%;width:100vh;height:100vw;object-fit:contain;transform:translate(-50%,-50%) rotate(${turn}deg)}`
    : "video{width:100vw;height:100vh;object-fit:contain;display:block}";
  // Maten in px van de dia (1920x1080); het script schaalt ze naar het beeld van de video.
  const clockCss = o.clock
    ? `#clock{position:fixed;color:#fff;font-family:Inter,system-ui,sans-serif;font-weight:700;line-height:1;white-space:nowrap}#clock.edge{text-shadow:0 0 4px #000,0 0 4px #000,0 0 4px #000}`
    : "#clock{display:none}";
  const reviewCss = review
    ? `#panel{position:fixed;right:0;top:0;bottom:0;width:min(380px,100vw);background:#fff;color:#1d2433;font:15px/1.45 system-ui,sans-serif;box-shadow:-4px 0 24px rgba(0,0,0,.35);display:flex;flex-direction:column;transform:translateX(105%);transition:transform .2s;z-index:3}
#panel.open{transform:none}#panel header{display:flex;align-items:center;gap:8px;padding:14px 16px;border-bottom:1px solid #e3e6ec}#panel header strong{flex:1}
#panel .list{flex:1;overflow:auto;padding:12px 16px}#panel .c{border-left:3px solid ${BRAND.navy};padding:4px 10px;margin:0 0 12px}#panel .c b{display:block}#panel .c small{color:#6b7280}
#panel .c p{margin:4px 0 0;white-space:pre-wrap;overflow-wrap:anywhere}#panel form{border-top:1px solid #e3e6ec;padding:12px 16px;display:flex;flex-direction:column;gap:8px}
#panel input,#panel textarea{font:inherit;padding:8px 10px;border:1px solid #c7ccd6;border-radius:6px;width:100%;box-sizing:border-box}#panel textarea{min-height:96px;resize:vertical}
#panel button{font:inherit;border:0;border-radius:6px;padding:9px 14px;cursor:pointer}#panel button.send{background:${BRAND.navy};color:#fff}#panel button.x{background:none;font-size:22px;line-height:1;padding:2px 8px}
#panel .note{color:#1a7f37;min-height:1.2em;margin:0}#panel .note.err{color:#c62828}#panel .empty{color:#6b7280}
@media (max-width:600px){#panel{top:auto;width:100vw;height:62vh;border-radius:12px 12px 0 0;transform:translateY(105%)}${turn ? "" : "body.paneled video{height:38vh}"}}
#intro{position:fixed;inset:0;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.7);z-index:4;padding:16px}
#intro div{background:#fff;color:#1d2433;max-width:460px;border-radius:12px;padding:24px 28px;font:16px/1.5 system-ui,sans-serif}#intro h1{font-size:22px;margin:0 0 8px}
#intro button{font:inherit;background:${BRAND.navy};color:#fff;border:0;border-radius:8px;padding:10px 18px;cursor:pointer;margin-top:8px}`
    : "";
  const intro = review
    ? `<div id="intro"><div><h1>${escapeHtml(review.presentationName)}</h1>
<p>${escapeHtml(review.orgName)} vraagt je mee te kijken. Je ziet de dia's zoals ze op de tv komen.</p>
<p>Wil je iets zeggen over een dia? Klik op <b>Opmerking</b> bovenin; de dia blijft dan staan. Met de pijltjes ga je naar de vorige of volgende dia.</p>
<button type="button" id="start">Bekijken</button></div></div>
<aside id="panel" aria-label="Opmerkingen"><header><strong id="ptitle">Opmerking</strong><button class="x" type="button" id="pclose" aria-label="Sluiten">×</button></header>
<div class="list" id="plist"></div>
<form id="pform"><label for="pname">Je naam</label><input id="pname" maxlength="80" required autocomplete="name">
<label for="ptext">Je opmerking over deze dia</label><textarea id="ptext" maxlength="2000" required></textarea>
<p class="note" id="pnote" role="status"></p><button class="send" type="submit">Versturen</button></form></aside>`
    : "";
  return `<!doctype html><html lang="nl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
${review ? '<meta name="robots" content="noindex,nofollow"><meta name="referrer" content="no-referrer">' : ""}
<title>${review ? "" : "Voorbeeld: "}${escapeHtml(o.title)}</title><style>
html,body{margin:0;height:100%;background:#000;overflow:hidden}${videoCss}
#bar{position:fixed;left:0;right:0;top:0;display:flex;gap:10px;align-items:center;padding:10px 16px;background:rgba(0,0,0,.6);color:#fff;font:15px system-ui,sans-serif;transition:opacity .3s;z-index:2}
#bar a,#bar button{color:#fff;background:none;border:1px solid #fff;border-radius:6px;padding:4px 10px;font:inherit;cursor:pointer;text-decoration:none;white-space:nowrap}
#bar button.main{background:${BRAND.coral};border-color:${BRAND.coral};color:#1c2033;font-weight:600}#now{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#bar.hide{opacity:0}#empty{position:fixed;inset:0;display:none;align-items:center;justify-content:center;color:#fff;font:24px system-ui,sans-serif;text-align:center;padding:24px}
@media (max-width:600px){#bar{gap:6px;padding:8px}#bar .wide{display:none}}
${clockCss}${reviewCss}</style></head><body>
<video id="v" muted playsinline preload="auto"></video><div id="clock"></div>
<div id="empty">Er staan geen dia's aan in deze presentatie, of ze worden nog gemaakt.</div>
<div id="bar">${o.back ? `<a href="${escapeHtml(o.back.href)}">← ${escapeHtml(o.back.label)}</a>` : ""}
<button id="prev" type="button" aria-label="Vorige dia">◀</button><button id="pause" type="button" aria-label="Pauze">❚❚</button><button id="nextb" type="button" aria-label="Volgende dia">▶</button>
<span id="now"></span>${review ? '<button id="comment" class="main" type="button">Opmerking</button>' : ""}<button id="fs" class="wide" type="button">Volledig scherm</button></div>
${intro}
<script>
const cfg = ${data};
let clips = cfg.clips, next = null, i = 0, paused = false;
const v = document.getElementById("v"), now = document.getElementById("now"), bar = document.getElementById("bar"), pauseBtn = document.getElementById("pause");
const comments = cfg.review ? cfg.review.comments : [];
const countFor = (id) => comments.filter((c) => c.slideId === id).length;
function show() {
  document.getElementById("empty").style.display = clips.length ? "none" : "flex";
  if (!clips.length) { v.removeAttribute("src"); now.textContent = ""; return; }
  i = ((i % clips.length) + clips.length) % clips.length;
  v.src = clips[i].url;
  now.textContent = (i + 1) + " / " + clips.length + " · " + clips[i].label;
  if (!paused) v.play().catch(() => {});
  if (cfg.review) { const n = countFor(clips[i].id); document.getElementById("comment").textContent = n ? "Opmerking (" + n + ")" : "Opmerking"; if (panelOpen()) fillPanel(); }
}
// Een nieuwe afspeellijst gaat in na de huidige clip, net als op de speler.
function take() { if (next) { const id = clips[i] && clips[i].id; clips = next; next = null; const j = clips.findIndex((c) => c.id === id); i = j >= 0 ? j : 0; return true; } return false; }
function go(step) { take(); i += step; show(); }
// Stilgezet en naar een andere dia: toon een beeld uit het midden van de clip (niet het zwarte begin).
v.addEventListener("loadedmetadata", () => { if (paused && v.duration) v.currentTime = Math.min(1.5, v.duration / 2); });
v.addEventListener("ended", () => { if (take()) i = 0; else i++; show(); });
function setPaused(p) {
  paused = p;
  pauseBtn.textContent = p ? "▶︎ Verder" : "❚❚";
  pauseBtn.setAttribute("aria-label", p ? "Verder afspelen" : "Pauze");
  if (p) v.pause(); else v.play().catch(() => {});
  wake();
}
pauseBtn.onclick = () => setPaused(!paused);
document.getElementById("prev").onclick = () => go(-1);
document.getElementById("nextb").onclick = () => go(1);
async function refresh() {
  try {
    const res = await fetch(cfg.playlistUrl, { credentials: "same-origin" });
    if (!res.ok) return;
    const list = (await res.json()).clips;
    if (JSON.stringify(list) === JSON.stringify(clips)) return;
    if (!clips.length) { clips = list; i = 0; show(); } else { next = list; }
  } catch {}
}
setInterval(refresh, 30000);
const clockEl = document.getElementById("clock");
function tick() { const d = new Date(), d2 = (n) => String(n).padStart(2, "0"); clockEl.textContent = d2(d.getHours()) + ":" + d2(d.getMinutes()); }
// Zelfde plek als op de tv (mpv/clock.lua): in een hoek, of midden in de balk als de dia die heeft.
// Onderin op een dia met balk staat hij net boven de balk. Op een dia waar de klok uit staat: geen klok.
function placeClock() {
  if (!cfg.clock) return;
  const clip = clips[i];
  clockEl.style.display = clip && clip.clock === false ? "none" : "";
  // Klein scherm: de dia is op een kleiner vlak opgemaakt, dus de klok is in verhouding ook groter.
  const up = cfg.screen.startsWith("staand");
  const W = up ? 1080 : cfg.screen === "klein" ? 1280 : 1920, H = up ? 1920 : cfg.screen === "klein" ? 720 : 1080;
  const s = Math.min(innerWidth / W, innerHeight / H), ox = (innerWidth - W * s) / 2, oy = (innerHeight - H * s) / 2;
  const bar = !!(clip && clip.footer);
  const inBar = cfg.clock === "footer" && bar;
  const pos = cfg.clock === "footer" ? (inBar ? "bar" : "bottom-right") : cfg.clock;
  const st = clockEl.style;
  st.left = st.right = st.top = st.bottom = st.transform = "";
  clockEl.className = inBar ? "" : "edge";
  if (pos === "bar") {
    st.fontSize = 56 * s + "px"; st.left = ox + (up ? W - 125 : W / 2) * s + "px"; st.top = oy + (H - 60) * s + "px"; st.transform = "translate(-50%,-50%)";
  } else {
    const bottom = pos.startsWith("bottom");
    st.fontSize = 64 * s + "px";
    st[bottom ? "bottom" : "top"] = oy + (32 + (bottom && bar ? 120 : 0)) * s + "px";
    st[pos.endsWith("left") ? "left" : "right"] = ox + 40 * s + "px";
  }
}
addEventListener("resize", placeClock);
v.addEventListener("loadeddata", placeClock);
tick(); placeClock(); setInterval(tick, 5000);
// De balk verdwijnt na een paar seconden, behalve als de dia stilstaat of het opmerkingenvak open is.
let hideTimer; function wake() { bar.classList.remove("hide"); clearTimeout(hideTimer); hideTimer = setTimeout(() => { if (!paused && !panelOpen()) bar.classList.add("hide"); }, 3000); }
for (const ev of ["mousemove", "touchstart", "keydown"]) document.addEventListener(ev, wake, { passive: true });
document.addEventListener("keydown", (e) => {
  if (e.target.closest && e.target.closest("input,textarea")) return;
  if (e.key === "ArrowRight") go(1); else if (e.key === "ArrowLeft") go(-1); else if (e.key === " ") { e.preventDefault(); setPaused(!paused); }
});
wake();
document.getElementById("fs").onclick = () => document.documentElement.requestFullscreen?.();
function panelOpen() { const p = document.getElementById("panel"); return !!p && p.classList.contains("open"); }
function fillPanel() {
  const clip = clips[i], list = document.getElementById("plist");
  document.getElementById("ptitle").textContent = clip ? "Dia " + (i + 1) + ": " + clip.label : "Opmerking";
  list.replaceChildren();
  const mine = clip ? comments.filter((c) => c.slideId === clip.id) : [];
  if (!mine.length) { const p = document.createElement("p"); p.className = "empty"; p.textContent = "Nog geen opmerkingen bij deze dia."; list.append(p); }
  for (const c of mine) {
    const d = document.createElement("div"), b = document.createElement("b"), s = document.createElement("small"), t = document.createElement("p");
    d.className = "c"; b.textContent = c.name; s.textContent = new Date(c.at).toLocaleString("nl-NL", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }); t.textContent = c.text;
    d.append(b, s, t); list.append(d);
  }
}
if (cfg.review) {
  const panel = document.getElementById("panel"), form = document.getElementById("pform"), name = document.getElementById("pname"), text = document.getElementById("ptext"), note = document.getElementById("pnote");
  try { name.value = localStorage.getItem("dialoop-naam") || ""; } catch {}
  document.getElementById("start").onclick = () => { document.getElementById("intro").remove(); v.play().catch(() => {}); };
  document.getElementById("comment").onclick = () => {
    if (!clips.length) return;
    setPaused(true); fillPanel(); note.textContent = ""; panel.classList.add("open"); document.body.classList.add("paneled"); (name.value ? text : name).focus();
  };
  document.getElementById("pclose").onclick = () => { panel.classList.remove("open"); document.body.classList.remove("paneled"); wake(); };
  form.onsubmit = async (e) => {
    e.preventDefault();
    const clip = clips[i];
    if (!clip) return;
    note.className = "note"; note.textContent = "Versturen…";
    try {
      const res = await fetch(cfg.review.commentUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ slideId: clip.id, name: name.value, text: text.value }) });
      const out = await res.json().catch(() => ({}));
      if (!res.ok) { note.className = "note err"; note.textContent = out.error || "Versturen is niet gelukt."; return; }
      try { localStorage.setItem("dialoop-naam", name.value.trim()); } catch {}
      comments.push(out.comment); text.value = ""; note.textContent = "Bedankt, je opmerking is verstuurd."; show();
    } catch { note.className = "note err"; note.textContent = "Geen verbinding. Probeer het nog eens."; }
  };
}
show();
</script></body></html>`;
}

/**
 * Voorbeeld afspelen in de browser: dezelfde clips in dezelfde volgorde als op de tv,
 * zodat je een presentatie kunt controleren zonder speler.
 */
export async function previewRoutes(app: FastifyInstance, { db }: { db: Db }) {
  async function playlist(req: FastifyRequest, presentationId: string) {
    if (!uuid.safeParse(presentationId).success) return null;
    const pres = await db.query("SELECT id, name, clock_enabled, clock_position FROM presentations WHERE id = $1 AND org_id = $2", [presentationId, req.user!.orgId]);
    if (!pres.rows[0]) return null;
    const list = await currentPlaylist(db, presentationId, req.user!.orgId, config.timezone);
    const clips = previewClips(list.slides, (sha) => `/clips/${sha}.mp4`);
    return { name: pres.rows[0].name as string, clips, screen: list.orientation, clock: list.clock };
  }

  app.get<{ Params: { id: string } }>("/presentations/:id/playlist.json", async (req, reply) => {
    const list = await playlist(req, req.params.id);
    if (!list) return reply.code(404).send({ error: "Niet gevonden" });
    return list;
  });

  app.get<{ Params: { id: string }; Querystring: { klok?: string } }>("/presentations/:id/play", async (req, reply) => {
    const list = await playlist(req, req.params.id);
    if (!list) return reply.code(404).send("Niet gevonden");
    // Klok zoals ingesteld bij de presentatie; ?klok=<plek> of ?klok=uit om dat hier te overschrijven.
    const positions = CLOCK_POSITIONS.map(([v]) => v);
    const asked = req.query.klok;
    const clock = asked && positions.includes(asked) ? asked : asked === "uit" || !list.clock.enabled ? null : list.clock.position;
    return reply.type("text/html; charset=utf-8").send(
      playerPage({
        title: list.name,
        playlistUrl: `/presentations/${req.params.id}/playlist.json`,
        clips: list.clips,
        clock,
        screen: list.screen,
        back: { href: `/presentations/${req.params.id}`, label: "Terug" },
      }),
    );
  });

  app.get<{ Params: { sha: string } }>("/clips/:sha.mp4", async (req, reply) => {
    const sha = req.params.sha;
    if (!/^[a-f0-9]{64}$/.test(sha)) return reply.code(400).send("Ongeldige clip");
    const own = await db.query(`SELECT 1 FROM slides WHERE org_id = $2 AND ${usesClip(1)} LIMIT 1`, [sha, req.user!.orgId]);
    const file = clipPath(sha);
    if (!own.rowCount || !fs.existsSync(file)) return reply.code(404).send("Niet gevonden");
    return sendClip(req, reply, file, "private, max-age=31536000, immutable");
  });
}
