/**
 * Facturatie voor de platformbeheerder: telt hoeveel schermen elke organisatie per maand
 * gebruikte, rekent met de standaardprijs of de prijsafspraak van die organisatie, en maakt
 * facturen (genummerd, met btw) die als PDF te downloaden en te mailen zijn.
 *
 * Een scherm telt mee in een maand als het zich die maand op minstens zoveel dagen meldde als
 * bij "Telt mee vanaf" staat (standaard 1 dag). De speler meldt zich bij elk manifest; per dag
 * komt er één regel in player_usage_days.
 */
import { chromium } from "playwright-core";
import { config } from "./config.js";
import type { Db } from "./db.js";
import { parseEmails, sendMail } from "./mail.js";
import { localNow } from "./playlist.js";
import { html, type Raw } from "./views.js";
import { chromiumPath } from "./webpage.js";

// ---------------------------------------------------------------- instellingen

export type BillingSettings = {
  company: string;
  address: string;
  email: string;
  kvk: string;
  vatNumber: string;
  iban: string;
  priceCents: number;
  vatRate: number;
  termDays: number;
  prefix: string;
  minDays: number;
  autoCreate: boolean;
  autoSend: boolean;
  footer: string;
};

export const BILLING_DEFAULTS: BillingSettings = {
  company: "",
  address: "",
  email: "",
  kvk: "",
  vatNumber: "",
  iban: "",
  priceCents: 0,
  vatRate: 21,
  termDays: 14,
  prefix: "",
  minDays: 1,
  autoCreate: false,
  autoSend: false,
  footer: "",
};

export async function billingSettings(db: Db): Promise<BillingSettings> {
  const { rows } = await db.query("SELECT value FROM platform_settings WHERE key = 'billing'");
  const v = rows[0]?.value;
  return { ...BILLING_DEFAULTS, ...(v && typeof v === "object" ? (v as Partial<BillingSettings>) : {}) };
}

export async function saveBillingSettings(db: Db, value: BillingSettings): Promise<void> {
  await db.query(
    `INSERT INTO platform_settings (key, value) VALUES ('billing', $1::jsonb)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [JSON.stringify(value)],
  );
}

// ---------------------------------------------------------------- geld en maanden

/** "12,50", "€ 12.50" of "12" naar centen; null als het geen bedrag is. Leeg = null. */
export function parseMoney(text: string): number | null {
  const t = text.replace(/€|\s/g, "");
  if (!t) return null;
  // 1.234,56 of 1234,56 of 1234.56
  const normalized = /,\d{1,2}$/.test(t) ? t.replace(/\./g, "").replace(",", ".") : t.replace(/,/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(normalized)) return null;
  return Math.round(Number(normalized) * 100);
}

export const money = (cents: number) =>
  new Intl.NumberFormat("nl-NL", { style: "currency", currency: "EUR" }).format(cents / 100).replace(/\u00a0/g, " ");

/** Bedrag zoals in een invoerveld: 12,50. */
export const moneyInput = (cents: number | null | undefined) => (cents == null ? "" : (cents / 100).toFixed(2).replace(".", ","));

export type Month = { key: string; start: string; end: string; label: string };

/** "2026-11" naar de eerste dag, de eerste dag van de volgende maand en "november 2026". */
export function parseMonth(key: string | undefined): Month | null {
  const m = /^(\d{4})-(\d{2})$/.exec(key ?? "");
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  if (mo < 1 || mo > 12 || y < 2000 || y > 2100) return null;
  const next = mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, "0")}`;
  const label = new Date(Date.UTC(y, mo - 1, 15)).toLocaleDateString("nl-NL", { month: "long", year: "numeric", timeZone: "UTC" });
  return { key: `${y}-${m[2]}`, start: `${y}-${m[2]}-01`, end: `${next}-01`, label };
}

export function currentMonth(now = new Date()): Month {
  return parseMonth(localNow(config.timezone, now).date.slice(0, 7))!;
}

export function addMonths(month: Month, n: number): Month {
  const [y, m] = month.key.split("-").map(Number) as [number, number];
  const idx = y * 12 + (m - 1) + n;
  return parseMonth(`${Math.floor(idx / 12)}-${String((idx % 12) + 1).padStart(2, "0")}`)!;
}

const today = (now = new Date()) => localNow(config.timezone, now).date;

function addDays(date: string, days: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export const dateNl = (date: string | Date) =>
  new Date(typeof date === "string" ? `${date}T12:00:00Z` : date).toLocaleDateString("nl-NL", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: typeof date === "string" ? "UTC" : config.timezone,
  });

// ---------------------------------------------------------------- schermgebruik

const recorded = new Map<string, string>();

/** Noteert dat deze speler zich vandaag meldde. Eén keer per dag per speler naar de database. */
export async function recordUsage(db: Db, player: { id: string; org_id: string | null; name: string | null }, now = new Date()): Promise<void> {
  if (!player.org_id) return;
  const day = today(now);
  const key = `${player.id}:${player.org_id}`;
  if (recorded.get(key) === day) return;
  await db.query(
    `INSERT INTO player_usage_days (org_id, player_id, day, player_name) VALUES ($1, $2, $3, $4)
     ON CONFLICT (org_id, player_id, day) DO UPDATE SET player_name = EXCLUDED.player_name`,
    [player.org_id, player.id, day, player.name],
  );
  recorded.set(key, day);
}

export type ScreenUsage = { playerId: string; name: string; days: number; counted: boolean };

/** Schermen per organisatie in een maand, met het aantal dagen en of ze meetellen. */
export async function monthUsage(db: Db, month: Month, minDays: number, orgId?: string): Promise<Map<string, ScreenUsage[]>> {
  const { rows } = await db.query(
    `SELECT u.org_id, u.player_id, count(*)::int AS days,
            coalesce(p.name, (array_agg(u.player_name ORDER BY u.day DESC) FILTER (WHERE u.player_name IS NOT NULL))[1], 'Verwijderd scherm') AS name
       FROM player_usage_days u LEFT JOIN players p ON p.id = u.player_id
      WHERE u.day >= $1::date AND u.day < $2::date AND ($3::uuid IS NULL OR u.org_id = $3::uuid)
      GROUP BY u.org_id, u.player_id, p.name
      ORDER BY name`,
    [month.start, month.end, orgId ?? null],
  );
  const out = new Map<string, ScreenUsage[]>();
  for (const r of rows) {
    const list = out.get(r.org_id) ?? [];
    list.push({ playerId: r.player_id, name: r.name, days: r.days, counted: r.days >= Math.max(1, minDays) });
    out.set(r.org_id, list);
  }
  return out;
}

/** Aantal meetellende schermen per organisatie per maand, voor het overzicht. */
export async function usageByMonth(db: Db, months: Month[], minDays: number): Promise<Map<string, Map<string, number>>> {
  if (!months.length) return new Map();
  const { rows } = await db.query(
    `SELECT org_id, month, count(*)::int AS screens FROM (
        SELECT org_id, player_id, to_char(day, 'YYYY-MM') AS month FROM player_usage_days
         WHERE day >= $1::date AND day < $2::date GROUP BY org_id, player_id, month HAVING count(*) >= $3) u
      GROUP BY org_id, month`,
    [months[0]!.start, months[months.length - 1]!.end, Math.max(1, minDays)],
  );
  const out = new Map<string, Map<string, number>>();
  for (const r of rows) {
    const m = out.get(r.org_id) ?? new Map<string, number>();
    m.set(r.month, r.screens);
    out.set(r.org_id, m);
  }
  return out;
}

// ---------------------------------------------------------------- prijs en factuurregels

export type OrgBilling = {
  id: string;
  name: string;
  price_per_screen_cents: number | null;
  monthly_fee_cents: number;
  price_note: string;
  billing_enabled: boolean;
  billing_name: string;
  billing_address: string;
  billing_email: string;
  billing_vat_number: string;
  billing_reference: string;
};

export const ORG_BILLING_COLUMNS =
  "id, name, price_per_screen_cents, monthly_fee_cents, price_note, billing_enabled, billing_name, billing_address, billing_email, billing_vat_number, billing_reference";

export type InvoiceLine = { description: string; detail?: string; quantity: number; unitCents: number; amountCents: number };

export type Draft = {
  screens: number;
  priceCents: number;
  customPrice: boolean;
  lines: InvoiceLine[];
  subtotalCents: number;
  vatCents: number;
  totalCents: number;
};

/** Wat de factuur voor deze organisatie en maand zou worden. */
export function draftInvoice(org: OrgBilling, usage: ScreenUsage[], month: Month, s: BillingSettings): Draft {
  const counted = usage.filter((u) => u.counted);
  const priceCents = org.price_per_screen_cents ?? s.priceCents;
  const lines: InvoiceLine[] = [];
  if (counted.length && priceCents > 0) {
    const names = counted.map((u) => u.name);
    lines.push({
      description: `Schermen ${month.label}`,
      detail: names.length > 12 ? `${names.slice(0, 12).join(", ")} en nog ${names.length - 12}` : names.join(", "),
      quantity: counted.length,
      unitCents: priceCents,
      amountCents: counted.length * priceCents,
    });
  }
  if (org.monthly_fee_cents > 0) {
    lines.push({ description: `Vast bedrag ${month.label}`, quantity: 1, unitCents: org.monthly_fee_cents, amountCents: org.monthly_fee_cents });
  }
  const subtotalCents = lines.reduce((sum, l) => sum + l.amountCents, 0);
  const vatCents = Math.round((subtotalCents * s.vatRate) / 100);
  return {
    screens: counted.length,
    priceCents,
    customPrice: org.price_per_screen_cents != null,
    lines,
    subtotalCents,
    vatCents,
    totalCents: subtotalCents + vatCents,
  };
}

// ---------------------------------------------------------------- facturen maken

export type Invoice = {
  id: string;
  org_id: string | null;
  number: string;
  period: string;
  issued_on: string;
  due_on: string;
  customer: { name: string; address: string; email: string; vatNumber: string; reference: string; orgName: string };
  seller: { company: string; address: string; email: string; kvk: string; vatNumber: string; iban: string; footer: string };
  lines: InvoiceLine[];
  subtotal_cents: number;
  vat_rate: string;
  vat_cents: number;
  total_cents: number;
  sent_at: Date | null;
  sent_to: string | null;
  paid_at: Date | null;
};

export const INVOICE_COLUMNS = `id, org_id, number, to_char(period, 'YYYY-MM-DD') AS period, to_char(issued_on, 'YYYY-MM-DD') AS issued_on,
  to_char(due_on, 'YYYY-MM-DD') AS due_on, customer, seller, lines, subtotal_cents, vat_rate::text, vat_cents, total_cents, sent_at, sent_to, paid_at`;

export async function getInvoice(db: Db, id: string, orgId?: string): Promise<Invoice | null> {
  const { rows } = await db.query(`SELECT ${INVOICE_COLUMNS} FROM invoices WHERE id = $1 AND ($2::uuid IS NULL OR org_id = $2::uuid)`, [id, orgId ?? null]);
  return rows[0] ?? null;
}

export type CreateResult = { created: Array<{ id: string; number: string; orgName: string; totalCents: number }>; skipped: Array<{ orgName: string; reason: string }> };

/**
 * Maakt de facturen voor een afgelopen maand. Organisaties die al een factuur voor die maand
 * hebben, op "niet factureren" staan of niets te betalen hebben, worden overgeslagen.
 */
export async function createInvoices(db: Db, month: Month, opts: { orgIds?: string[]; now?: Date } = {}): Promise<CreateResult> {
  const s = await billingSettings(db);
  const now = opts.now ?? new Date();
  if (month.end > today(now)) throw new Error(`${month.label} is nog niet voorbij.`);
  const usage = await monthUsage(db, month, s.minDays);
  const { rows: orgs } = await db.query<OrgBilling & { has_invoice: boolean }>(
    `SELECT ${ORG_BILLING_COLUMNS}, EXISTS (SELECT 1 FROM invoices i WHERE i.org_id = o.id AND i.period = $1::date) AS has_invoice
       FROM organizations o WHERE ($2::uuid[] IS NULL OR o.id = ANY($2::uuid[])) ORDER BY name`,
    [month.start, opts.orgIds ?? null],
  );
  const result: CreateResult = { created: [], skipped: [] };
  const issued = today(now);
  const year = Number(issued.slice(0, 4));
  const seller = { company: s.company, address: s.address, email: s.email, kvk: s.kvk, vatNumber: s.vatNumber, iban: s.iban, footer: s.footer };

  const client = await db.connect();
  try {
    await client.query("BEGIN");
    // Eén tegelijk nummeren, ook als de worker en de beheerder tegelijk facturen maken.
    await client.query("SELECT pg_advisory_xact_lock(hashtext('dialoop-invoices'))");
    const { rows: last } = await client.query("SELECT coalesce(max(seq), 0)::int AS seq FROM invoices WHERE year = $1", [year]);
    let seq: number = last[0].seq;
    for (const org of orgs) {
      if (org.has_invoice) continue;
      if (!org.billing_enabled) {
        if (usage.get(org.id)?.some((u) => u.counted)) result.skipped.push({ orgName: org.name, reason: "staat op niet factureren" });
        continue;
      }
      const d = draftInvoice(org, usage.get(org.id) ?? [], month, s);
      if (d.totalCents <= 0) {
        if (d.screens) result.skipped.push({ orgName: org.name, reason: "geen prijs ingesteld" });
        continue;
      }
      seq++;
      const number = `${s.prefix}${year}-${String(seq).padStart(4, "0")}`;
      const customer = {
        name: org.billing_name || org.name,
        address: org.billing_address,
        email: org.billing_email,
        vatNumber: org.billing_vat_number,
        reference: org.billing_reference,
        orgName: org.name,
      };
      const { rows } = await client.query(
        `INSERT INTO invoices (org_id, number, seq, year, period, issued_on, due_on, customer, seller, lines, subtotal_cents, vat_rate, vat_cents, total_cents)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) RETURNING id`,
        [org.id, number, seq, year, month.start, issued, addDays(issued, s.termDays), customer, seller, JSON.stringify(d.lines), d.subtotalCents, s.vatRate, d.vatCents, d.totalCents],
      );
      result.created.push({ id: rows[0].id, number, orgName: org.name, totalCents: d.totalCents });
    }
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
  return result;
}

/**
 * Een factuur mag alleen weg als hij nog niet verstuurd is en de laatste van het jaar is, zodat
 * de nummering doorlopend blijft. Daarna kun je hem opnieuw aanmaken (bijvoorbeeld na een
 * gewijzigde prijs).
 */
export async function deletableInvoice(db: Db, inv: Invoice): Promise<boolean> {
  if (inv.sent_at || inv.paid_at) return false;
  const { rows } = await db.query("SELECT number FROM invoices WHERE year = (SELECT year FROM invoices WHERE id = $1) ORDER BY seq DESC LIMIT 1", [inv.id]);
  return rows[0]?.number === inv.number;
}

// ---------------------------------------------------------------- factuur tonen, PDF, mail

export const INVOICE_CSS = `
.invoice{background:#fff;color:#1c2033;font-family:Inter,"Liberation Sans",Arial,sans-serif;font-size:14px;line-height:1.45;max-width:800px;padding:40px;border:1px solid #e1e4ee;border-radius:12px}
.invoice h1{font-size:30px;margin:0 0 4px;color:#1c2033}.invoice .top{display:flex;justify-content:space-between;gap:24px;margin-bottom:32px}
.invoice .seller{text-align:right;white-space:pre-line}.invoice .seller strong{font-size:16px}
.invoice .meta{display:flex;justify-content:space-between;gap:24px;margin-bottom:28px}.invoice .to{white-space:pre-line}
.invoice table{width:100%;border-collapse:collapse;margin:8px 0 16px}.invoice th{text-align:left;border-bottom:2px solid #1c2033;padding:6px 4px;font-size:13px}
.invoice td{border-bottom:1px solid #e1e4ee;padding:8px 4px;vertical-align:top}.invoice .num{text-align:right;white-space:nowrap}
.invoice .detail{color:#5a6078;font-size:12px}.invoice .totals{margin-left:auto;width:300px}.invoice .totals td{border:0;padding:3px 4px}
.invoice .totals tr.total td{border-top:2px solid #1c2033;font-weight:700;font-size:16px;padding-top:8px}
.invoice .pay{margin-top:28px;padding:12px 14px;background:#f5f6fa;border-radius:8px}.invoice .foot{margin-top:24px;color:#5a6078;font-size:12px;white-space:pre-line}
@media print{.invoice{border:0;padding:0;max-width:none}}
`;

export const ibanText = (iban: string) => iban.replace(/(.{4})(?=.)/g, "$1 ");

export function invoiceFragment(inv: Invoice): Raw {
  const s = { ...inv.seller, iban: ibanText(inv.seller.iban) };
  const c = inv.customer;
  const sellerIds = [s.kvk ? `KvK ${s.kvk}` : "", s.vatNumber ? `Btw ${s.vatNumber}` : "", s.iban ? `IBAN ${s.iban}` : ""].filter(Boolean).join("\n");
  const rate = Number(inv.vat_rate);
  return html`<div class="invoice">
    <div class="top"><div><h1>Factuur</h1><div>${inv.number}</div></div>
      <div class="seller"><strong>${s.company || "(bedrijfsnaam ontbreekt)"}</strong>
${s.address}${s.email ? `\n${s.email}` : ""}${sellerIds ? `\n${sellerIds}` : ""}</div></div>
    <div class="meta"><div class="to"><strong>${c.name}</strong>${c.address ? `\n${c.address}` : ""}${c.vatNumber ? `\nBtw ${c.vatNumber}` : ""}</div>
      <table style="width:auto;margin:0"><tr><td>Factuurdatum</td><td class="num">${dateNl(inv.issued_on)}</td></tr>
        <tr><td>Vervaldatum</td><td class="num">${dateNl(inv.due_on)}</td></tr>
        <tr><td>Periode</td><td class="num">${parseMonth(inv.period.slice(0, 7))?.label ?? inv.period}</td></tr>
        ${c.reference ? html`<tr><td>Uw kenmerk</td><td class="num">${c.reference}</td></tr>` : ""}</table></div>
    <table><tr><th>Omschrijving</th><th class="num">Aantal</th><th class="num">Prijs</th><th class="num">Bedrag</th></tr>
      ${inv.lines.map(
        (l) => html`<tr><td>${l.description}${l.detail ? html`<div class="detail">${l.detail}</div>` : ""}</td><td class="num">${l.quantity}</td>
          <td class="num">${money(l.unitCents)}</td><td class="num">${money(l.amountCents)}</td></tr>`,
      )}</table>
    <table class="totals"><tr><td>Subtotaal</td><td class="num">${money(inv.subtotal_cents)}</td></tr>
      <tr><td>Btw ${String(rate).replace(".", ",")}%</td><td class="num">${money(inv.vat_cents)}</td></tr>
      <tr class="total"><td>Totaal</td><td class="num">${money(inv.total_cents)}</td></tr></table>
    <div class="pay">Graag ${money(inv.total_cents)} voor ${dateNl(inv.due_on)} overmaken${s.iban ? html` naar <strong>${s.iban}</strong>` : ""}${
      s.company ? ` t.n.v. ${s.company}` : ""
    }, onder vermelding van factuurnummer <strong>${inv.number}</strong>.</div>
    ${s.footer ? html`<div class="foot">${s.footer}</div>` : ""}</div>`;
}

/** Losse HTML-pagina van de factuur, voor de PDF. */
export function invoiceDocument(inv: Invoice): string {
  return `<!doctype html><html lang="nl"><head><meta charset="utf-8"><title>Factuur ${inv.number}</title>
<style>@page{size:A4;margin:18mm 16mm}body{margin:0}${INVOICE_CSS}</style></head><body>${invoiceFragment(inv)}</body></html>`;
}

/** De factuur als PDF, met Chromium op de server. null als er geen Chromium is. */
export async function invoicePdf(inv: Invoice): Promise<Buffer | null> {
  const exe = chromiumPath();
  if (!exe) return null;
  const browser = await chromium.launch({ executablePath: exe, headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"], timeout: 30_000 });
  try {
    const page = await browser.newPage();
    // Geen netwerk nodig: alles staat in de HTML.
    await page.route("**/*", (route) => route.abort());
    await page.setContent(invoiceDocument(inv), { waitUntil: "load" });
    return await page.pdf({ format: "A4", printBackground: true, preferCSSPageSize: true });
  } finally {
    await browser.close().catch(() => undefined);
  }
}

/** Mailt de factuur (met PDF als die kan) naar het factuuradres van de organisatie. */
export async function sendInvoice(db: Db, inv: Invoice): Promise<string> {
  let address = inv.customer.email;
  if (inv.org_id) {
    const { rows } = await db.query("SELECT billing_email FROM organizations WHERE id = $1", [inv.org_id]);
    address = rows[0]?.billing_email || address;
  }
  const to = parseEmails(address ?? "");
  if (!to.length) throw new Error(`Er is geen factuur-e-mailadres ingevuld voor ${inv.customer.orgName}.`);
  const pdf = await invoicePdf(inv);
  const period = parseMonth(inv.period.slice(0, 7))?.label ?? inv.period;
  const link = config.publicUrl ? `\n\nJe vindt de factuur ook als je inlogt, bij Account > Facturen:\n${config.publicUrl}/facturen/${inv.id}` : "";
  const text =
    `Beste ${inv.customer.name},\n\n` +
    `${pdf ? "In de bijlage vind je" : "Hierbij"} factuur ${inv.number} voor ${period}: ${money(inv.total_cents)} (inclusief btw).\n` +
    `Graag betalen voor ${dateNl(inv.due_on)}${inv.seller.iban ? ` op ${ibanText(inv.seller.iban)}` : ""}${inv.seller.company ? ` t.n.v. ${inv.seller.company}` : ""}, ` +
    `onder vermelding van ${inv.number}.${link}\n\nMet vriendelijke groet,\n${inv.seller.company}`;
  await sendMail(db, to, `Factuur ${inv.number}${inv.seller.company ? ` van ${inv.seller.company}` : ""}`, text, {
    attachments: pdf ? [{ filename: `factuur-${inv.number}.pdf`, content: pdf, contentType: "application/pdf" }] : [],
    replyTo: inv.seller.email || undefined,
  });
  await db.query("UPDATE invoices SET sent_at = now(), sent_to = $2 WHERE id = $1", [inv.id, to.join(", ")]);
  return to.join(", ");
}

// ---------------------------------------------------------------- automatisch

/**
 * Op de eerste dag van de maand (of later, als de server toen uit stond) de facturen van de
 * vorige maand maken, en als dat aanstaat ook mailen. Eén keer per maand.
 */
export async function autoBilling(db: Db, now = new Date()): Promise<CreateResult | null> {
  const s = await billingSettings(db);
  if (!s.autoCreate) return null;
  const previous = addMonths(currentMonth(now), -1);
  const { rows } = await db.query("SELECT value FROM platform_settings WHERE key = 'billing_auto_done'");
  if (rows[0]?.value === previous.key) return null;
  const result = await createInvoices(db, previous, { now });
  await db.query(
    `INSERT INTO platform_settings (key, value) VALUES ('billing_auto_done', $1::jsonb)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [JSON.stringify(previous.key)],
  );
  if (s.autoSend) {
    for (const c of result.created) {
      const inv = await getInvoice(db, c.id);
      if (inv) await sendInvoice(db, inv).catch((err) => console.error(`Factuur ${c.number} versturen mislukt:`, (err as Error).message));
    }
  }
  return result;
}

