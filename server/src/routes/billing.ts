import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import {
  BILLING_DEFAULTS,
  INVOICE_COLUMNS,
  INVOICE_CSS,
  ORG_BILLING_COLUMNS,
  addMonths,
  billingSettings,
  createInvoices,
  currentMonth,
  dateNl,
  deletableInvoice,
  draftInvoice,
  getInvoice,
  invoiceFragment,
  invoicePdf,
  money,
  moneyInput,
  monthUsage,
  parseMoney,
  parseMonth,
  saveBillingSettings,
  sendInvoice,
  usageByMonth,
  type Invoice,
  type Month,
  type OrgBilling,
} from "../billing.js";
import type { Db } from "../db.js";
import { mailConfigured, parseEmails } from "../mail.js";
import { html, raw, type Raw } from "../views.js";
import { go, send, uuid } from "./common.js";

/**
 * Facturatie. Voor de platformbeheerder (onder /platform, daar al afgeschermd): schermgebruik per
 * organisatie per maand, prijsafspraken, facturen maken, mailen en als betaald markeren.
 * Voor de beheerder van een organisatie: de eigen facturen bekijken en downloaden (/facturen).
 */

const status = (inv: Pick<Invoice, "sent_at" | "paid_at" | "due_on">) =>
  inv.paid_at
    ? html`<span class="badge ok">betaald</span>`
    : inv.due_on < new Date().toISOString().slice(0, 10)
    ? html`<span class="badge err">te laat</span>`
    : inv.sent_at
    ? html`<span class="badge">verstuurd</span>`
    : html`<span class="badge warn">nog niet verstuurd</span>`;

const monthLabel = (period: string) => parseMonth(period.slice(0, 7))?.label ?? period;

function pdfReply(reply: FastifyReply, inv: Invoice, pdf: Buffer | null) {
  if (!pdf) return reply.code(503).type("text/plain; charset=utf-8").send("Er staat geen Chromium op de server, dus er kan geen PDF worden gemaakt. Gebruik Afdrukken in de browser.");
  return reply.type("application/pdf").header("content-disposition", `inline; filename="factuur-${inv.number}.pdf"`).send(pdf);
}

export async function billingRoutes(app: FastifyInstance, { db }: { db: Db }) {
  // ------------------------------------------------------------ overzicht per maand

  async function overview(month: Month): Promise<Raw> {
    const s = await billingSettings(db);
    const now = currentMonth();
    const finished = month.key < now.key;
    const usage = await monthUsage(db, month, s.minDays);
    const { rows: orgs } = await db.query<OrgBilling>(`SELECT ${ORG_BILLING_COLUMNS} FROM organizations o ORDER BY name`);
    const { rows: invoices } = await db.query<Invoice>(`SELECT ${INVOICE_COLUMNS} FROM invoices WHERE period = $1::date ORDER BY seq`, [month.start]);
    const byOrg = new Map(invoices.map((i) => [i.org_id, i]));
    const { rows: open } = await db.query<Invoice>(`SELECT ${INVOICE_COLUMNS} FROM invoices WHERE paid_at IS NULL ORDER BY year, seq`);

    const months = Array.from({ length: 6 }, (_, i) => addMonths(now, i - 5));
    const history = await usageByMonth(db, months, s.minDays);
    const choices = Array.from({ length: 13 }, (_, i) => addMonths(now, -i));

    let toCreate = 0;
    let sum = 0;
    const rows = orgs.map((o) => {
      const d = draftInvoice(o, usage.get(o.id) ?? [], month, s);
      const inv = byOrg.get(o.id);
      if (!inv && o.billing_enabled && d.totalCents > 0) toCreate++;
      sum += inv ? inv.subtotal_cents : o.billing_enabled ? d.subtotalCents : 0;
      return html`<tr style="border-top:1px solid #e3e8ee"><td><a href="/platform/orgs/${o.id}/facturatie">${o.name}</a></td>
        <td>${d.screens}${(usage.get(o.id)?.length ?? 0) > d.screens ? html` <span class="muted">(+${usage.get(o.id)!.length - d.screens} te kort)</span>` : ""}</td>
        <td>${money(d.priceCents)}${d.customPrice ? html` <span class="badge">afspraak</span>` : ""}</td>
        <td>${o.monthly_fee_cents ? money(o.monthly_fee_cents) : "–"}</td>
        <td>${o.billing_enabled ? money(inv ? inv.subtotal_cents : d.subtotalCents) : html`<span class="muted">niet factureren</span>`}</td>
        <td>${inv ? html`<a href="/platform/facturen/${inv.id}">${inv.number}</a> ${status(inv)}` : finished ? "–" : html`<span class="muted">loopt nog</span>`}</td></tr>`;
    });

    const missing = [!s.company && "je bedrijfsnaam", !s.iban && "je IBAN", !s.priceCents && "een standaardprijs per scherm"].filter(Boolean);
    return html`<p><a href="/platform">&larr; Platformbeheer</a></p>
      <h1>Facturatie</h1>
      ${missing.length
        ? html`<div class="card"><span class="badge warn">nog instellen</span> Vul eerst ${missing.join(", ")} in bij
            <a href="/platform/facturatie/instellingen">Instellingen facturatie</a>.</div>`
        : ""}
      <form class="row" method="get" action="/platform/facturatie" style="margin-bottom:12px">
        <label for="mm" style="margin:0">Maand</label>
        <select id="mm" name="maand" style="width:auto" onchange="this.form.submit()">${choices.map(
          (m) => html`<option value="${m.key}"${m.key === month.key ? raw(" selected") : ""}>${m.label}${m.key === now.key ? " (loopt nog)" : ""}</option>`,
        )}</select><noscript><button class="secondary" type="submit">Tonen</button></noscript>
        <span class="grow"></span>
        <a href="/platform/facturatie/instellingen">Instellingen facturatie</a>
        <a href="/platform/facturatie/export?maand=${month.key}">Download als CSV</a></form>

      <h2>Schermen in ${month.label}</h2>
      <p class="muted">Een scherm telt mee als het zich die maand op minstens ${s.minDays} ${s.minDays === 1 ? "dag" : "dagen"} meldde.
        Klik op een organisatie voor de prijsafspraak, factuurgegevens en welke schermen het waren.</p>
      <table class="card" style="width:100%;border-collapse:collapse">
        <tr style="text-align:left"><th>Organisatie</th><th>Schermen</th><th>Prijs per scherm</th><th>Vast per maand</th><th>Excl. btw</th><th>Factuur</th></tr>
        ${rows}
        <tr style="border-top:2px solid #1c2033"><td colspan="4"><strong>Totaal</strong></td><td><strong>${money(sum)}</strong></td><td></td></tr>
      </table>
      ${finished
        ? toCreate
          ? html`<form method="post" action="/platform/facturatie/aanmaken"><input type="hidden" name="maand" value="${month.key}">
              <button type="submit">${toCreate === 1 ? "1 factuur" : `${toCreate} facturen`} aanmaken voor ${month.label}</button>
              <div class="help">Je ziet ze daarna eerst zelf; versturen doe je per factuur of met de knop hieronder.</div></form>`
          : html`<p class="muted">Er zijn geen facturen meer aan te maken voor ${month.label}.</p>`
        : html`<p class="muted">${month.label} loopt nog. Facturen maak je als de maand voorbij is${s.autoCreate ? "; dat gebeurt op de 1e automatisch" : ""}.</p>`}
      ${invoices.some((i) => !i.sent_at)
        ? html`<form method="post" action="/platform/facturatie/versturen"><input type="hidden" name="maand" value="${month.key}">
            <button class="secondary" type="submit">Alle niet verstuurde facturen van ${month.label} mailen</button></form>`
        : ""}

      <h2>Openstaande facturen (${open.length})</h2>
      ${open.length
        ? html`<table class="card" style="width:100%;border-collapse:collapse">
            <tr style="text-align:left"><th>Nummer</th><th>Organisatie</th><th>Periode</th><th>Vervalt</th><th>Totaal</th><th></th></tr>
            ${open.map(
              (i) => html`<tr style="border-top:1px solid #e3e8ee"><td><a href="/platform/facturen/${i.id}">${i.number}</a></td><td>${i.customer.orgName}</td>
                <td>${monthLabel(i.period)}</td><td>${dateNl(i.due_on)}</td><td>${money(i.total_cents)}</td><td>${status(i)}</td></tr>`,
            )}
            <tr style="border-top:2px solid #1c2033"><td colspan="4"><strong>Nog te ontvangen</strong></td><td><strong>${money(open.reduce((t, i) => t + i.total_cents, 0))}</strong></td><td></td></tr></table>`
        : html`<p class="muted">Alles is betaald.</p>`}

      <h2>Schermen per maand</h2>
      <table class="card" style="width:100%;border-collapse:collapse">
        <tr style="text-align:left"><th>Organisatie</th>${months.map((m) => html`<th>${m.label.replace(/ \d{4}$/, "")}</th>`)}</tr>
        ${orgs.map(
          (o) => html`<tr style="border-top:1px solid #e3e8ee"><td>${o.name}</td>${months.map((m) => html`<td>${history.get(o.id)?.get(m.key) ?? 0}</td>`)}</tr>`,
        )}</table>`;
  }

  app.get("/platform/facturatie", async (req, reply) => {
    const q = req.query as Record<string, string>;
    const month = parseMonth(q.maand) ?? addMonths(currentMonth(), -1);
    return send(reply, req, "Facturatie", await overview(month));
  });

  app.get("/platform/facturatie/export", async (req, reply) => {
    const month = parseMonth((req.query as Record<string, string>).maand) ?? addMonths(currentMonth(), -1);
    const s = await billingSettings(db);
    const usage = await monthUsage(db, month, s.minDays);
    const { rows: orgs } = await db.query<OrgBilling>(`SELECT ${ORG_BILLING_COLUMNS} FROM organizations o ORDER BY name`);
    const { rows: invoices } = await db.query("SELECT org_id, number FROM invoices WHERE period = $1::date", [month.start]);
    const cell = (v: unknown) => {
      const t = String(v ?? "");
      return /[";\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
    };
    const lines = [["Organisatie", "Schermen", "Prijs per scherm", "Vast per maand", "Excl. btw", "Factureren", "Factuur", "Schermnamen"].join(";")];
    for (const o of orgs) {
      const list = usage.get(o.id) ?? [];
      const d = draftInvoice(o, list, month, s);
      lines.push(
        [o.name, d.screens, moneyInput(d.priceCents), moneyInput(o.monthly_fee_cents), moneyInput(d.subtotalCents), o.billing_enabled ? "ja" : "nee",
          invoices.find((i) => i.org_id === o.id)?.number ?? "", list.filter((u) => u.counted).map((u) => u.name).join(", ")]
          .map(cell)
          .join(";"),
      );
    }
    return reply
      .type("text/csv; charset=utf-8")
      .header("content-disposition", `attachment; filename="schermgebruik-${month.key}.csv"`)
      .send("\ufeff" + lines.join("\r\n") + "\r\n");
  });

  app.post("/platform/facturatie/aanmaken", async (req, reply) => {
    const body = req.body as Record<string, string>;
    const month = parseMonth(body?.maand);
    if (!month) return go(reply, "/platform/facturatie", "Kies een maand.");
    const orgIds = body.org_id && uuid.safeParse(body.org_id).success ? [body.org_id] : undefined;
    const back = orgIds ? `/platform/orgs/${orgIds[0]}/facturatie` : `/platform/facturatie?maand=${month.key}`;
    try {
      const r = await createInvoices(db, month, { orgIds });
      const skipped = r.skipped.length ? ` Overgeslagen: ${r.skipped.map((x) => `${x.orgName} (${x.reason})`).join(", ")}.` : "";
      if (orgIds && r.created.length === 1) return go(reply, `/platform/facturen/${r.created[0]!.id}`, `Factuur ${r.created[0]!.number} aangemaakt.`);
      return go(reply, back, `${r.created.length === 1 ? "1 factuur" : `${r.created.length} facturen`} aangemaakt.${skipped}`);
    } catch (err) {
      return go(reply, back, (err as Error).message);
    }
  });

  app.post("/platform/facturatie/versturen", async (req, reply) => {
    const month = parseMonth((req.body as Record<string, string>)?.maand);
    if (!month) return go(reply, "/platform/facturatie", "Kies een maand.");
    const back = `/platform/facturatie?maand=${month.key}`;
    if (!(await mailConfigured(db))) return go(reply, back, "Stel eerst een mailserver in bij Platform > Instellingen.");
    const { rows } = await db.query<Invoice>(`SELECT ${INVOICE_COLUMNS} FROM invoices WHERE period = $1::date AND sent_at IS NULL ORDER BY seq`, [month.start]);
    const ok: string[] = [];
    const failed: string[] = [];
    for (const inv of rows) {
      try {
        await sendInvoice(db, inv);
        ok.push(inv.number);
      } catch (err) {
        failed.push(`${inv.number}: ${(err as Error).message}`);
      }
    }
    return go(reply, back, `${ok.length} verstuurd.${failed.length ? ` Niet gelukt: ${failed.join(" ")}` : ""}`);
  });

  // ------------------------------------------------------------ instellingen

  app.get("/platform/facturatie/instellingen", async (req, reply) => {
    const s = await billingSettings(db);
    const check = (on: boolean) => (on ? raw("checked") : "");
    return send(
      reply,
      req,
      "Facturatie",
      html`<p><a href="/platform/facturatie">&larr; Facturatie</a></p>
      <h1>Instellingen facturatie</h1>
      <form class="card" method="post" action="/platform/facturatie/instellingen">
        <h2 style="margin-top:0">Jouw gegevens op de factuur</h2>
        <div class="row"><div class="grow"><label for="bc">Bedrijfsnaam</label><input id="bc" type="text" name="company" value="${s.company}" maxlength="120"></div>
          <div class="grow"><label for="be">E-mailadres</label><input id="be" type="email" name="email" value="${s.email}" maxlength="200">
            <div class="help">Klanten die op de factuurmail antwoorden, mailen hiernaartoe.</div></div></div>
        <label for="ba">Adres</label><textarea id="ba" name="address" rows="3" style="min-height:0" maxlength="300">${s.address}</textarea>
        <div class="row"><div class="grow"><label for="bk">KvK-nummer</label><input id="bk" type="text" name="kvk" value="${s.kvk}" maxlength="20"></div>
          <div class="grow"><label for="bv">Btw-nummer</label><input id="bv" type="text" name="vatNumber" value="${s.vatNumber}" maxlength="30"></div>
          <div class="grow"><label for="bi">IBAN</label><input id="bi" type="text" name="iban" value="${s.iban}" maxlength="40"></div></div>
        <label for="bf">Tekst onderaan de factuur</label><textarea id="bf" name="footer" rows="2" style="min-height:0" maxlength="500">${s.footer}</textarea>

        <h2>Prijs en btw</h2>
        <div class="row"><div><label for="bp">Standaardprijs per scherm per maand (excl. btw)</label><input id="bp" type="text" name="price" value="${moneyInput(s.priceCents)}" placeholder="15,00" style="width:160px"></div>
          <div><label for="br">Btw (%)</label><input id="br" type="number" name="vatRate" value="${String(s.vatRate)}" min="0" max="100" step="0.01" style="width:110px"></div>
          <div><label for="bt">Betaaltermijn (dagen)</label><input id="bt" type="number" name="termDays" value="${String(s.termDays)}" min="0" max="120" style="width:110px"></div>
          <div><label for="bm">Scherm telt mee vanaf</label><input id="bm" type="number" name="minDays" value="${String(s.minDays)}" min="1" max="31" style="width:90px"> dag(en) per maand</div></div>
        <div class="help">Een prijsafspraak met één organisatie stel je in bij die organisatie (Facturatie &rarr; klik op de naam).
          De prijs op de homepage staat los hiervan, bij Platform &gt; Instellingen.</div>
        <label for="bx">Voorvoegsel factuurnummer</label><input id="bx" type="text" name="prefix" value="${s.prefix}" maxlength="10" placeholder="Bijv. DL-" style="width:160px">
        <div class="help">Nummers lopen per jaar door: ${s.prefix || ""}${new Date().getFullYear()}-0001, ${s.prefix || ""}${new Date().getFullYear()}-0002, …</div>

        <h2>Automatisch</h2>
        <label><input type="checkbox" name="autoCreate" value="1" ${check(s.autoCreate)}> Op de 1e van de maand de facturen van de vorige maand aanmaken</label>
        <label><input type="checkbox" name="autoSend" value="1" ${check(s.autoSend)}> En ze meteen mailen naar het factuuradres van elke organisatie</label>
        <div class="help">Zonder mailen maak je ze automatisch aan en verstuur je ze zelf na een controle.</div>
        <p><button type="submit">Opslaan</button></p></form>`,
    );
  });

  app.post("/platform/facturatie/instellingen", async (req, reply) => {
    const back = "/platform/facturatie/instellingen";
    const text = (max: number) => z.string().trim().max(max).default("");
    const body = z
      .object({
        company: text(120),
        email: text(200),
        address: text(300),
        kvk: text(20),
        vatNumber: text(30),
        iban: text(40),
        footer: text(500),
        price: text(20),
        vatRate: z.coerce.number().min(0).max(100).default(BILLING_DEFAULTS.vatRate),
        termDays: z.coerce.number().int().min(0).max(120).default(BILLING_DEFAULTS.termDays),
        minDays: z.coerce.number().int().min(1).max(31).default(1),
        prefix: text(10).refine((p) => /^[A-Za-z0-9-]*$/.test(p)),
        autoCreate: z.string().optional(),
        autoSend: z.string().optional(),
      })
      .safeParse(req.body ?? {});
    if (!body.success) return go(reply, back, "Controleer de velden: het voorvoegsel mag alleen letters, cijfers en - bevatten.");
    const b = body.data;
    const priceCents = b.price ? parseMoney(b.price) : 0;
    if (priceCents === null) return go(reply, back, "Vul de prijs in als bedrag, bijvoorbeeld 15,00.");
    if (b.email && !parseEmails(b.email).length) return go(reply, back, "Vul een geldig e-mailadres in.");
    await saveBillingSettings(db, {
      company: b.company,
      email: b.email.toLowerCase(),
      address: b.address,
      kvk: b.kvk,
      vatNumber: b.vatNumber,
      iban: b.iban.replace(/\s+/g, "").toUpperCase(),
      footer: b.footer,
      priceCents,
      vatRate: Math.round(b.vatRate * 100) / 100,
      termDays: b.termDays,
      minDays: b.minDays,
      prefix: b.prefix,
      autoCreate: b.autoCreate === "1",
      autoSend: b.autoCreate === "1" && b.autoSend === "1",
    });
    return go(reply, back, "Instellingen opgeslagen.");
  });

  // ------------------------------------------------------------ per organisatie

  app.get<{ Params: { id: string } }>("/platform/orgs/:id/facturatie", async (req, reply) => {
    if (!uuid.safeParse(req.params.id).success) return reply.code(404).send("Niet gevonden");
    const { rows } = await db.query<OrgBilling>(`SELECT ${ORG_BILLING_COLUMNS} FROM organizations o WHERE id = $1`, [req.params.id]);
    const org = rows[0];
    if (!org) return reply.code(404).send("Niet gevonden");
    const s = await billingSettings(db);
    const now = currentMonth();
    const previous = addMonths(now, -1);
    const months = Array.from({ length: 12 }, (_, i) => addMonths(now, -i));
    const history = (await usageByMonth(db, [...months].reverse(), s.minDays)).get(org.id);
    const { rows: invoices } = await db.query<Invoice>(`SELECT ${INVOICE_COLUMNS} FROM invoices WHERE org_id = $1 ORDER BY year DESC, seq DESC`, [org.id]);
    const thisMonth = (await monthUsage(db, now, s.minDays, org.id)).get(org.id) ?? [];
    const prevUsage = (await monthUsage(db, previous, s.minDays, org.id)).get(org.id) ?? [];
    const prevDraft = draftInvoice(org, prevUsage, previous, s);
    const prevInvoice = invoices.find((i) => i.period.startsWith(previous.key));
    return send(
      reply,
      req,
      "Facturatie",
      html`<p><a href="/platform/facturatie">&larr; Facturatie</a> · <a href="/platform/orgs/${org.id}">Gebruikers van ${org.name}</a></p>
      <h1>${org.name}: facturatie</h1>
      <form class="card" method="post" action="/platform/orgs/${org.id}/facturatie">
        <h2 style="margin-top:0">Prijsafspraak</h2>
        <div class="row"><div><label for="op">Prijs per scherm per maand (excl. btw)</label>
            <input id="op" type="text" name="price" value="${moneyInput(org.price_per_screen_cents)}" placeholder="Standaard: ${moneyInput(s.priceCents) || "niet ingesteld"}" style="width:220px"></div>
          <div><label for="of">Vast bedrag per maand (excl. btw)</label><input id="of" type="text" name="fee" value="${org.monthly_fee_cents ? moneyInput(org.monthly_fee_cents) : ""}" placeholder="0,00" style="width:180px"></div></div>
        <div class="help">Laat de prijs leeg voor de standaardprijs (${s.priceCents ? money(s.priceCents) : "nog niet ingesteld"}). 0,00 = schermen gratis.
          Een vast bedrag komt er elke maand bij, ook zonder schermen.</div>
        <label for="on">Notitie bij de afspraak</label><input id="on" type="text" name="note" value="${org.price_note}" maxlength="300" placeholder="Bijv. korting afgesproken tot eind 2027">
        <div class="help">Alleen voor jou; komt niet op de factuur.</div>
        <label><input type="checkbox" name="enabled" value="1" ${org.billing_enabled ? raw("checked") : ""}> Deze organisatie factureren</label>
        <div class="help">Uit voor je eigen test-organisatie of een gratis klant.</div>

        <h2>Factuurgegevens</h2>
        <div class="row"><div class="grow"><label for="bn">Naam op de factuur</label><input id="bn" type="text" name="billing_name" value="${org.billing_name}" placeholder="${org.name}" maxlength="150"></div>
          <div class="grow"><label for="bm">E-mailadres voor facturen</label><input id="bm" type="email" name="billing_email" value="${org.billing_email}" maxlength="200"></div></div>
        <label for="ba">Adres</label><textarea id="ba" name="billing_address" rows="3" style="min-height:0" maxlength="300">${org.billing_address}</textarea>
        <div class="row"><div class="grow"><label for="bv">Btw-nummer klant</label><input id="bv" type="text" name="billing_vat_number" value="${org.billing_vat_number}" maxlength="30"></div>
          <div class="grow"><label for="br">Kenmerk of inkoopnummer</label><input id="br" type="text" name="billing_reference" value="${org.billing_reference}" maxlength="60"></div></div>
        <p><button type="submit">Opslaan</button></p></form>

      <h2>${previous.label}</h2>
      <div class="card">${prevInvoice
        ? html`Factuur <a href="/platform/facturen/${prevInvoice.id}">${prevInvoice.number}</a>: ${money(prevInvoice.total_cents)} ${status(prevInvoice)}`
        : html`<p style="margin-top:0">${prevDraft.screens} ${prevDraft.screens === 1 ? "scherm" : "schermen"}, samen ${money(prevDraft.subtotalCents)} excl. btw (${money(prevDraft.totalCents)} incl.).</p>
          ${org.billing_enabled && prevDraft.totalCents > 0
            ? html`<form method="post" action="/platform/facturatie/aanmaken"><input type="hidden" name="maand" value="${previous.key}"><input type="hidden" name="org_id" value="${org.id}">
                <button type="submit">Factuur aanmaken</button></form>`
            : html`<span class="muted">Er valt niets te factureren.</span>`}`}</div>

      <h2>Schermen deze maand (${now.label})</h2>
      ${thisMonth.length
        ? html`<table class="card" style="width:100%;border-collapse:collapse"><tr style="text-align:left"><th>Scherm</th><th>Dagen in gebruik</th><th>Telt mee</th></tr>
            ${thisMonth.map((u) => html`<tr style="border-top:1px solid #e3e8ee"><td>${u.name}</td><td>${u.days}</td><td>${u.counted ? "ja" : "nog niet"}</td></tr>`)}</table>`
        : html`<p class="muted">Deze maand heeft nog geen scherm van ${org.name} zich gemeld.</p>`}

      <h2>Schermen per maand</h2>
      <table class="card" style="width:100%;border-collapse:collapse"><tr style="text-align:left"><th>Maand</th><th>Schermen</th><th>Factuur</th></tr>
        ${months.map((m) => {
          const inv = invoices.find((i) => i.period.startsWith(m.key));
          return html`<tr style="border-top:1px solid #e3e8ee"><td>${m.label}</td><td>${history?.get(m.key) ?? 0}</td>
            <td>${inv ? html`<a href="/platform/facturen/${inv.id}">${inv.number}</a> ${money(inv.total_cents)} ${status(inv)}` : "–"}</td></tr>`;
        })}</table>`,
    );
  });

  app.post<{ Params: { id: string } }>("/platform/orgs/:id/facturatie", async (req, reply) => {
    if (!uuid.safeParse(req.params.id).success) return reply.code(404).send("Niet gevonden");
    const back = `/platform/orgs/${req.params.id}/facturatie`;
    const text = (max: number) => z.string().trim().max(max).default("");
    const body = z
      .object({
        price: text(20),
        fee: text(20),
        note: text(300),
        enabled: z.string().optional(),
        billing_name: text(150),
        billing_email: text(200),
        billing_address: text(300),
        billing_vat_number: text(30),
        billing_reference: text(60),
      })
      .safeParse(req.body ?? {});
    if (!body.success) return go(reply, back, "Een van de velden is te lang.");
    const b = body.data;
    const price = b.price ? parseMoney(b.price) : null;
    const fee = b.fee ? parseMoney(b.fee) : 0;
    if ((b.price && price === null) || fee === null) return go(reply, back, "Vul bedragen in als 12,50.");
    const email = b.billing_email.toLowerCase();
    if (email && !parseEmails(email).length) return go(reply, back, "Vul een geldig e-mailadres in.");
    const { rowCount } = await db.query(
      `UPDATE organizations SET price_per_screen_cents = $2, monthly_fee_cents = $3, price_note = $4, billing_enabled = $5,
              billing_name = $6, billing_email = $7, billing_address = $8, billing_vat_number = $9, billing_reference = $10 WHERE id = $1`,
      [req.params.id, price, fee, b.note, b.enabled === "1", b.billing_name, email, b.billing_address, b.billing_vat_number, b.billing_reference],
    );
    if (!rowCount) return reply.code(404).send("Niet gevonden");
    return go(reply, back, "Opgeslagen. Geldt voor facturen die je vanaf nu aanmaakt.");
  });

  // ------------------------------------------------------------ één factuur (platform)

  app.get<{ Params: { id: string } }>("/platform/facturen/:id", async (req, reply) => {
    if (!uuid.safeParse(req.params.id).success) return reply.code(404).send("Niet gevonden");
    const inv = await getInvoice(db, req.params.id);
    if (!inv) return reply.code(404).send("Niet gevonden");
    const canDelete = await deletableInvoice(db, inv);
    const a = `/platform/facturen/${inv.id}`;
    return send(
      reply,
      req,
      `Factuur ${inv.number}`,
      html`<p><a href="/platform/facturatie?maand=${inv.period.slice(0, 7)}">&larr; Facturatie ${monthLabel(inv.period)}</a>
          ${inv.org_id ? html` · <a href="/platform/orgs/${inv.org_id}/facturatie">${inv.customer.orgName}</a>` : ""}</p>
        <div class="card row"><div class="grow">${status(inv)}
            ${inv.sent_at ? html` <span class="muted">Gemaild naar ${inv.sent_to} op ${dateNl(inv.sent_at)}</span>` : ""}
            ${inv.paid_at ? html` <span class="muted">Betaald op ${dateNl(inv.paid_at)}</span>` : ""}</div>
          <a class="btn secondary" href="${a}/pdf" target="_blank">PDF</a>
          <form class="inline" method="post" action="${a}/versturen"><button class="secondary" type="submit">${inv.sent_at ? "Opnieuw mailen" : "Mailen"}</button></form>
          <form class="inline" method="post" action="${a}/betaald"><input type="hidden" name="paid" value="${inv.paid_at ? "0" : "1"}">
            <button class="${inv.paid_at ? "secondary" : ""}" type="submit">${inv.paid_at ? "Toch niet betaald" : "Markeer als betaald"}</button></form>
          ${canDelete
            ? html`<form class="inline" method="post" action="${a}/verwijderen" onsubmit="return confirm('Factuur ${inv.number} verwijderen?')"><button class="danger" type="submit">Verwijderen</button></form>`
            : ""}</div>
        ${canDelete ? html`<p class="help">Klopt er iets niet? Pas de prijs of gegevens aan, verwijder deze factuur en maak hem opnieuw aan. Dat kan zolang hij niet verstuurd is en de laatste is.</p>` : ""}
        <style>${raw(INVOICE_CSS)}</style>${invoiceFragment(inv)}`,
    );
  });

  app.get<{ Params: { id: string } }>("/platform/facturen/:id/pdf", async (req, reply) => {
    if (!uuid.safeParse(req.params.id).success) return reply.code(404).send("Niet gevonden");
    const inv = await getInvoice(db, req.params.id);
    if (!inv) return reply.code(404).send("Niet gevonden");
    return pdfReply(reply, inv, await invoicePdf(inv));
  });

  app.post<{ Params: { id: string } }>("/platform/facturen/:id/versturen", async (req, reply) => {
    if (!uuid.safeParse(req.params.id).success) return reply.code(404).send("Niet gevonden");
    const inv = await getInvoice(db, req.params.id);
    if (!inv) return reply.code(404).send("Niet gevonden");
    const back = `/platform/facturen/${inv.id}`;
    if (!(await mailConfigured(db))) return go(reply, back, "Stel eerst een mailserver in bij Platform > Instellingen.");
    try {
      const to = await sendInvoice(db, inv);
      return go(reply, back, `Factuur gemaild naar ${to}.`);
    } catch (err) {
      return go(reply, back, `Versturen mislukt: ${(err as Error).message}`);
    }
  });

  app.post<{ Params: { id: string } }>("/platform/facturen/:id/betaald", async (req, reply) => {
    if (!uuid.safeParse(req.params.id).success) return reply.code(404).send("Niet gevonden");
    const paid = (req.body as Record<string, string>)?.paid === "1";
    await db.query(`UPDATE invoices SET paid_at = ${paid ? "now()" : "NULL"} WHERE id = $1`, [req.params.id]);
    return go(reply, `/platform/facturen/${req.params.id}`, paid ? "Gemarkeerd als betaald." : "Staat weer open.");
  });

  app.post<{ Params: { id: string } }>("/platform/facturen/:id/verwijderen", async (req, reply) => {
    if (!uuid.safeParse(req.params.id).success) return reply.code(404).send("Niet gevonden");
    const inv = await getInvoice(db, req.params.id);
    if (!inv) return reply.code(404).send("Niet gevonden");
    if (!(await deletableInvoice(db, inv))) return go(reply, `/platform/facturen/${inv.id}`, "Alleen de laatste factuur die nog niet verstuurd is, kan weg.");
    await db.query("DELETE FROM invoices WHERE id = $1", [inv.id]);
    return go(reply, `/platform/facturatie?maand=${inv.period.slice(0, 7)}`, `Factuur ${inv.number} verwijderd.`);
  });

  // ------------------------------------------------------------ eigen facturen (beheerder organisatie)

  app.get("/facturen", async (req, reply) => {
    const { rows } = await db.query<Invoice>(`SELECT ${INVOICE_COLUMNS} FROM invoices WHERE org_id = $1 ORDER BY year DESC, seq DESC`, [req.user!.orgId]);
    return send(
      reply,
      req,
      "Facturen",
      html`<p><a href="/account">&larr; Account</a></p><h1>Facturen</h1>
      ${rows.length
        ? html`<table class="card" style="width:100%;border-collapse:collapse">
            <tr style="text-align:left"><th>Nummer</th><th>Periode</th><th>Datum</th><th>Totaal</th><th></th><th></th></tr>
            ${rows.map(
              (i) => html`<tr style="border-top:1px solid #e3e8ee"><td><a href="/facturen/${i.id}">${i.number}</a></td><td>${monthLabel(i.period)}</td>
                <td>${dateNl(i.issued_on)}</td><td>${money(i.total_cents)}</td><td>${i.paid_at ? html`<span class="badge ok">betaald</span>` : html`<span class="badge">open</span>`}</td>
                <td><a href="/facturen/${i.id}/pdf" target="_blank">PDF</a></td></tr>`,
            )}</table>`
        : html`<p class="muted">Er zijn nog geen facturen voor ${req.user!.orgName}.</p>`}`,
    );
  });

  app.get<{ Params: { id: string } }>("/facturen/:id", async (req, reply) => {
    if (!uuid.safeParse(req.params.id).success) return reply.code(404).send("Niet gevonden");
    const inv = await getInvoice(db, req.params.id, req.user!.orgId);
    if (!inv) return reply.code(404).send("Niet gevonden");
    return send(
      reply,
      req,
      `Factuur ${inv.number}`,
      html`<p class="row"><a href="/facturen">&larr; Facturen</a><span class="grow"></span><a class="btn secondary" href="/facturen/${inv.id}/pdf" target="_blank">PDF downloaden</a></p>
        <style>${raw(INVOICE_CSS)}</style>${invoiceFragment(inv)}`,
    );
  });

  app.get<{ Params: { id: string } }>("/facturen/:id/pdf", async (req, reply) => {
    if (!uuid.safeParse(req.params.id).success) return reply.code(404).send("Niet gevonden");
    const inv = await getInvoice(db, req.params.id, req.user!.orgId);
    if (!inv) return reply.code(404).send("Niet gevonden");
    return pdfReply(reply, inv, await invoicePdf(inv));
  });
}
