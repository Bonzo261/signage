import type { SessionUser } from "./auth.js";
import { BRAND, LOGO_MARK_SVG } from "./brand.js";
import { BRANCHES, DEFAULT_BRANCH } from "./branches.js";

/** HTML-fragment dat al veilig is en niet opnieuw ge-escaped moet worden. */
export class Raw {
  constructor(readonly value: string) {}
  toString() {
    return this.value;
  }
}

export const raw = (s: string) => new Raw(s);

export function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function render(value: unknown): string {
  if (value instanceof Raw) return value.value;
  if (Array.isArray(value)) return value.map(render).join("");
  if (value === null || value === undefined || value === false) return "";
  return escapeHtml(value);
}

/** Template-tag die elke ingevoegde waarde escaped, behalve Raw en arrays daarvan. */
export function html(strings: TemplateStringsArray, ...values: unknown[]): Raw {
  let out = strings[0]!;
  values.forEach((v, i) => (out += render(v) + strings[i + 1]!));
  return new Raw(out);
}

const css = `
@font-face{font-family:Inter;font-weight:400;font-display:swap;src:url(/assets/fonts/inter-400.woff2) format("woff2")}
@font-face{font-family:Inter;font-weight:600;font-display:swap;src:url(/assets/fonts/inter-600.woff2) format("woff2")}
@font-face{font-family:Inter;font-weight:700;font-display:swap;src:url(/assets/fonts/inter-700.woff2) format("woff2")}
@font-face{font-family:"Space Grotesk";font-weight:700;font-display:swap;src:url(/assets/fonts/space-grotesk-700.woff2) format("woff2")}
:root{--navy:${BRAND.navy};--navy-dark:#121d4d;--coral:${BRAND.coral};--ink:#1c2033;--muted:#5a6078;--line:#e1e4ee;--bg:#f5f6fa;--soft:#eef0f7}
*{box-sizing:border-box}body{margin:0;font-family:Inter,system-ui,-apple-system,"Segoe UI",sans-serif;background:var(--bg);color:var(--ink);line-height:1.45}
a{color:var(--navy)}a:hover{color:var(--navy-dark)}
header{display:flex;align-items:center;gap:20px;padding:10px 24px;background:#fff;border-bottom:1px solid var(--line);flex-wrap:wrap}
header .brand{display:flex;align-items:center;gap:10px;text-decoration:none;color:var(--navy)}header .brand svg{width:30px;height:30px;display:block}
header .brand span{font-family:"Space Grotesk",Inter,sans-serif;font-weight:700;font-size:22px;letter-spacing:-.01em}
header .org{font-size:14px;font-weight:600;color:var(--muted);background:var(--soft);border-radius:999px;padding:4px 12px}
header .org-pick{display:flex;gap:6px;align-items:center}header .org-pick select{width:auto;font-size:14px;font-weight:600;color:var(--navy);background:var(--soft);border-radius:999px;padding:4px 12px;margin:0}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}
header nav{display:flex;gap:4px;flex-wrap:wrap;align-items:center}header nav.main{margin-right:auto}
.me{position:relative}.me summary{list-style:none;display:flex;align-items:center;gap:8px;cursor:pointer;font-weight:600;color:var(--navy);background:var(--soft);border-radius:999px;padding:4px 12px 4px 4px}.me summary::-webkit-details-marker{display:none}
.me summary:after{content:"\\25BE";font-size:12px}.me .av{width:28px;height:28px;border-radius:50%;background:var(--navy);color:#fff;display:grid;place-items:center;font-size:12px;letter-spacing:.02em}
.me .menu{position:absolute;right:0;top:calc(100% + 6px);z-index:20;min-width:230px;background:#fff;border:1px solid var(--line);border-radius:10px;box-shadow:0 8px 24px rgba(20,30,80,.14);padding:6px;display:flex;flex-direction:column}
.me .menu .who{font-size:13px;color:var(--muted);padding:6px 12px 4px}.me .menu hr{border:0;border-top:1px solid var(--line);margin:4px 0;width:100%}
.me .menu a,.me .menu button{display:block;width:100%;text-align:left;padding:8px 12px;border-radius:6px;border:0;background:none;color:var(--ink);font:inherit;font-weight:600;text-decoration:none}
.me .menu a:hover,.me .menu button:hover,.me .menu a[aria-current=page]{background:var(--soft);color:var(--navy)}
@media(max-width:700px){header{gap:8px 12px;padding:10px 14px}header .brand span{font-size:20px}
header .org,header .org-pick select{max-width:38vw;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.me{order:2;margin-left:auto}header nav.main{order:3;width:100%;margin-right:0}
.me .menu{min-width:0;width:min(260px,calc(100vw - 28px))}.me .menu .who{overflow-wrap:anywhere}}
@media(max-width:480px){.me .nm{display:none}.me summary{padding-right:10px}}
.subnav{display:flex;gap:4px;flex-wrap:wrap;border-bottom:1px solid var(--line);margin:-8px 0 20px}.subnav a{padding:8px 14px;font-weight:600;color:var(--muted);text-decoration:none;border-bottom:2px solid transparent;margin-bottom:-1px}
.subnav a:hover{color:var(--navy)}.subnav a[aria-current=page]{color:var(--navy);border-bottom-color:var(--coral)}
header nav a{color:var(--ink);text-decoration:none;font-weight:600;padding:8px 10px;border-radius:8px;border-bottom:2px solid transparent}
header nav a:hover{background:var(--soft);color:var(--navy)}header nav a[aria-current=page]{color:var(--navy);border-bottom-color:var(--coral);border-radius:8px 8px 0 0}
main{max-width:1100px;margin:28px auto;padding:0 16px}h1,h2{font-family:"Space Grotesk",Inter,sans-serif;color:var(--navy);letter-spacing:-.01em}
h1{font-size:28px;margin:0 0 16px}h2{font-size:20px;margin:28px 0 12px}
.card{background:#fff;border:1px solid var(--line);border-radius:12px;padding:16px;margin-bottom:12px}
.row{display:flex;gap:12px;align-items:center;flex-wrap:wrap}.grow{flex:1}
label{display:block;font-weight:600;margin:12px 0 4px}input[type=text],input[type=email],input[type=tel],input[type=url],input[type=password],input[type=number],input[type=date],input[type=time],textarea,select{width:100%;padding:8px 10px;border:1px solid #c7cbd9;border-radius:8px;font:inherit;background:#fff}
input:focus,textarea:focus,select:focus,button:focus-visible,.btn:focus-visible,a:focus-visible{outline:2px solid var(--coral);outline-offset:2px}
textarea{min-height:140px}.help{color:var(--muted);font-size:14px;margin-top:4px}
button,.btn{display:inline-block;padding:8px 16px;border-radius:8px;border:1px solid var(--navy);background:var(--navy);color:#fff;font:inherit;font-weight:600;cursor:pointer;text-decoration:none}
button:hover,.btn:hover{background:var(--navy-dark);border-color:var(--navy-dark);color:#fff}
button.secondary,.btn.secondary{background:#fff;color:var(--navy)}button.secondary:hover,.btn.secondary:hover{background:var(--soft);color:var(--navy)}
button.danger{background:#fff;color:#b42318;border-color:#b42318}button.danger:hover{background:#fde2e1;color:#8a1c14}
form.inline{display:inline}.font-tile{display:flex;flex-direction:column;align-items:center;justify-content:center;aspect-ratio:16/9;background:var(--soft);border-radius:8px;font-size:56px;font-weight:700;color:var(--navy)}.font-tile span{font-size:13px;font-weight:600;color:var(--muted)}
.thumb{width:192px;height:108px;object-fit:contain;border-radius:8px;background:var(--line);display:block}
.badge{display:inline-block;padding:2px 8px;border-radius:999px;font-size:13px;background:var(--soft)}.badge.ok{background:#d7f0dc;color:#14532d}.badge.warn{background:#fdecc8;color:#7a4b00}.badge.err{background:#fde2e1;color:#8a1c14}
details.pgroup{margin:24px 0}details.pgroup>summary{cursor:pointer;margin-bottom:12px}details.pgroup>summary h2{display:inline;margin:0 10px 0 4px}.group-actions{background:#fff;margin:0 0 12px}
.warn-text{color:#8a4b00;font-weight:600}
details.window>summary{cursor:pointer}
.week-row{display:flex;gap:10px;align-items:center;margin:4px 0}.week-row>span{width:24px;font-size:14px;font-weight:600}.week-row>div{position:relative;flex:1;height:30px}
.week-row>div>span{position:absolute;top:0;height:30px;line-height:30px;text-indent:6px;border-radius:6px;color:#fff;font-size:13px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}.week-row>div>span.rest{background:var(--soft);color:var(--muted)}
.week-hours>div{height:18px}.week-hours>div>span{transform:translateX(-50%);height:18px;line-height:18px;text-indent:0;color:var(--muted);font-size:12px;overflow:visible}
.webnote{display:flex;flex-wrap:wrap;gap:4px 14px;font-size:14px;margin:4px 0}.webnote .warn{color:#8a4b00;font-weight:600}
.muted{color:var(--muted)}.flash{background:#fff1ec;border:1px solid var(--coral);padding:10px 14px;border-radius:10px;margin-bottom:16px}
.slide.off{opacity:.55}.comment.off{opacity:.7}.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(160px,1fr));gap:12px}.grid img,.grid video{width:100%;aspect-ratio:16/9;object-fit:cover;border-radius:8px;background:#000}
.shot{max-width:640px;border-radius:8px;overflow:hidden;background:#000}.shot img{display:block;width:100%}.shot.turned{aspect-ratio:9/16;max-width:300px;display:flex;align-items:center;justify-content:center}.shot.turned img{width:177.78%;flex-shrink:0}
pre.snippet{background:var(--soft);border-radius:8px;padding:10px 12px;overflow-x:auto;font-size:13px;white-space:pre-wrap;word-break:break-all}
.live-preview{width:420px;position:sticky;top:12px}#live-img{max-height:75vh;object-fit:contain}details.opts{border:1px solid var(--line);border-radius:10px;padding:4px 12px 12px;margin-top:16px}details.opts summary{cursor:pointer;font-weight:700;padding:8px 0}.field[hidden]{display:none}
fieldset.cats{border:0;padding:0;margin:12px 0 0}fieldset.cats legend{font-weight:600;padding:0;margin-bottom:4px}fieldset.cats label{display:inline-flex;gap:6px;align-items:center;font-weight:400;margin:4px 18px 4px 0}
.menu-cat .cat-head{align-items:flex-end}.menu-cat .cat-head label{margin-top:0}.menu-cat .cat-name{font-weight:700;font-size:18px;color:var(--navy)}
.mi{display:grid;grid-template-columns:minmax(140px,2fr) minmax(140px,2.4fr) minmax(80px,.9fr) minmax(90px,1fr) 340px;gap:8px;align-items:center;padding:6px 0;border-bottom:1px solid var(--line)}
.mi-head{font-size:13px;font-weight:700;color:var(--muted);text-transform:uppercase;letter-spacing:.04em;margin-top:12px}.mi-new{border-bottom:0;background:var(--soft);border-radius:8px;padding:8px;margin-top:8px}
.mi .acts,.menu-cat .acts{display:flex;gap:4px;flex-wrap:wrap}.mi .acts button{padding:6px 10px}.mi.soldout input{text-decoration:line-through;color:var(--muted)}.mi.soldout .acts button:first-child{background:#b42318;border-color:#b42318}
.mi.hidden-item input{opacity:.5}@media(max-width:820px){.mi{grid-template-columns:1fr 1fr}.mi-head{display:none}.mi .acts{grid-column:1/-1}}
.code{font-family:ui-monospace,monospace;font-size:22px;letter-spacing:3px}input.code{text-transform:uppercase}
.branches{display:grid;grid-template-columns:repeat(auto-fill,minmax(230px,1fr));gap:10px;margin:6px 0}.branches label{display:flex;gap:10px;align-items:flex-start;margin:0;padding:10px 12px;border:1px solid var(--line);border-radius:10px;background:#fff;cursor:pointer;font-weight:400}
.branches label:has(input:checked){border-color:var(--navy);box-shadow:0 0 0 1px var(--navy);background:var(--soft)}.branches input{margin-top:4px}.branches strong{display:block;color:var(--ink)}.branches small{display:block;color:var(--muted);font-size:13px;line-height:1.35}
.branches .sw{display:flex;flex-shrink:0;margin-top:3px}.branches .sw i{width:14px;height:14px;border-radius:50%;border:1px solid rgba(0,0,0,.15)}.branches .sw i+i{margin-left:-5px}
.login-mark{display:flex;justify-content:center;margin:48px 0 8px}.login-mark svg{width:64px;height:64px}
`;

type Tab = { href: string; label: string; /** Paden die ook bij dit tabblad horen (met alles eronder). */ also?: string[] };

/** Onderdelen met tabbladen: een knop in het menu bovenin (of in het persoonsmenu) en tabbladen bovenaan de pagina. */
export const SECTIONS: Record<"instellingen" | "platform" | "spelers", Tab[]> = {
  spelers: [
    { href: "/players", label: "Schermen" },
    { href: "/players/rapport", label: "Afspeelrapport" },
  ],
  instellingen: [
    { href: "/settings", label: "Huisstijl" },
    { href: "/users", label: "Gebruikers" },
    { href: "/integrations", label: "Koppelingen" },
    { href: "/settings/backup", label: "Backup" },
  ],
  platform: [
    { href: "/platform", label: "Organisaties", also: ["/platform/orgs"] },
    { href: "/platform/facturatie", label: "Facturatie", also: ["/platform/facturen"] },
    { href: "/platform/storingen", label: "Storingen", also: ["/platform/sticker"] },
    { href: "/platform/instellingen", label: "Instellingen" },
    { href: "/platform/backups", label: "Backups" },
  ],
};

const SECTION_NAMES = { instellingen: "Instellingen", platform: "Platformbeheer", spelers: "Spelers" } satisfies Record<keyof typeof SECTIONS, string>;

const under = (path: string, p: string) => path === p || path.startsWith(p + "/");

/** Het tabblad dat bij dit pad hoort: het langste passende pad wint; "/platform" zelf telt alleen precies. */
function currentTab(tabs: Tab[], path: string): Tab | undefined {
  let best: Tab | undefined;
  let len = -1;
  for (const t of tabs) {
    for (const p of [t.href, ...(t.also ?? [])]) {
      const hit = p === "/platform" ? path === p : under(path, p);
      if (hit && p.length > len) [best, len] = [t, p.length];
    }
  }
  return best;
}

const NAV: { href: string; label: string; admin?: boolean; menu?: boolean; section?: keyof typeof SECTIONS }[] = [
  { href: "/presentations", label: "Presentaties" },
  // Alleen bij zaken met een menukaart (horeca); de eerste menudia of categorie zet hem aan.
  { href: "/menu", label: "Menukaart", menu: true },
  { href: "/media", label: "Media" },
  { href: "/players", label: "Spelers", admin: true },
  { href: "/settings", label: "Instellingen", admin: true, section: "instellingen" },
];

const current = (on: boolean) => (on ? raw(' aria-current="page"') : "");
const navLink = (href: string, label: string, path: string, on = under(path, href)) => html`<a href="${href}"${current(on)}>${label}</a>`;

const initials = (name: string) =>
  name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("") || "?";

/** Menu onder je naam rechtsboven: account, handleiding, uitloggen en (voor de platformbeheerder) platformbeheer. */
function personMenu(user: SessionUser, path: string): Raw {
  const role = user.platformAdmin ? "Platformbeheerder" : user.role === "admin" ? "Beheerder" : "Redacteur";
  return html`<details class="me"><summary aria-label="Menu van ${user.name}"><span class="av" aria-hidden="true">${initials(user.name)}</span><span class="nm">${user.name.split(/\s+/)[0]}</span></summary>
    <div class="menu"><div class="who">${user.email} · ${role}</div>
      ${user.platformAdmin ? html`${navLink("/platform", "Platformbeheer", path, !!currentTab(SECTIONS.platform, path))}<hr>` : ""}
      ${navLink("/account", "Account", path)}${navLink("/handleiding", "Handleiding", path)}<hr>
      <form method="post" action="/logout"><button type="submit">Uitloggen</button></form></div></details>
    <script>document.addEventListener("click",function(e){document.querySelectorAll("details.me[open]").forEach(function(d){if(!d.contains(e.target))d.removeAttribute("open")})})</script>`;
}

/** Tabbladen bovenaan de pagina als die bij een onderdeel met tabbladen hoort. */
function subnav(user: SessionUser, path: string): Raw | "" {
  for (const [name, tabs] of Object.entries(SECTIONS) as [keyof typeof SECTIONS, Tab[]][]) {
    if (name === "platform" && !user.platformAdmin) continue;
    if (name !== "platform" && user.role !== "admin") continue;
    const on = currentTab(tabs, path);
    if (on)
      return html`<nav class="subnav" aria-label="${SECTION_NAMES[name]}">${tabs.map((t) => navLink(t.href, t.label, path, t === on))}</nav>`;
  }
  return "";
}

/** Naam van de organisatie, of een keuzelijst als de gebruiker bij meerdere hoort. */
function orgPicker(user: SessionUser): Raw {
  if (user.orgs.length < 2) return html`<span class="org">${user.orgName}</span>`;
  return html`<form class="org-pick" method="post" action="/switch-org"><label class="sr" for="org-pick">Organisatie</label>
    <select id="org-pick" name="org_id" onchange="this.form.submit()">${user.orgs.map(
      (o) => html`<option value="${o.id}"${o.id === user.orgId ? raw(" selected") : ""}>${o.name}</option>`,
    )}</select><noscript><button class="secondary" type="submit">Wissel</button></noscript></form>`;
}

/**
 * Ververst de pagina na een paar seconden, maar niet zolang iemand een formulier invult: anders is wat je typt weg.
 * Na een wijziging in een formulier ververst hij niet meer; opslaan laadt de pagina toch opnieuw. Ook na versturen niet:
 * verversen zou het antwoord inhalen, en na verwijderen bestaat de pagina zelf niet meer.
 */
const refreshScript = (seconds: number) => `<noscript><meta http-equiv="refresh" content="${seconds}"></noscript><script>(() => {
  let changed = false;
  for (const e of ["input", "change"]) document.addEventListener(e, () => { changed = true; });
  document.addEventListener("submit", (e) => { if (!e.defaultPrevented) changed = true; });
  const typing = () => document.activeElement?.matches("input, select, textarea");
  setInterval(() => { if (!changed && !typing()) location.reload(); }, ${seconds * 1000});
})();</script>`;

export function layout(opts: { title: string; user?: SessionUser | null; body: Raw; flash?: string | null; refresh?: number; path?: string }): string {
  const path = opts.path ?? "";
  const brand = html`<a class="brand" href="/" aria-label="${BRAND.name}, naar de startpagina">${raw(LOGO_MARK_SVG)}<span>${BRAND.name}</span></a>`;
  const user = opts.user;
  const nav = user
    ? html`<header>${brand}${orgPicker(user)}<nav class="main">${NAV.filter((n) => (!n.admin || user.role === "admin") && (!n.menu || user.hasMenu)).map((n) =>
        navLink(n.href, n.label, path, n.section ? !!currentTab(SECTIONS[n.section], path) : under(path, n.href)),
      )}</nav>${personMenu(user, path)}</header>`
    : html`<header>${brand}<nav style="margin-left:auto">${navLink("/handleiding", "Handleiding", path)}${path === "/login" ? "" : navLink("/login", "Inloggen", path)}</nav></header>`;
  return `<!doctype html><html lang="nl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
${opts.refresh ? refreshScript(opts.refresh) : ""}<title>${escapeHtml(opts.title)} · ${BRAND.name}</title>
<link rel="icon" href="/favicon.svg" type="image/svg+xml"><link rel="icon" href="/favicon.ico" sizes="64x64"><link rel="apple-touch-icon" href="/apple-touch-icon.png"><meta name="theme-color" content="#ffffff">
<style>${css}</style></head>
<body>${nav}<main>${user ? subnav(user, path) : ""}${opts.flash ? html`<div class="flash">${opts.flash}</div>` : ""}${opts.body}</main></body></html>`;
}

/** Keuze van een startsjabloon per branche (bij een nieuwe organisatie of presentatie). */
export function branchPicker(selected: string = DEFAULT_BRANCH, name = "branch"): Raw {
  return html`<div class="branches" role="radiogroup">${BRANCHES.map(
    (b) => html`<label><input type="radio" name="${name}" value="${b.id}" ${b.id === selected ? raw("checked") : ""}>
      <span class="sw" aria-hidden="true"><i style="background:${b.brand.primary}"></i><i style="background:${b.brand.accent}"></i></span>
      <span><strong>${b.label}</strong><small>${b.description}</small></span></label>`,
  )}</div>`;
}
