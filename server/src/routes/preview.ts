import fs from "node:fs";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { config } from "../config.js";
import type { Db } from "../db.js";
import { CLOCK_POSITIONS, currentPlaylist } from "../presentation-playlist.js";
import { clipPath } from "../storage.js";
import { escapeHtml } from "../views.js";
import { uuid } from "./common.js";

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
    const clips = list.slides.map((s) => ({ label: s.label, url: `/clips/${s.clip_sha}.mp4`, footer: s.footer, clock: s.show_clock }));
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
    // JSON in een <script>: '<' escapen zodat een dia-naam het script niet kan afsluiten.
    const data = JSON.stringify({ playlistUrl: `/presentations/${req.params.id}/playlist.json`, clips: list.clips, clock, screen: list.screen }).replace(/</g, "\\u003c");
    // Staand scherm: de clips staan gedraaid in een liggend beeld; hier draaien we ze terug.
    const turn = list.screen === "staand-rechtsom" ? 90 : list.screen === "staand-linksom" ? -90 : 0;
    const videoCss = turn
      ? `video{position:fixed;left:50%;top:50%;width:100vh;height:100vw;object-fit:contain;transform:translate(-50%,-50%) rotate(${turn}deg)}`
      : "video{width:100vw;height:100vh;object-fit:contain;display:block}";
    // Maten in px van de dia (1920x1080); het script schaalt ze naar het beeld van de video.
    const clockCss = clock
      ? `#clock{position:fixed;color:#fff;font-family:Inter,system-ui,sans-serif;font-weight:700;line-height:1;white-space:nowrap}#clock.edge{text-shadow:0 0 4px #000,0 0 4px #000,0 0 4px #000}`
      : "#clock{display:none}";
    return reply.type("text/html; charset=utf-8").send(`<!doctype html><html lang="nl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Voorbeeld: ${escapeHtml(list.name)}</title><style>
html,body{margin:0;height:100%;background:#000;overflow:hidden}${videoCss}
#bar{position:fixed;left:0;right:0;top:0;display:flex;gap:12px;align-items:center;padding:10px 16px;background:rgba(0,0,0,.6);color:#fff;font:15px system-ui,sans-serif;transition:opacity .3s}
#bar a,#bar button{color:#fff;background:none;border:1px solid #fff;border-radius:6px;padding:4px 10px;font:inherit;cursor:pointer;text-decoration:none}
#bar.hide{opacity:0}#empty{position:fixed;inset:0;display:none;align-items:center;justify-content:center;color:#fff;font:24px system-ui,sans-serif;text-align:center;padding:24px}
${clockCss}</style></head><body>
<video id="v" muted playsinline autoplay></video><div id="clock"></div>
<div id="empty">Er staan geen dia's aan in deze presentatie, of ze worden nog gemaakt.</div>
<div id="bar"><a href="/presentations/${escapeHtml(req.params.id)}">← Terug</a><span id="now" style="flex:1"></span><button id="fs" type="button">Volledig scherm</button></div>
<script>
const cfg = ${data};
let clips = cfg.clips, next = null, i = 0;
const v = document.getElementById("v"), now = document.getElementById("now"), bar = document.getElementById("bar");
function show() {
  document.getElementById("empty").style.display = clips.length ? "none" : "flex";
  if (!clips.length) { v.removeAttribute("src"); return; }
  i = i % clips.length;
  v.src = clips[i].url;
  now.textContent = (i + 1) + " / " + clips.length + " · " + clips[i].label;
  v.play().catch(() => {});
}
v.addEventListener("ended", () => {
  // Een nieuwe afspeellijst gaat in na de huidige clip, net als op de speler.
  if (next) { clips = next; next = null; i = 0; } else { i++; }
  show();
});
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
  const W = cfg.screen === "liggend" ? 1920 : 1080, H = cfg.screen === "liggend" ? 1080 : 1920;
  const s = Math.min(innerWidth / W, innerHeight / H), ox = (innerWidth - W * s) / 2, oy = (innerHeight - H * s) / 2;
  const bar = !!(clip && clip.footer);
  const inBar = cfg.clock === "footer" && bar;
  const pos = cfg.clock === "footer" ? (inBar ? "bar" : "bottom-right") : cfg.clock;
  const st = clockEl.style;
  st.left = st.right = st.top = st.bottom = st.transform = "";
  clockEl.className = inBar ? "" : "edge";
  if (pos === "bar") {
    st.fontSize = 56 * s + "px"; st.left = ox + (cfg.screen === "liggend" ? W / 2 : W - 125) * s + "px"; st.top = oy + (H - 60) * s + "px"; st.transform = "translate(-50%,-50%)";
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
let hideTimer; function wake() { bar.classList.remove("hide"); clearTimeout(hideTimer); hideTimer = setTimeout(() => bar.classList.add("hide"), 3000); }
document.addEventListener("mousemove", wake); wake();
document.getElementById("fs").onclick = () => document.documentElement.requestFullscreen?.();
show();
</script></body></html>`);
  });

  app.get<{ Params: { sha: string } }>("/clips/:sha.mp4", async (req, reply) => {
    const sha = req.params.sha;
    if (!/^[a-f0-9]{64}$/.test(sha)) return reply.code(400).send("Ongeldige clip");
    const own = await db.query("SELECT 1 FROM slides WHERE clip_sha = $1 AND org_id = $2 LIMIT 1", [sha, req.user!.orgId]);
    const file = clipPath(sha);
    if (!own.rowCount || !fs.existsSync(file)) return reply.code(404).send("Niet gevonden");
    return reply.type("video/mp4").header("cache-control", "private, max-age=31536000, immutable").send(fs.createReadStream(file));
  });
}
