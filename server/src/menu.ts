/**
 * Menukaart: één prijslijst per organisatie (categorieën met producten en prijzen) die alle
 * menudia's gebruiken. Wijzigt er iets, dan zet requeueMenuSlides de menudia's van die
 * organisatie in de rij; de worker maakt alleen een nieuwe clip als de dia er echt anders uitziet.
 */
import type { Db } from "./db.js";
import type { MenuData } from "./templates.js";

/** Sjabloon-id van de menudia. */
export const MENU_TEMPLATE = "menu";

/** Hoogstens zoveel prijzen per product (bijvoorbeeld klein, middel, groot). */
export const MAX_PRICES = 3;

/**
 * Leest één prijs: "4,50", "4.50", "€ 4,50", "4" of "4,5". Geeft centen, of null als het geen
 * prijs is.
 */
export function parsePrice(raw: string): number | null {
  const s = raw.replace(/€|eur(o)?/gi, "").replace(/\s+/g, "").replace(/,-$/, "");
  const m = /^(\d{1,5})(?:[.,](\d{1,2}))?$/.exec(s);
  if (!m) return null;
  return Number(m[1]) * 100 + (m[2] ? Number(m[2].padEnd(2, "0")) : 0);
}

/**
 * Leest de prijzen van een product: één prijs, of meerdere gescheiden door "/" of "|"
 * ("3,50 / 5,00"). Leeg = geen prijs. Geeft null als er iets niet te lezen is.
 */
export function parsePrices(raw: string): number[] | null {
  const parts = raw.split(/[/|;]/).map((p) => p.trim()).filter(Boolean);
  if (parts.length > MAX_PRICES) return null;
  const out: number[] = [];
  for (const p of parts) {
    const c = parsePrice(p);
    if (c === null) return null;
    out.push(c);
  }
  return out;
}

/** "4,50", of met euroteken "€ 4,50". */
export function formatPrice(cents: number, euro = true): string {
  const s = `${Math.floor(cents / 100)},${String(cents % 100).padStart(2, "0")}`;
  return euro ? `€ ${s}` : s;
}

/** Prijzen zoals in het invulveld: "3,50 / 5,00". */
export const pricesText = (prices: number[]) => prices.map((p) => formatPrice(p, false)).join(" / ");

/** Koppen boven de prijzen, uit "Klein / Groot". */
export function parseLabels(raw: string): string[] {
  return raw.split(/[/|;]/).map((p) => p.trim().slice(0, 20)).filter(Boolean).slice(0, MAX_PRICES);
}

/** Categorieën van de organisatie (voor de keuze in een menudia). */
export async function menuCategories(db: Db, orgId: string): Promise<Array<{ id: string; name: string; items: number }>> {
  const { rows } = await db.query(
    `SELECT c.id, c.name, count(i.id)::int AS items FROM menu_categories c LEFT JOIN menu_items i ON i.category_id = c.id AND NOT i.hidden
      WHERE c.org_id = $1 GROUP BY c.id ORDER BY c.position, c.created_at`,
    [orgId],
  );
  return rows;
}

/**
 * De prijslijst voor een menudia. `only` is de keuze in de dia: komma-gescheiden id's van
 * categorieën. Leeg, of geen enkele bekende (bijvoorbeeld na importeren in een andere
 * organisatie) = alle categorieën.
 */
export async function loadMenu(db: Db, orgId: string, only?: string): Promise<MenuData> {
  const { rows: cats } = await db.query(
    "SELECT id, name, note, price_labels FROM menu_categories WHERE org_id = $1 ORDER BY position, created_at",
    [orgId],
  );
  const wanted = new Set((only ?? "").split(",").map((s) => s.trim()).filter(Boolean));
  const picked = cats.filter((c) => wanted.has(c.id));
  const list = picked.length ? picked : cats;
  const { rows: items } = await db.query(
    `SELECT category_id, name, description, prices, badge, sold_out FROM menu_items
      WHERE org_id = $1 AND NOT hidden AND category_id = ANY($2::uuid[]) ORDER BY position, updated_at`,
    [orgId, list.map((c) => c.id)],
  );
  return {
    categories: list.map((c) => ({
      name: c.name,
      note: c.note,
      priceLabels: c.price_labels,
      items: items
        .filter((i) => i.category_id === c.id)
        .map((i) => ({ name: i.name, description: i.description, prices: i.prices, badge: i.badge, soldOut: i.sold_out })),
    })),
  };
}

/** Zet de menudia's van een organisatie in de rij om opnieuw te maken (na een wijziging in de menukaart). */
export async function requeueMenuSlides(db: Db, orgId: string): Promise<void> {
  await db.query("UPDATE slides SET render_status = 'pending', updated_at = now() WHERE org_id = $1 AND template = $2", [orgId, MENU_TEMPLATE]);
}

/** Heeft de organisatie een menukaart (of een menudia)? Dan staat Menukaart in het menu bovenin. */
export async function hasMenu(db: Db, orgId: string): Promise<boolean> {
  const { rows } = await db.query(
    `SELECT EXISTS (SELECT 1 FROM menu_categories WHERE org_id = $1) OR EXISTS (SELECT 1 FROM slides WHERE org_id = $1 AND template = $2) AS yes`,
    [orgId, MENU_TEMPLATE],
  );
  return rows[0].yes;
}
