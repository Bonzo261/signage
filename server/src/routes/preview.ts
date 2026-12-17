import fs from "node:fs";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { config } from "../config.js";
import type { Db } from "../db.js";
import { activeSlides, localNow } from "../playlist.js";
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
    const pres = await db.query("SELECT id, name FROM presentations WHERE id = $1 AND org_id = $2", [presentationId, req.user!.orgId]);
    if (!pres.rows[0]) return null;
    const { rows } = await db.query(
      "SELECT id, label, position, enabled, show_from, show_until, show_days, show_time_from, show_time_until, clip_sha, clip_duration_ms FROM slides WHERE presentation_id = $1",
      [presentationId],
    );
    const clips = activeSlides(rows, localNow(config.timezone)).map((s) => ({ label: s.label as string, url: `/clips/${s.clip_sha}.mp4` }));
    return { name: pres.rows[0].name as string, clips };
  }

  app.get<{ Params: { id: string } }>("/presentations/:id/playlist.json", async (req, reply) => {
    const list = await playlist(req, req.params.id);
    if (!list) return reply.code(404).send({ error: "Niet gevonden" });
    return list;
  });

  app.get<{ Params: { id: string }; Querystring: { klok?: string } }>("/presentations/:id/play", async (req, reply) => {
    const list = await playlist(req, req.params.id);
    if (!list) return reply.code(404).send("Niet gevonden");
    const positions = ["top-left", "top-right", "bottom-left", "bottom-right"];
    const clock = positions.includes(req.query.klok ?? "") ? req.query.klok! : null;
    // JSON in een <script>: '<' escapen zodat een dia-naam het script niet kan afsluiten.
    const data = JSON.stringify({ playlistUrl: `/presentations/${req.params.id}/playlist.json`, clips: list.clips }).replace(/</g, "\\u003c");
    const clockCss = clock
      ? `#clock{position:fixed;${clock.startsWith("top") ? "top" : "bottom"}:2.5vh;${clock.endsWith("left") ? "left" : "right"}:2vw;color:#fff;font:700 6vh system-ui,sans-serif;text-shadow:0 0 .4vh #000,0 0 .4vh #000,0 0 .4vh #000}`
      : "#clock{display:none}";
    return reply.type("text/html; charset=utf-8").send(`<!doctype html><html lang="nl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Voorbeeld: ${escapeHtml(list.name)}</title><style>
html,body{margin:0;height:100%;background:#000;overflow:hidden}video{width:100vw;height:100vh;object-fit:contain;display:block}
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
function tick() { const d = new Date(); document.getElementById("clock").textContent = String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0"); }
tick(); setInterval(tick, 5000);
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
