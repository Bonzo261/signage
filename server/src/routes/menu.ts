import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Db } from "../db.js";
import { MAX_PRICES, parseLabels, parsePrices, pricesText, requeueMenuSlides } from "../menu.js";
import { html, raw } from "../views.js";
import { go, send, uuid } from "./common.js";

/** Voorbeeld om mee te beginnen: een cafetaria. Prijzen in centen. */
const SAMPLE: Array<{ name: string; note?: string; labels?: string[]; items: Array<[string, string, number[], string?]> }> = [
  {
    name: "Friet",
    labels: ["Klein", "Groot"],
    items: [
      ["Friet", "", [275, 375]],
      ["Friet speciaal", "Mayonaise, curry en uitjes", [375, 475]],
      ["Friet oorlog", "Mayonaise, satésaus en uitjes", [425, 525]],
    ],
  },
  {
    name: "Snacks",
    items: [
      ["Frikandel", "", [250]],
      ["Kroket", "", [275]],
      ["Kaassoufflé", "", [275], "Vega"],
      ["Bamischijf", "", [300]],
      ["Kipnuggets (6 stuks)", "", [450]],
    ],
  },
  {
    name: "Broodjes",
    note: "Ook als menu met friet en drinken: + € 4,00",
    items: [
      ["Broodje shoarma", "Met knoflooksaus en sla", [750]],
      ["Broodje kipsaté", "Met satésaus en atjar", [725], "Nieuw"],
      ["Broodje falafel", "Met hummus en tahinisaus", [695], "Vega"],
    ],
  },
  {
    name: "Dranken",
    items: [
      ["Frisdrank (blikje)", "", [225]],
      ["Koffie of thee", "", [250]],
      ["Verse jus d'orange", "", [395]],
    ],
  },
];

/**
 * Menukaart: categorieën met producten en prijzen, één lijst per organisatie die alle
 * menudia's gebruiken. Beheerders en redacteuren kunnen hem aanpassen (ook een prijs of
 * "uitverkocht"), want dat gebeurt in de zaak vaak meerdere keren per dag.
 */
export async function menuRoutes(app: FastifyInstance, { db }: { db: Db }) {
  async function loadCategory(req: FastifyRequest, id: string) {
    if (!uuid.safeParse(id).success) return null;
    const { rows } = await db.query("SELECT * FROM menu_categories WHERE id = $1 AND org_id = $2", [id, req.user!.orgId]);
    return rows[0] ?? null;
  }

  app.get("/menu", async (req, reply) => {
    const orgId = req.user!.orgId;
    const { rows: cats } = await db.query("SELECT * FROM menu_categories WHERE org_id = $1 ORDER BY position, created_at", [orgId]);
    const { rows: items } = await db.query("SELECT * FROM menu_items WHERE org_id = $1 ORDER BY position, updated_at", [orgId]);
    const { rows: slides } = await db.query(
      `SELECT s.id, s.label, p.name AS presentation FROM slides s JOIN presentations p ON p.id = s.presentation_id
        WHERE s.org_id = $1 AND s.template = 'menu' ORDER BY p.name, s.position`,
      [orgId],
    );
    const soldOut = items.filter((i) => i.sold_out && !i.hidden).length;
    const field = (name: string, value: string, label: string, opts: { placeholder?: string; cls?: string; required?: boolean; max?: number } = {}) =>
      html`<input type="text" name="${name}" value="${value}" aria-label="${label}" maxlength="${opts.max ?? 120}" ${opts.placeholder ? html`placeholder="${opts.placeholder}"` : ""} ${opts.cls ? html`class="${opts.cls}"` : ""} ${opts.required ? raw("required") : ""}>`;

    const category = (c: Record<string, any>, ci: number) => {
      const own = items.filter((i) => i.category_id === c.id);
      const priceHint = c.price_labels.length ? c.price_labels.join(" / ") : "4,50";
      return html`<form class="card menu-cat" method="post" action="/menu/categories/${c.id}" id="cat-${c.id}">
        <button class="sr" type="submit" name="do" value="save" tabindex="-1">Opslaan</button>
        <div class="row cat-head">
          <div class="grow"><label>Categorie</label>${field("name", c.name, "Naam van de categorie", { required: true, cls: "cat-name" })}</div>
          <div class="grow"><label>Koppen boven de prijzen</label>${field("price_labels", c.price_labels.join(" / "), "Koppen boven de prijzen", { placeholder: "Bijvoorbeeld Klein / Groot" })}</div>
          <div class="grow"><label>Regel onder de naam</label>${field("note", c.note, "Regel onder de naam", { placeholder: "Optioneel", max: 200 })}</div>
          <div class="acts"><button class="secondary" type="submit" name="do" value="cat-up" aria-label="Categorie omhoog" ${ci === 0 ? raw("disabled") : ""}>↑</button><button class="secondary" type="submit" name="do" value="cat-down" aria-label="Categorie omlaag" ${ci === cats.length - 1 ? raw("disabled") : ""}>↓</button></div>
        </div>
        <div class="mi mi-head"><span>Product</span><span>Omschrijving</span><span>Label</span><span>Prijs</span><span></span></div>
        ${own.map(
          (it, i) => html`<div class="mi ${it.sold_out ? "soldout" : ""} ${it.hidden ? "hidden-item" : ""}">
            ${field(`name_${it.id}`, it.name, "Product")}
            ${field(`desc_${it.id}`, it.description, "Omschrijving", { max: 200 })}
            ${field(`badge_${it.id}`, it.badge, "Label", { placeholder: "Bijv. Vega", max: 20 })}
            ${field(`price_${it.id}`, pricesText(it.prices), "Prijs", { placeholder: priceHint, max: 40 })}
            <div class="acts">
              <button type="submit" name="do" value="soldout:${it.id}" class="${it.sold_out ? "" : "secondary"}" title="${it.sold_out ? "Weer leverbaar maken" : "Op uitverkocht zetten"}">${it.sold_out ? "Uitverkocht" : "Leverbaar"}</button>
              <button class="secondary" type="submit" name="do" value="hide:${it.id}" title="${it.hidden ? "Weer op de schermen tonen" : "Niet op de schermen tonen, maar wel bewaren"}">${it.hidden ? "Verborgen" : "Zichtbaar"}</button>
              <button class="secondary" type="submit" name="do" value="up:${it.id}" aria-label="Omhoog" ${i === 0 ? raw("disabled") : ""}>↑</button>
              <button class="secondary" type="submit" name="do" value="down:${it.id}" aria-label="Omlaag" ${i === own.length - 1 ? raw("disabled") : ""}>↓</button>
              <button class="danger" type="submit" name="do" value="delete:${it.id}" aria-label="Verwijderen" onclick="return confirm('${it.name.replace(/['"\\<>&]/g, "")} verwijderen?')">✕</button>
            </div></div>`,
        )}
        <div class="mi mi-new">
          ${field("new_name", "", "Nieuw product", { placeholder: "Nieuw product" })}
          ${field("new_desc", "", "Omschrijving van het nieuwe product", { placeholder: "Omschrijving (optioneel)", max: 200 })}
          ${field("new_badge", "", "Label van het nieuwe product", { placeholder: "Label", max: 20 })}
          ${field("new_price", "", "Prijs van het nieuwe product", { placeholder: priceHint, max: 40 })}
          <div class="acts"><button class="secondary" type="submit" name="do" value="add">Toevoegen</button></div>
        </div>
        <div class="row" style="margin-top:12px"><button type="submit" name="do" value="save">Opslaan</button><span class="grow"></span>
          <button class="danger" type="submit" name="do" value="cat-delete" onclick="return confirm('Categorie ${c.name.replace(/['"\\<>&]/g, "")} met al zijn producten verwijderen?')">Categorie verwijderen</button></div>
      </form>`;
    };

    return send(
      reply,
      req,
      "Menukaart",
      html`<h1>Menukaart</h1>
      <p class="muted">Eén prijslijst voor al je schermen. Wat je hier wijzigt, staat binnen een minuut op elke menudia.
        Op een scherm zet je de menukaart met een dia van de soort <strong>Menukaart</strong> bij <a href="/presentations">Presentaties</a>.
        Meer prijzen per product (klein en groot) scheid je met een schuine streep: <code>3,50 / 5,00</code>.</p>
      ${slides.length
        ? html`<p class="muted">Menudia's: ${slides.map((s, i) => html`${i ? " · " : ""}<a href="/slides/${s.id}">${s.label}</a> (${s.presentation})`)}</p>`
        : cats.length
          ? html`<p class="flash">Er staat nog geen menudia op een scherm. Voeg bij een presentatie een dia van de soort Menukaart toe.</p>`
          : ""}
      ${soldOut
        ? html`<form class="card row" method="post" action="/menu/restock"><div class="grow"><strong>${soldOut} ${soldOut === 1 ? "product staat" : "producten staan"} op uitverkocht.</strong>
            <div class="muted">Bijvoorbeeld aan het begin van de dag alles weer leverbaar maken.</div></div><button class="secondary" type="submit">Alles weer leverbaar</button></form>`
        : ""}
      ${cats.map(category)}
      ${cats.length
        ? ""
        : html`<div class="card"><p>De menukaart is nog leeg. Voeg hieronder een eerste categorie toe, bijvoorbeeld Broodjes, of begin met een voorbeeld en pas dat aan.</p>
            <form method="post" action="/menu/sample"><button class="secondary" type="submit">Begin met een voorbeeld (cafetaria)</button></form></div>`}
      <h2>Categorie toevoegen</h2>
      <form class="card row" method="post" action="/menu/categories">
        <div class="grow"><label for="nc">Naam</label><input id="nc" type="text" name="name" required maxlength="120" placeholder="Bijvoorbeeld Broodjes"></div>
        <div class="grow"><label for="nl">Koppen boven de prijzen (optioneel)</label><input id="nl" type="text" name="price_labels" maxlength="120" placeholder="Bijvoorbeeld Klein / Groot"></div>
        <div style="align-self:flex-end"><button type="submit">Toevoegen</button></div>
      </form>`,
    );
  });

  app.post("/menu/categories", async (req, reply) => {
    const body = z.object({ name: z.string().trim().min(1).max(120), price_labels: z.string().max(120).default("") }).safeParse(req.body);
    if (!body.success) return go(reply, "/menu", "Geef de categorie een naam.");
    const orgId = req.user!.orgId;
    const { rows } = await db.query(
      `INSERT INTO menu_categories (org_id, name, price_labels, position)
       VALUES ($1, $2, $3, (SELECT coalesce(max(position) + 1, 0) FROM menu_categories WHERE org_id = $1)) RETURNING id`,
      [orgId, body.data.name, parseLabels(body.data.price_labels)],
    );
    await requeueMenuSlides(db, orgId);
    return go(reply, `/menu#cat-${rows[0].id}`, `Categorie ${body.data.name} toegevoegd. Voeg er producten aan toe.`);
  });

  app.post("/menu/sample", async (req, reply) => {
    const orgId = req.user!.orgId;
    const existing = await db.query("SELECT 1 FROM menu_categories WHERE org_id = $1 LIMIT 1", [orgId]);
    if (existing.rowCount) return go(reply, "/menu", "De menukaart is niet leeg; het voorbeeld is niet toegevoegd.");
    for (const [ci, c] of SAMPLE.entries()) {
      const { rows } = await db.query("INSERT INTO menu_categories (org_id, name, note, price_labels, position) VALUES ($1, $2, $3, $4, $5) RETURNING id", [
        orgId,
        c.name,
        c.note ?? "",
        c.labels ?? [],
        ci,
      ]);
      for (const [ii, [name, desc, prices, badge]] of c.items.entries()) {
        await db.query("INSERT INTO menu_items (org_id, category_id, name, description, prices, badge, position) VALUES ($1, $2, $3, $4, $5, $6, $7)", [
          orgId,
          rows[0].id,
          name,
          desc,
          prices,
          badge ?? "",
          ii,
        ]);
      }
    }
    await requeueMenuSlides(db, orgId);
    return go(reply, "/menu", "Voorbeeld geladen. Pas de producten en prijzen aan naar je eigen zaak.");
  });

  app.post("/menu/restock", async (req, reply) => {
    const orgId = req.user!.orgId;
    await db.query("UPDATE menu_items SET sold_out = false, updated_at = now() WHERE org_id = $1 AND sold_out", [orgId]);
    await requeueMenuSlides(db, orgId);
    return go(reply, "/menu", "Alles is weer leverbaar.");
  });

  /**
   * Eén formulier per categorie: opslaan bewaart alle velden, en de knoppen per product
   * (uitverkocht, verbergen, verplaatsen, verwijderen) bewaren eerst ook wat je net hebt getypt.
   */
  app.post<{ Params: { id: string } }>("/menu/categories/:id", async (req, reply) => {
    const cat = await loadCategory(req, req.params.id);
    if (!cat) return reply.code(404).send("Niet gevonden");
    const orgId = req.user!.orgId;
    const form = (req.body ?? {}) as Record<string, string>;
    const text = (k: string, max: number) => String(form[k] ?? "").trim().slice(0, max);
    const problems: string[] = [];
    let msg = "Opgeslagen. De menudia's worden bijgewerkt.";

    const [action, target] = String(form.do ?? "save").split(":") as [string, string | undefined];
    if (action === "cat-delete") {
      await db.query("DELETE FROM menu_categories WHERE id = $1", [cat.id]);
      await requeueMenuSlides(db, orgId);
      return go(reply, "/menu", `Categorie ${cat.name} verwijderd.`);
    }

    // Categorie zelf.
    await db.query("UPDATE menu_categories SET name = $2, note = $3, price_labels = $4 WHERE id = $1", [
      cat.id,
      text("name", 120) || cat.name,
      text("note", 200),
      parseLabels(String(form.price_labels ?? "")),
    ]);

    // Bestaande producten.
    const { rows: items } = await db.query("SELECT * FROM menu_items WHERE category_id = $1 ORDER BY position, updated_at", [cat.id]);
    for (const it of items) {
      if (form[`name_${it.id}`] === undefined) continue;
      const prices = parsePrices(String(form[`price_${it.id}`] ?? ""));
      if (!prices) problems.push(`de prijs van ${it.name}`);
      await db.query("UPDATE menu_items SET name = $2, description = $3, badge = $4, prices = $5, updated_at = now() WHERE id = $1", [
        it.id,
        text(`name_${it.id}`, 120) || it.name,
        text(`desc_${it.id}`, 200),
        text(`badge_${it.id}`, 20),
        prices ?? it.prices,
      ]);
    }

    // Nieuw product.
    const newName = text("new_name", 120);
    if (newName) {
      const prices = parsePrices(String(form.new_price ?? ""));
      if (!prices) problems.push(`de prijs van ${newName}`);
      await db.query(
        `INSERT INTO menu_items (org_id, category_id, name, description, badge, prices, position)
         VALUES ($1, $2, $3, $4, $5, $6, (SELECT coalesce(max(position) + 1, 0) FROM menu_items WHERE category_id = $2))`,
        [orgId, cat.id, newName, text("new_desc", 200), text("new_badge", 20), prices ?? []],
      );
      msg = `${newName} toegevoegd.`;
    } else if (action === "add") {
      problems.push("de naam van het nieuwe product (leeg)");
    }

    const item = target && uuid.safeParse(target).success ? items.find((i) => i.id === target) : undefined;
    if (action === "soldout" && item) {
      await db.query("UPDATE menu_items SET sold_out = NOT sold_out, updated_at = now() WHERE id = $1", [item.id]);
      msg = item.sold_out ? `${item.name} is weer leverbaar.` : `${item.name} staat op uitverkocht.`;
    } else if (action === "hide" && item) {
      await db.query("UPDATE menu_items SET hidden = NOT hidden, updated_at = now() WHERE id = $1", [item.id]);
      msg = item.hidden ? `${item.name} staat weer op de schermen.` : `${item.name} staat niet meer op de schermen, maar is bewaard.`;
    } else if (action === "delete" && item) {
      await db.query("DELETE FROM menu_items WHERE id = $1", [item.id]);
      msg = `${item.name} verwijderd.`;
    } else if ((action === "up" || action === "down") && item) {
      const i = items.indexOf(item);
      const other = items[action === "up" ? i - 1 : i + 1];
      if (other) {
        // Posities opnieuw nummeren met de twee omgewisseld, zodat gelijke posities geen probleem zijn.
        const order = [...items];
        order[i] = other;
        order[items.indexOf(other)] = item;
        for (const [pos, x] of order.entries()) await db.query("UPDATE menu_items SET position = $2 WHERE id = $1", [x.id, pos]);
      }
    } else if (action === "cat-up" || action === "cat-down") {
      const { rows: cats } = await db.query("SELECT id FROM menu_categories WHERE org_id = $1 ORDER BY position, created_at", [orgId]);
      const i = cats.findIndex((c) => c.id === cat.id);
      const j = action === "cat-up" ? i - 1 : i + 1;
      if (cats[j]) {
        [cats[i], cats[j]] = [cats[j], cats[i]];
        for (const [pos, c] of cats.entries()) await db.query("UPDATE menu_categories SET position = $2 WHERE id = $1", [c.id, pos]);
      }
    }

    await requeueMenuSlides(db, orgId);
    if (problems.length) msg = `Opgeslagen, behalve ${problems.join(" en ")}: schrijf een prijs als 4,50, of meerdere als 3,50 / 5,00 (hoogstens ${MAX_PRICES}).`;
    return go(reply, `/menu#cat-${cat.id}`, msg);
  });
}
