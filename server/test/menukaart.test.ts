import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "../src/db.js";
import { formatPrice, loadMenu, parsePrice, parsePrices } from "../src/menu.js";
import { layoutMenu, type MenuData } from "../src/templates.js";
import { queueFeedRefresh, renderNext } from "../src/worker.js";
import { post, setupTestApp, signup } from "./helpers.js";

let db: Db;
let app: FastifyInstance;

beforeAll(async () => {
  ({ db, app } = await setupTestApp());
});
afterAll(async () => {
  await app.close();
  await db.end();
});

async function orgOf(name: string) {
  const { rows } = await db.query("SELECT o.id AS org_id, p.id AS pres_id FROM organizations o JOIN presentations p ON p.org_id = o.id WHERE o.name = $1", [name]);
  return rows[0] as { org_id: string; pres_id: string };
}

const flash = (res: { headers: Record<string, unknown> }) => decodeURIComponent(String(res.headers.location));

describe("prijzen lezen en schrijven", () => {
  it("leest gangbare schrijfwijzen en weigert onzin", () => {
    expect(parsePrice("4,50")).toBe(450);
    expect(parsePrice("4.5")).toBe(450);
    expect(parsePrice("€ 12,-")).toBe(1200);
    expect(parsePrice("3")).toBe(300);
    expect(parsePrice("vier")).toBeNull();
    expect(parsePrices("3,50 / 5,00")).toEqual([350, 500]);
    expect(parsePrices("")).toEqual([]);
    expect(parsePrices("1/2/3/4")).toBeNull();
    expect(formatPrice(450)).toBe("€ 4,50");
    expect(formatPrice(1205, false)).toBe("12,05");
  });

  it("maakt de letters kleiner of de kolommen meer naarmate de kaart voller is", () => {
    const cat = (n: number): MenuData["categories"][number] => ({
      name: "Snacks",
      note: "",
      priceLabels: [],
      items: Array.from({ length: n }, (_, i) => ({ name: `Product ${i}`, description: "", prices: [250], badge: "", soldOut: false })),
    });
    const area = { w: 1720, h: 800, gapX: 70 };
    const opts = { columns: "auto", maxCols: 3, euro: true, desc: true };
    const small = layoutMenu([cat(4)], area, opts);
    const big = layoutMenu([cat(12), cat(12), cat(12)], area, opts);
    expect(small.m.s).toBeGreaterThan(big.m.s);
    expect(big.n).toBe(3);
    expect(big.overflow).toBe(false);
    // Alles staat er precies één keer in.
    expect(big.cols.flat().filter((u) => !u.head)).toHaveLength(36);
  });
});

describe("menukaart", () => {
  it("één prijslijst voor alle menudia's: prijs en uitverkocht wijzigen maakt de dia opnieuw", async () => {
    const cookie = await signup(app, "Cafetaria De Hoek", "hoek@test.nl");
    const { org_id, pres_id } = await orgOf("Cafetaria De Hoek");

    // Zonder menukaart staat Menukaart niet in het menu bovenin.
    expect((await app.inject({ method: "GET", url: "/presentations", headers: { cookie } })).body).not.toContain('href="/menu"');

    // Beginnen met het voorbeeld.
    await post(app, cookie, "/menu/sample", {});
    const page = await app.inject({ method: "GET", url: "/menu", headers: { cookie } });
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain("Broodje shoarma");
    expect(page.body).toContain('href="/menu"');
    const cats = (await db.query("SELECT id, name FROM menu_categories WHERE org_id = $1 ORDER BY position", [org_id])).rows;
    expect(cats.map((c) => c.name)).toEqual(["Friet", "Snacks", "Broodjes", "Dranken"]);
    const snacks = cats[1]!.id;

    // Menudia met alleen Friet en Snacks.
    const add = await post(app, cookie, `/presentations/${pres_id}/slides`, { template: "menu", label: "Menubord" });
    const slideId = flash(add).split("/slides/")[1]!.split("?")[0]!;
    const editor = await app.inject({ method: "GET", url: `/slides/${slideId}`, headers: { cookie } });
    expect(editor.body).toContain("Categorieën op deze dia");
    expect(editor.body).toContain("Broodjes");
    await post(app, cookie, `/slides/${slideId}`, { label: "Menubord", enabled: "1", f_categories: [cats[0]!.id, snacks, "niet-een-id"], f_title: "Snacks & friet" });
    const saved = (await db.query("SELECT fields FROM slides WHERE id = $1", [slideId])).rows[0].fields;
    expect(saved.categories).toBe(`${cats[0]!.id},${snacks}`);
    expect((await loadMenu(db, org_id, saved.categories)).categories.map((c) => c.name)).toEqual(["Friet", "Snacks"]);

    // Voorbeeld in de editor met de echte menukaart.
    const live = await post(app, cookie, `/slides/${slideId}/live-preview.png`, { f_categories: snacks });
    expect(live.headers["content-type"]).toBe("image/png");

    while (await renderNext(db, org_id));
    const first = (await db.query("SELECT render_status, render_hash, clip_sha FROM slides WHERE id = $1", [slideId])).rows[0];
    expect(first.render_status).toBe("done");

    // De menudia ververst niet op tijd, alleen bij een wijziging.
    await db.query("UPDATE slides SET data_refreshed_at = now() - interval '1 day' WHERE id = $1", [slideId]);
    await queueFeedRefresh(db, org_id);
    expect((await db.query("SELECT render_status FROM slides WHERE id = $1", [slideId])).rows[0].render_status).toBe("done");

    // Prijs van de frikandel aanpassen en de kroket op uitverkocht zetten (in één keer, met de knop).
    const items = (await db.query("SELECT id, name, prices FROM menu_items WHERE category_id = $1 ORDER BY position", [snacks])).rows;
    const frikandel = items.find((i) => i.name === "Frikandel")!;
    const kroket = items.find((i) => i.name === "Kroket")!;
    const form: Record<string, string> = { name: "Snacks", price_labels: "", note: "", do: `soldout:${kroket.id}` };
    for (const it of items) Object.assign(form, { [`name_${it.id}`]: it.name, [`desc_${it.id}`]: "", [`badge_${it.id}`]: "", [`price_${it.id}`]: it.id === frikandel.id ? "2,75" : formatPrice(it.prices[0], false) });
    const res = await post(app, cookie, `/menu/categories/${snacks}`, form);
    expect(flash(res)).toContain("Kroket staat op uitverkocht");
    const after = (await db.query("SELECT name, prices, sold_out FROM menu_items WHERE id = ANY($1::uuid[]) ORDER BY name", [[frikandel.id, kroket.id]])).rows;
    expect(after).toEqual([
      { name: "Frikandel", prices: [275], sold_out: false },
      { name: "Kroket", prices: [275], sold_out: true },
    ]);
    expect((await db.query("SELECT render_status FROM slides WHERE id = $1", [slideId])).rows[0].render_status).toBe("pending");
    while (await renderNext(db, org_id));
    const second = (await db.query("SELECT render_status, render_hash FROM slides WHERE id = $1", [slideId])).rows[0];
    expect(second.render_status).toBe("done");
    expect(second.render_hash).not.toBe(first.render_hash);

    // Een ongeldige prijs wordt niet bewaard, de rest wel.
    form.do = "save";
    form[`price_${frikandel.id}`] = "duur";
    form[`name_${frikandel.id}`] = "Frikandel speciaal";
    const bad = await post(app, cookie, `/menu/categories/${snacks}`, form);
    expect(flash(bad)).toContain("behalve de prijs van Frikandel");
    expect((await db.query("SELECT name, prices FROM menu_items WHERE id = $1", [frikandel.id])).rows[0]).toEqual({ name: "Frikandel speciaal", prices: [275] });

    // Alles weer leverbaar.
    await post(app, cookie, "/menu/restock", {});
    expect((await db.query("SELECT count(*)::int AS n FROM menu_items WHERE org_id = $1 AND sold_out", [org_id])).rows[0].n).toBe(0);

    // Een andere organisatie ziet en wijzigt deze menukaart niet.
    const other = await signup(app, "Zwembad", "zwembad@test.nl");
    expect((await app.inject({ method: "GET", url: "/menu", headers: { cookie: other } })).body).not.toContain("Frikandel");
    expect((await post(app, other, `/menu/categories/${snacks}`, { name: "Gekaapt", do: "cat-delete" })).statusCode).toBe(404);
  });

  it("de API zet een product op uitverkocht en past de prijs aan", async () => {
    const cookie = await signup(app, "Broodjeszaak", "broodje@test.nl");
    const { org_id } = await orgOf("Broodjeszaak");
    await post(app, cookie, "/menu/categories", { name: "Broodjes", price_labels: "Half / Heel" });
    const cat = (await db.query("SELECT id, price_labels FROM menu_categories WHERE org_id = $1", [org_id])).rows[0];
    expect(cat.price_labels).toEqual(["Half", "Heel"]);
    await post(app, cookie, `/menu/categories/${cat.id}`, { name: "Broodjes", price_labels: "Half / Heel", new_name: "Gezond", new_price: "3,25 / 5,50", do: "add" });

    const created = await post(app, cookie, "/integrations", { name: "Kassa" });
    const key = /dlp_[A-Za-z0-9_-]+/.exec(created.body)![0];
    const auth = { authorization: `Bearer ${key}` };
    const menu = (await app.inject({ method: "GET", url: "/api/v1/menu", headers: auth })).json();
    const item = menu.categories[0].items[0];
    expect(item).toMatchObject({ name: "Gezond", prices: ["3,25", "5,50"], soldOut: false });

    const upd = await app.inject({ method: "POST", url: `/api/v1/menu/items/${item.id}`, headers: auth, payload: { soldOut: true, price: "3,50 / 5,75" } });
    expect(upd.json()).toMatchObject({ ok: true, item: { soldOut: true, prices: ["3,50", "5,75"] } });
    expect((await app.inject({ method: "POST", url: `/api/v1/menu/items/${item.id}`, headers: auth, payload: { price: "gratis" } })).statusCode).toBe(400);
    expect((await app.inject({ method: "POST", url: `/api/v1/menu/items/${item.id}`, payload: { soldOut: false } })).statusCode).toBe(401);
  });
});
