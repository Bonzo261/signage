import type { SessionUser } from "./auth.js";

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
*{box-sizing:border-box}body{margin:0;font-family:system-ui,-apple-system,"Segoe UI",sans-serif;background:#f4f6f9;color:#1b2430}
a{color:#0b5fa5}header{display:flex;align-items:center;gap:24px;padding:12px 24px;background:#0b5fa5;color:#fff;flex-wrap:wrap}
header a{color:#fff;text-decoration:none;font-weight:600}header .org{margin-right:auto;font-weight:700;font-size:18px}
main{max-width:1100px;margin:24px auto;padding:0 16px}h1{font-size:26px;margin:0 0 16px}h2{font-size:19px;margin:28px 0 12px}
.card{background:#fff;border:1px solid #dde3ea;border-radius:10px;padding:16px;margin-bottom:12px}
.row{display:flex;gap:12px;align-items:center;flex-wrap:wrap}.grow{flex:1}
label{display:block;font-weight:600;margin:12px 0 4px}input[type=text],input[type=email],input[type=password],input[type=number],input[type=date],input[type=time],textarea,select{width:100%;padding:8px 10px;border:1px solid #c4ccd6;border-radius:6px;font:inherit}
textarea{min-height:140px}.help{color:#5b6675;font-size:14px;margin-top:4px}
button,.btn{display:inline-block;padding:8px 14px;border-radius:6px;border:1px solid #0b5fa5;background:#0b5fa5;color:#fff;font:inherit;cursor:pointer;text-decoration:none}
button.secondary,.btn.secondary{background:#fff;color:#0b5fa5}button.danger{background:#fff;color:#b42318;border-color:#b42318}
form.inline{display:inline}.thumb{width:192px;height:108px;object-fit:cover;border-radius:6px;background:#dde3ea;display:block}
.badge{display:inline-block;padding:2px 8px;border-radius:999px;font-size:13px;background:#e8edf3}.badge.ok{background:#d7f0dc;color:#14532d}.badge.warn{background:#fdecc8;color:#7a4b00}.badge.err{background:#fde2e1;color:#8a1c14}
.muted{color:#5b6675}.flash{background:#fdecc8;border:1px solid #f5b301;padding:10px 14px;border-radius:8px;margin-bottom:16px}
.slide.off{opacity:.55}.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(160px,1fr));gap:12px}.grid img,.grid video{width:100%;aspect-ratio:16/9;object-fit:cover;border-radius:6px;background:#000}
details.opts{border:1px solid #dde3ea;border-radius:8px;padding:4px 12px 12px;margin-top:16px}details.opts summary{cursor:pointer;font-weight:700;padding:8px 0}.field[hidden]{display:none}
.code{font-family:ui-monospace,monospace;font-size:22px;letter-spacing:3px;text-transform:uppercase}
`;

export function layout(opts: { title: string; user?: SessionUser | null; body: Raw; flash?: string | null; refresh?: number }): string {
  const nav = opts.user
    ? html`<header><span class="org">${opts.user.orgName}</span><a href="/presentations">Presentaties</a><a href="/media">Media</a>${opts.user.role === "admin" ? html`<a href="/players">Spelers</a><a href="/settings">Huisstijl</a><a href="/users">Gebruikers</a>` : ""}${opts.user.platformAdmin ? html`<a href="/platform">Platform</a>` : ""}<a href="/account">Account</a>
        <form class="inline" method="post" action="/logout"><button class="secondary" type="submit">Uitloggen</button></form></header>`
    : html`<header><span class="org">Signage</span></header>`;
  return `<!doctype html><html lang="nl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
${opts.refresh ? `<meta http-equiv="refresh" content="${opts.refresh}">` : ""}<title>${escapeHtml(opts.title)} · Signage</title><style>${css}</style></head>
<body>${nav}<main>${opts.flash ? html`<div class="flash">${opts.flash}</div>` : ""}${opts.body}</main></body></html>`;
}
