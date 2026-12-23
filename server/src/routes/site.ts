import type { FastifyInstance, FastifyRequest } from "fastify";
import fs from "node:fs";
import path from "node:path";
import { Marked } from "marked";
import { SESSION_COOKIE, getSessionUser } from "../auth.js";
import { BRAND, LOGO_MARK_SVG } from "../brand.js";
import { config, paths } from "../config.js";
import type { Db } from "../db.js";
import { escapeHtml, html, layout, raw } from "../views.js";
import { type ContactSettings, type PriceSettings, contactSettings, priceSettings } from "../settings.js";
import { signupOpen } from "./platform.js";

/**
 * Publieke pagina's: de homepage op / (voor wie niet is ingelogd) en de handleiding op /handleiding.
 * De handleiding is docs/handleiding/README.md uit de repo, zodat hij ook op GitHub leesbaar is.
 */

/** Voorbeeldadres in de handleiding; wordt vervangen door het echte adres van deze server. */
const EXAMPLE_URL = "https://dialoop.voorbeeld.nl";

/** Zelfde ankers als GitHub: kleine letters, leestekens weg, spaties worden streepjes. */
export function slug(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .trim()
    .replace(/\s/g, "-");
}

type Manual = { body: string; toc: { id: string; title: string }[] };

function renderManual(markdown: string): Manual {
  // De inhoudsopgave staat op de website als zijbalk; de lijst uit de Markdown laten we weg.
  const md = markdown.replace(/^# .*\n/m, "").replace(/^## Inhoud\n[\s\S]*?(?=^## )/m, "");
  const toc: Manual["toc"] = [];
  const marked = new Marked({
    renderer: {
      heading({ tokens, depth, text }) {
        const id = slug(text);
        if (depth === 2) toc.push({ id, title: text });
        return `<h${depth} id="${id}">${this.parser.parseInline(tokens)}</h${depth}>\n`;
      },
      image({ href, text }) {
        const src = href.startsWith("img/") ? `/handleiding/${href}` : href;
        return `<img src="${escapeHtml(src)}" alt="${escapeHtml(text)}" loading="lazy">`;
      },
    },
  });
  const body = marked.parse(md, { async: false });
  return { body, toc };
}

let manualCache: Manual | null = null;
function manual(): Manual {
  if (!manualCache) manualCache = renderManual(fs.readFileSync(path.join(paths.handleiding(), "README.md"), "utf8"));
  return manualCache;
}

function serverUrl(req: FastifyRequest) {
  return config.publicUrl || `${req.protocol}://${req.headers.host ?? "localhost"}`;
}

const manualCss = `
.manual{display:grid;grid-template-columns:220px minmax(0,1fr);gap:32px;align-items:start}
.manual nav{position:sticky;top:16px;font-size:14px;background:#fff;border:1px solid var(--line);border-radius:12px;padding:12px}
.manual nav strong{display:block;margin:0 0 6px 8px;color:var(--muted);font-size:12px;text-transform:uppercase;letter-spacing:.06em}
.manual nav a{display:block;padding:5px 8px;border-radius:6px;text-decoration:none;color:var(--ink)}.manual nav a:hover{background:var(--soft);color:var(--navy)}
.manual article{background:#fff;border:1px solid var(--line);border-radius:12px;padding:8px 32px 32px;max-width:780px}
.manual article h2{font-size:24px;margin-top:40px;padding-top:8px;border-top:1px solid var(--line)}.manual article h2:first-of-type{border-top:0}
.manual article h3{font-family:"Space Grotesk",Inter,sans-serif;color:var(--navy);font-size:18px;margin:24px 0 8px}
.manual article img{max-width:100%;border:1px solid var(--line);border-radius:10px;margin:8px 0 4px;box-shadow:0 4px 16px rgba(27,42,107,.08)}
.manual article table{border-collapse:collapse;width:100%;margin:12px 0;font-size:15px}.manual article th,.manual article td{text-align:left;vertical-align:top;padding:8px 10px;border-bottom:1px solid var(--line)}
.manual article th{background:var(--soft)}.manual article code{background:var(--soft);padding:1px 5px;border-radius:4px;font-size:.92em}
.manual article pre{background:var(--navy-dark);color:#fff;padding:12px 16px;border-radius:8px;overflow:auto}.manual article pre code{background:none;padding:0;color:inherit}
.manual article li{margin:4px 0}.manual .intro{font-size:18px;color:var(--muted)}
@media (max-width:820px){.manual{grid-template-columns:1fr}.manual nav{position:static}.manual article{padding:4px 16px 24px}}
`;

export async function siteRoutes(app: FastifyInstance, { db }: { db: Db }) {
  const currentUser = (req: FastifyRequest) => getSessionUser(db, req.cookies[SESSION_COOKIE]);

  app.get("/", async (req, reply) => {
    const user = await currentUser(req);
    // Platformbeheer kan de homepage bekijken na het wijzigen van contact of prijs.
    const preview = user?.platformAdmin && (req.query as Record<string, string>)?.voorbeeld !== undefined;
    if (user && !preview) return reply.redirect("/presentations", 303);
    if (!config.homepage && !preview) return reply.redirect("/login", 303);
    const [signup, contact, price] = await Promise.all([signupOpen(db), contactSettings(db), priceSettings(db)]);
    return reply.type("text/html; charset=utf-8").send(homepage({ signup, contact, price }));
  });

  app.get("/handleiding", async (req, reply) => {
    const user = await currentUser(req);
    const { body, toc } = manual();
    const page = html`<style>${raw(manualCss)}</style><div class="manual">
      <nav aria-label="Inhoud"><strong>Inhoud</strong>${toc.map((t) => html`<a href="#${t.id}">${t.title}</a>`)}</nav>
      <article><h1 style="margin-top:24px">Handleiding</h1>${raw(body.replaceAll(EXAMPLE_URL, serverUrl(req)))}</article></div>`;
    return reply.type("text/html; charset=utf-8").send(layout({ title: "Handleiding", user, body: page, path: "/handleiding" }));
  });

  app.get<{ Params: { file: string } }>("/handleiding/img/:file", async (req, reply) => {
    const file = req.params.file;
    const full = path.join(paths.handleiding(), "img", file);
    const ext = /^[a-z0-9-]+\.(png|jpg|mp4)$/.exec(file)?.[1];
    if (!ext || !fs.existsSync(full)) return reply.code(404).send("Niet gevonden");
    reply.type(IMG_TYPES[ext]!).header("cache-control", "public, max-age=86400").header("accept-ranges", "bytes");
    // Browsers (vooral Safari) vragen een video in stukken op; zonder Range-antwoord speelt hij niet.
    const size = fs.statSync(full).size;
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? "");
    if (range && (range[1] || range[2])) {
      const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
      const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
      if (start > end || start >= size) return reply.code(416).header("content-range", `bytes */${size}`).send();
      return reply.code(206).header("content-range", `bytes ${start}-${end}/${size}`).header("content-length", end - start + 1).send(fs.createReadStream(full, { start, end }));
    }
    return reply.header("content-length", size).send(fs.createReadStream(full));
  });
}

const IMG_TYPES: Record<string, string> = { png: "image/png", jpg: "image/jpeg", mp4: "video/mp4" };

// ---------- Homepage ----------

const FEATURES: { title: string; text: string; icon: string }[] = [
  { icon: "M4 5h16v11H4zM9 20h6M12 16v4", title: "Dia's in je eigen huisstijl", text: "Kies een sjabloon, typ je tekst en klaar. Kleuren, logo en lettertype komen er vanzelf in. Ook voor staande schermen." },
  { icon: "M12 7v5l3 2M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z", title: "Op het juiste moment", text: "Een dia alleen op bepaalde dagen, tijden of tot een datum. Daarna verdwijnt hij vanzelf." },
  { icon: "M12 3 2 20h20L12 3zM12 10v4M12 17v.5", title: "Spoedmelding met één klik", text: "Bad dicht of les vervalt? Binnen een halve minuut staat het op elk scherm." },
  { icon: "M5 4l14 8-14 8z", title: "Foto's en video", text: "Een filmpje over het hele scherm, of met de agenda ernaast en een lichtkrant eronder. En het weer, nieuws en je agenda, die vanzelf verversen." },
  { icon: "M3 4h18v12H3zM7 20h10M7 12l3-3 3 2 4-4", title: "Live dashboards en websites", text: "Zet een Power BI-dashboard, rooster of website op het scherm. Live, of als momentopname die vanzelf ververst." },
  { icon: "M2 9a15 15 0 0 1 20 0M5 12.5a10 10 0 0 1 14 0M8.5 16a5 5 0 0 1 7 0M12 19.5v.5", title: "Speelt door zonder internet", text: "Valt de wifi weg, dan blijven de laatste dia's gewoon draaien. Gaat er iets mis, dan krijg je een mail." },
  { icon: "M3 5h8v6H3zM13 5h8v6h-8zM3 13h8v6H3zM13 13h8v6h-8z", title: "Meerdere schermen", text: "De hal, de kantine, de wachtruimte: elk scherm z'n eigen presentatie, of overal dezelfde." },
  { icon: "M12 3v8M6.3 7.3a8 8 0 1 0 11.4 0", title: "Tv gaat vanzelf aan en uit", text: "Stel per scherm in wanneer de tv aan moet. 's Avonds gaat hij vanzelf in standby." },
  { icon: "M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM2 21a7 7 0 0 1 14 0M16 3.5a4 4 0 0 1 0 7.5M22 21a7 7 0 0 0-4-6.3", title: "Samen beheren", text: "Collega's als redacteur: zij passen dia's aan, jij houdt de schermen en huisstijl in de hand." },
];

const FAQ: { q: string; a: string }[] = [
  { q: "Welke tv heb ik nodig?", a: "Elke tv met een HDMI-aansluiting. Full HD is genoeg. Kan de tv HDMI-CEC (de meeste tv's van de laatste jaren), dan zet Dialoop hem ook vanzelf aan en uit." },
  { q: "Wat is de speler?", a: "Een klein computertje (een Raspberry Pi) dat achter de tv hangt, met HDMI aan de tv en via wifi aan internet. Hij is zo groot als een pakje kauwgom en gebruikt heel weinig stroom." },
  { q: "Moet ik technisch zijn?", a: "Nee. Dia's maken gaat in je browser, net zo makkelijk als een e-mail typen. De speler kun je kant-en-klaar krijgen: stekker erin, koppelcode intikken, klaar." },
  { q: "Wat als het internet uitvalt?", a: "De speler bewaart alle dia's zelf en speelt gewoon door. Komt het internet terug, dan haalt hij vanzelf de nieuwste versie op." },
  { q: "Kunnen andere organisaties mijn dia's zien?", a: "Nee. Elke organisatie heeft een eigen, afgeschermde omgeving. Je ziet alleen je eigen dia's, foto's en schermen." },
  { q: "Kan ik geluid afspelen?", a: "Nee, video's spelen zonder geluid. In een hal of wachtruimte is dat meestal ook prettiger." },
];

const homepageCss = `
@font-face{font-family:Inter;font-weight:400;font-display:swap;src:url(/assets/fonts/inter-400.woff2) format("woff2")}
@font-face{font-family:Inter;font-weight:600;font-display:swap;src:url(/assets/fonts/inter-600.woff2) format("woff2")}
@font-face{font-family:Inter;font-weight:700;font-display:swap;src:url(/assets/fonts/inter-700.woff2) format("woff2")}
@font-face{font-family:"Space Grotesk";font-weight:700;font-display:swap;src:url(/assets/fonts/space-grotesk-700.woff2) format("woff2")}
:root{--navy:${BRAND.navy};--navy-dark:#121d4d;--coral:${BRAND.coral};--ink:#1c2033;--muted:#5a6078;--line:#e1e4ee;--soft:#eef0f7;--bg:#f7f8fc}
*{box-sizing:border-box}html{scroll-behavior:smooth}body{margin:0;font-family:Inter,system-ui,-apple-system,"Segoe UI",sans-serif;color:var(--ink);line-height:1.55;background:#fff}
a{color:var(--navy)}h1,h2,h3{font-family:"Space Grotesk",Inter,sans-serif;color:var(--navy);letter-spacing:-.02em;line-height:1.15}
.wrap{max-width:1140px;margin:0 auto;padding:0 24px}
.top{position:sticky;top:0;z-index:5;background:rgba(255,255,255,.92);backdrop-filter:blur(8px);border-bottom:1px solid var(--line)}
.top .wrap{display:flex;align-items:center;gap:24px;height:64px}
.logo{display:flex;align-items:center;gap:10px;text-decoration:none;color:var(--navy)}.logo svg{width:34px;height:34px}
.logo span{font-family:"Space Grotesk",Inter,sans-serif;font-weight:700;font-size:24px}
.top nav{margin-left:auto;display:flex;gap:4px;align-items:center}.top nav a{text-decoration:none;color:var(--ink);font-weight:600;padding:8px 12px;border-radius:8px}
.top nav a:hover{background:var(--soft);color:var(--navy)}
.btn{display:inline-block;padding:12px 22px;border-radius:10px;background:var(--coral);color:#fff!important;font-weight:700;text-decoration:none;border:2px solid var(--coral);transition:transform .15s}
.btn:hover{transform:translateY(-1px);background:#f2573a;border-color:#f2573a}.btn.ghost{background:transparent;color:var(--navy)!important;border-color:var(--navy)}.btn.ghost:hover{background:var(--soft)}
.top nav .btn{padding:8px 16px;margin-left:8px}
a:focus-visible,.btn:focus-visible,summary:focus-visible{outline:3px solid var(--coral);outline-offset:3px}
.hero{background:linear-gradient(180deg,#fff 0%,var(--bg) 100%);padding:72px 0 88px;overflow:hidden}
.hero .wrap{display:grid;grid-template-columns:1fr 1.15fr;gap:56px;align-items:center}
.hero h1{font-size:clamp(38px,5vw,58px);margin:0 0 20px}.hero h1 em{font-style:normal;color:var(--coral)}
.hero p.lead{font-size:20px;color:var(--muted);margin:0 0 32px;max-width:30em}.hero .ctas{display:flex;gap:12px;flex-wrap:wrap}
.hero small{display:block;margin-top:16px;color:var(--muted)}
.tv{position:relative}.tv .screen{position:relative;aspect-ratio:16/9;background:#000;border:12px solid #16181f;border-radius:14px;box-shadow:0 30px 60px -20px rgba(27,42,107,.45);overflow:hidden}
.tv .screen video{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.tv .stand{width:22%;height:16px;margin:0 auto;background:#16181f;border-radius:0 0 6px 6px}
.tv .pi{position:absolute;right:-14px;bottom:30px;background:#fff;border:1px solid var(--line);border-radius:12px;padding:10px 14px;font-size:14px;box-shadow:0 10px 30px rgba(27,42,107,.15);display:flex;gap:10px;align-items:center}
.tv .pi i{width:10px;height:10px;border-radius:50%;background:#22c55e;box-shadow:0 0 0 4px #d7f0dc}
section{padding:88px 0}section.alt{background:var(--bg)}
.kicker{color:var(--coral);font-weight:700;text-transform:uppercase;letter-spacing:.08em;font-size:13px;margin:0 0 8px}
section h2{font-size:clamp(28px,3.4vw,40px);margin:0 0 16px}section .sub{font-size:18px;color:var(--muted);max-width:40em;margin:0 0 48px}
.steps{display:grid;grid-template-columns:repeat(3,1fr);gap:24px;counter-reset:s}
.step{background:#fff;border:1px solid var(--line);border-radius:16px;padding:28px}.step::before{counter-increment:s;content:counter(s);display:grid;place-items:center;width:40px;height:40px;border-radius:50%;background:var(--navy);color:#fff;font-weight:700;font-family:"Space Grotesk",sans-serif;margin-bottom:16px}
.step h3{margin:0 0 8px;font-size:21px}.step p{margin:0;color:var(--muted)}
.features{display:grid;grid-template-columns:repeat(4,1fr);gap:20px}
.feature{padding:24px;border-radius:16px;background:#fff;border:1px solid var(--line)}.feature svg{width:28px;height:28px;stroke:var(--coral);fill:none;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
.feature h3{font-size:18px;margin:12px 0 6px}.feature p{margin:0;color:var(--muted);font-size:15px}
.shot{display:grid;grid-template-columns:1fr 1.3fr;gap:56px;align-items:center}.shot img{width:100%;border-radius:14px;border:1px solid var(--line);box-shadow:0 24px 48px -24px rgba(27,42,107,.35)}
.shot ul{padding:0;list-style:none;margin:24px 0 0}.shot li{padding:8px 0 8px 32px;position:relative}.shot li::before{content:"";position:absolute;left:0;top:13px;width:18px;height:10px;border-left:3px solid var(--coral);border-bottom:3px solid var(--coral);transform:rotate(-45deg)}
.need{display:grid;grid-template-columns:repeat(3,1fr);gap:24px}.need div{background:#fff;border:1px solid var(--line);border-radius:16px;padding:24px}.need h3{margin:0 0 6px;font-size:19px}.need p{margin:0;color:var(--muted)}
.price{max-width:640px;margin:0 auto;text-align:center;background:#fff;border:2px solid var(--navy);border-radius:20px;padding:40px}
.price .amount{font-family:"Space Grotesk",sans-serif;font-size:36px;color:var(--navy);font-weight:700;margin:8px 0}
.price ul{text-align:left;display:inline-block;margin:16px 0 28px;padding-left:20px}.price li{margin:6px 0}
details{background:#fff;border:1px solid var(--line);border-radius:12px;padding:0 20px;margin-bottom:12px}details summary{cursor:pointer;font-weight:700;padding:18px 0;color:var(--navy)}details p{margin:0 0 18px;color:var(--muted)}
.cta{background:var(--navy);color:#fff;text-align:center}.cta h2{color:#fff}.cta p{color:#c9cfe8;font-size:18px;margin:0 0 32px}
.cta .btn.ghost{color:#fff!important;border-color:#fff}.cta .btn.ghost:hover{background:rgba(255,255,255,.1)}
footer{padding:32px 0;color:var(--muted);font-size:14px}footer .wrap{display:flex;gap:24px;align-items:center;flex-wrap:wrap}footer nav{margin-left:auto;display:flex;gap:20px}footer .contact a{color:inherit}
@media (max-width:900px){.hero .wrap,.shot{grid-template-columns:1fr}.features{grid-template-columns:1fr 1fr}.steps,.need{grid-template-columns:1fr}.top nav a:not(.btn):not(.login){display:none}.tv .pi{right:8px}section{padding:64px 0}}
@media (max-width:520px){.features{grid-template-columns:1fr}}
`;

function homepage(opts: { signup: boolean; contact: ContactSettings; price: PriceSettings }): string {
  const { phone, address } = opts.contact;
  const contact = opts.contact.email ? `mailto:${opts.contact.email}?subject=${encodeURIComponent(`Interesse in ${BRAND.name}`)}` : "";
  const tel = phone ? `tel:${phone.replace(/[^\d+]/g, "")}` : "";
  const primary = contact
    ? html`<a class="btn" href="${contact}">Vraag een demo aan</a>`
    : opts.signup
      ? html`<a class="btn" href="/signup">Maak een account aan</a>`
      : html`<a class="btn" href="/login">Inloggen</a>`;
  const secondary = contact && opts.signup ? html`<a class="btn ghost" href="/signup">Zelf proberen</a>` : html`<a class="btn ghost" href="#zo-werkt-het">Zo werkt het</a>`;
  const img = (name: string, alt: string) => html`<img src="/handleiding/img/${name}.png" alt="${alt}">`;

  const body = html`
<header class="top"><div class="wrap"><a class="logo" href="/">${raw(LOGO_MARK_SVG)}<span>${BRAND.name}</span></a>
  <nav><a href="#zo-werkt-het">Zo werkt het</a><a href="#functies">Functies</a><a href="#prijs">Prijs</a><a href="/handleiding">Handleiding</a><a class="login" href="/login">Inloggen</a>${contact ? html`<a class="btn" href="${contact}">Contact</a>` : ""}</nav></div></header>
<main>
<div class="hero"><div class="wrap">
  <div><h1>Je tv-scherm bijwerken <em>zonder USB-stick</em></h1>
    <p class="lead">${BRAND.name} zet je mededelingen, roosters en foto's op de tv in de hal. Je past ze aan vanaf je laptop of telefoon, en binnen een minuut staan ze op het scherm.</p>
    <div class="ctas">${primary}${secondary}</div>
    <small>Gemaakt voor zwemscholen, sportclubs en iedereen met een scherm in de wachtruimte.</small></div>
  <div class="tv" aria-label="Zo werkt het, op een tv"><div class="screen"><video id="promo" src="/handleiding/img/dialoop-promo.mp4" poster="/handleiding/img/dialoop-promo.jpg" muted loop playsinline preload="metadata" aria-label="Filmpje: dia typen, tv koppelen en een spoedmelding op alle schermen"></video></div>
    <div class="stand"></div><div class="pi"><i></i><span><strong>Tv bij de ingang</strong><br><span style="color:var(--muted)">online, speelt af</span></span></div></div>
  <script>(function(){var v=document.getElementById("promo");if(matchMedia("(prefers-reduced-motion: reduce)").matches){v.controls=true}else{v.play().catch(function(){v.controls=true})}})()</script>
</div></div>

<section id="zo-werkt-het"><div class="wrap">
  <p class="kicker">Zo werkt het</p><h2>In drie stappen op de tv</h2>
  <p class="sub">Geen ingewikkelde software, geen stick die je elke week moet ophalen. Eén keer aansluiten en daarna regel je alles vanuit je browser.</p>
  <div class="steps">
    <div class="step"><h3>Maak je dia's</h3><p>Kies een sjabloon, zoals een mededeling, een lijst met data of een foto. Typ je tekst; logo en kleuren komen er vanzelf in. Rechts zie je meteen hoe het wordt.</p></div>
    <div class="step"><h3>Sluit de speler aan</h3><p>Een klein kastje achter de tv, met HDMI aan de tv en via wifi aan internet. Het scherm toont een koppelcode.</p></div>
    <div class="step"><h3>Koppel en klaar</h3><p>Tik de code in, kies welke presentatie het scherm toont, en de dia's draaien. Elke wijziging staat binnen een minuut op de tv.</p></div>
  </div></div></section>

<section class="alt" id="functies"><div class="wrap">
  <p class="kicker">Functies</p><h2>Alles wat een scherm in de hal nodig heeft</h2>
  <p class="sub">Niet meer, niet minder. ${BRAND.name} doet een paar dingen, en die goed.</p>
  <div class="features">${FEATURES.map(
    (f) => html`<div class="feature"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${f.icon}"/></svg><h3>${f.title}</h3><p>${f.text}</p></div>`,
  )}</div></div></section>

<section><div class="wrap shot">
  <div><p class="kicker">Makkelijk aan te passen</p><h2>Typen, kijken, opslaan</h2>
    <p class="sub" style="margin-bottom:0">De editor laat meteen zien hoe je dia op de tv komt te staan. Geen verrassingen, geen opmaakgedoe.</p>
    <ul><li>Zes soorten dia's, van mededeling tot video</li><li>Eén huisstijl voor alles, per dia aan te passen</li><li>Dia's aan- en uitzetten met één klik</li><li>Werkt op laptop, tablet en telefoon</li></ul></div>
  ${img("dia-editor", "De editor van Dialoop met een voorbeeld van de dia")}
</div></section>

<section class="alt"><div class="wrap">
  <p class="kicker">Wat heb je nodig</p><h2>Je tv, wifi en een klein kastje</h2>
  <p class="sub">Je hoeft geen nieuwe schermen te kopen. ${BRAND.name} werkt met de tv die er al hangt.</p>
  <div class="need">
    <div><h3>Een tv met HDMI</h3><p>Elke gewone tv volstaat. Met HDMI-CEC gaat hij zelfs vanzelf aan en uit op de tijden die jij kiest.</p></div>
    <div><h3>Wifi bij de tv</h3><p>Voor het ophalen van nieuwe dia's. Valt het weg, dan speelt het scherm gewoon door.</p></div>
    <div><h3>De speler</h3><p>Een Raspberry Pi achter de tv: klein, stil en zuinig. Hij werkt zichzelf automatisch bij.</p></div>
  </div></div></section>

<section id="prijs"><div class="wrap">
  <div class="price"><p class="kicker">Prijs</p><h2>Wat kost het?</h2>
    <div class="amount">${opts.price.amount}</div>${opts.price.note ? html`<p style="color:var(--muted);margin:0">${opts.price.note}</p>` : ""}
    ${opts.price.points.length ? html`<ul>${opts.price.points.map((p) => html`<li>${p}</li>`)}</ul><br>` : html`<br><br>`}
    ${contact ? html`<a class="btn" href="${contact}">Vraag een offerte aan</a>` : primary}</div>
</div></section>

<section class="alt" id="vragen"><div class="wrap" style="max-width:820px">
  <p class="kicker">Veelgestelde vragen</p><h2>Goed om te weten</h2>
  ${FAQ.map((f) => html`<details><summary>${f.q}</summary><p>${f.a}</p></details>`)}
</div></section>

<section class="cta"><div class="wrap"><h2>Klaar met de USB-stick?</h2>
  <p>Laat zien wat er speelt, op het moment dat het speelt.</p>
  <div class="ctas" style="display:flex;gap:12px;justify-content:center;flex-wrap:wrap">${primary}<a class="btn ghost" href="/handleiding">Lees de handleiding</a></div></div></section>
</main>
<footer><div class="wrap"><span>© ${new Date().getFullYear()} ${BRAND.name}</span>
  ${opts.contact.email || phone || address
    ? html`<span class="contact">${[
        opts.contact.email ? html`<a href="mailto:${opts.contact.email}">${opts.contact.email}</a>` : "",
        phone ? html`<a href="${tel}">${phone}</a>` : "",
        address ? html`<span>${address}</span>` : "",
      ].filter(Boolean).map((x, i) => (i ? html` · ${x}` : x))}</span>`
    : ""}
  <nav><a href="/handleiding">Handleiding</a><a href="/storing">Storing melden</a><a href="/login">Inloggen</a>${contact ? html`<a href="${contact}">Contact</a>` : ""}</nav></div></footer>`;

  return `<!doctype html><html lang="nl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${BRAND.name}: je tv-scherm bijwerken zonder USB-stick</title>
<meta name="description" content="${BRAND.name} zet mededelingen, roosters en foto's op de tv in je hal of wachtruimte. Aanpassen vanuit je browser, binnen een minuut op het scherm.">
<link rel="icon" href="/favicon.svg" type="image/svg+xml"><link rel="icon" href="/favicon.ico" sizes="64x64"><link rel="apple-touch-icon" href="/apple-touch-icon.png"><meta name="theme-color" content="#ffffff">
<style>${homepageCss}</style></head><body>${body}</body></html>`;
}
