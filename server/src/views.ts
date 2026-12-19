import type { SessionUser } from "./auth.js";
import { BRAND, LOGO_MARK_SVG } from "./brand.js";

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
header .org{margin-right:auto;font-size:14px;font-weight:600;color:var(--muted);background:var(--soft);border-radius:999px;padding:4px 12px}
header .org-pick{margin-right:auto;display:flex;gap:6px;align-items:center}header .org-pick select{width:auto;font-size:14px;font-weight:600;color:var(--navy);background:var(--soft);border-radius:999px;padding:4px 12px;margin:0}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}
header nav{display:flex;gap:4px;flex-wrap:wrap;align-items:center}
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
.webnote{display:flex;flex-wrap:wrap;gap:4px 14px;font-size:14px;margin:4px 0}.webnote .warn{color:#8a4b00;font-weight:600}
.muted{color:var(--muted)}.flash{background:#fff1ec;border:1px solid var(--coral);padding:10px 14px;border-radius:10px;margin-bottom:16px}
.slide.off{opacity:.55}.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(160px,1fr));gap:12px}.grid img,.grid video{width:100%;aspect-ratio:16/9;object-fit:cover;border-radius:8px;background:#000}
.shot{max-width:640px;border-radius:8px;overflow:hidden;background:#000}.shot img{display:block;width:100%}.shot.turned{aspect-ratio:9/16;max-width:300px;display:flex;align-items:center;justify-content:center}.shot.turned img{width:177.78%;flex-shrink:0}
pre.snippet{background:var(--soft);border-radius:8px;padding:10px 12px;overflow-x:auto;font-size:13px;white-space:pre-wrap;word-break:break-all}
.live-preview{width:420px;position:sticky;top:12px}#live-img{max-height:75vh;object-fit:contain}details.opts{border:1px solid var(--line);border-radius:10px;padding:4px 12px 12px;margin-top:16px}details.opts summary{cursor:pointer;font-weight:700;padding:8px 0}.field[hidden]{display:none}
.code{font-family:ui-monospace,monospace;font-size:22px;letter-spacing:3px;text-transform:uppercase}
.login-mark{display:flex;justify-content:center;margin:48px 0 8px}.login-mark svg{width:64px;height:64px}
`;

const NAV: { href: string; label: string; admin?: boolean }[] = [
  { href: "/presentations", label: "Presentaties" },
  { href: "/media", label: "Media" },
  { href: "/players", label: "Spelers", admin: true },
  { href: "/settings", label: "Huisstijl", admin: true },
  { href: "/users", label: "Gebruikers", admin: true },
  { href: "/integrations", label: "Koppelingen", admin: true },
];

const navLink = (href: string, label: string, path: string) =>
  html`<a href="${href}"${path === href || path.startsWith(href + "/") ? raw(' aria-current="page"') : ""}>${label}</a>`;

/** Naam van de organisatie, of een keuzelijst als de gebruiker bij meerdere hoort. */
function orgPicker(user: SessionUser): Raw {
  if (user.orgs.length < 2) return html`<span class="org">${user.orgName}</span>`;
  return html`<form class="org-pick" method="post" action="/switch-org"><label class="sr" for="org-pick">Organisatie</label>
    <select id="org-pick" name="org_id" onchange="this.form.submit()">${user.orgs.map(
      (o) => html`<option value="${o.id}"${o.id === user.orgId ? raw(" selected") : ""}>${o.name}</option>`,
    )}</select><noscript><button class="secondary" type="submit">Wissel</button></noscript></form>`;
}

export function layout(opts: { title: string; user?: SessionUser | null; body: Raw; flash?: string | null; refresh?: number; path?: string }): string {
  const path = opts.path ?? "";
  const brand = html`<a class="brand" href="/" aria-label="${BRAND.name}, naar de startpagina">${raw(LOGO_MARK_SVG)}<span>${BRAND.name}</span></a>`;
  const user = opts.user;
  const nav = user
    ? html`<header>${brand}${orgPicker(user)}<nav>${NAV.filter((n) => !n.admin || user.role === "admin").map((n) => navLink(n.href, n.label, path))}${user.platformAdmin ? navLink("/platform", "Platform", path) : ""}${navLink("/account", "Account", path)}${navLink("/handleiding", "Handleiding", path)}
        <form class="inline" method="post" action="/logout"><button class="secondary" type="submit">Uitloggen</button></form></nav></header>`
    : html`<header>${brand}<nav style="margin-left:auto">${navLink("/handleiding", "Handleiding", path)}${path === "/login" ? "" : navLink("/login", "Inloggen", path)}</nav></header>`;
  return `<!doctype html><html lang="nl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
${opts.refresh ? `<meta http-equiv="refresh" content="${opts.refresh}">` : ""}<title>${escapeHtml(opts.title)} · ${BRAND.name}</title>
<link rel="icon" href="/favicon.svg" type="image/svg+xml"><link rel="icon" href="/favicon.ico" sizes="64x64"><link rel="apple-touch-icon" href="/apple-touch-icon.png"><meta name="theme-color" content="#ffffff">
<style>${css}</style></head>
<body>${nav}<main>${opts.flash ? html`<div class="flash">${opts.flash}</div>` : ""}${opts.body}</main></body></html>`;
}
