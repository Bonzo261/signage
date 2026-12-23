import { execFile } from "node:child_process";
import { promisify } from "node:util";

/** Pdf-bestanden lezen met poppler (pdfinfo en pdftoppm). */

const run = promisify(execFile);
const TIMEOUT = 60_000;

/** Hoogstens zoveel pagina's in één dia. */
export const MAX_PDF_PAGES = 30;

/** Aantal pagina's. Gooit een fout in gewone taal als het bestand niet te openen is. */
export async function pdfPageCount(file: string): Promise<number> {
  let out: string;
  try {
    out = (await run("pdfinfo", [file], { timeout: TIMEOUT })).stdout;
  } catch (err) {
    const e = err as { code?: string; stderr?: string };
    if (e.code === "ENOENT") throw new Error("De server kan geen pdf's lezen: poppler-utils is niet geïnstalleerd.");
    if (/password/i.test(e.stderr ?? "")) throw new Error("De pdf is beveiligd met een wachtwoord. Sla hem op zonder wachtwoord en upload hem opnieuw.");
    throw new Error("De pdf kan niet worden gelezen.");
  }
  const n = Number(/^Pages:\s+(\d+)/m.exec(out)?.[1] ?? 0);
  if (!n) throw new Error("De pdf heeft geen pagina's.");
  return n;
}

/**
 * De gekozen pagina's uit "1-3, 5", in die volgorde. Leeg = alle pagina's. Pagina's die niet
 * bestaan, vallen weg; een onleesbare keuze of een keuze zonder bestaande pagina geeft een fout.
 */
export function parsePages(raw: string | undefined, count: number): number[] {
  const text = (raw ?? "").trim();
  if (!text) return Array.from({ length: count }, (_, i) => i + 1);
  const out: number[] = [];
  for (const part of text.split(/[,;]/).map((p) => p.trim()).filter(Boolean)) {
    const m = /^(\d{1,5})(?:\s*(?:-|–|t\/m)\s*(\d{1,5}))?$/.exec(part);
    if (!m) throw new Error(`"${part}" is geen pagina. Schrijf het als 1-3, 5.`);
    const to = Math.min(Number(m[2] ?? m[1]), count);
    for (let p = Math.max(1, Number(m[1])); p <= to; p++) out.push(p);
  }
  if (!out.length) throw new Error(count === 1 ? "Deze pagina bestaat niet: de pdf heeft 1 pagina." : `Deze pagina's bestaan niet: de pdf heeft ${count} pagina's.`);
  return out;
}

/** Hoeveel pagina's van `pageS` seconden er in één dia van hoogstens `maxS` seconden passen (minstens één). */
export function pagesThatFit(pageS: number, maxS: number): number {
  return Math.min(MAX_PDF_PAGES, Math.max(1, Math.floor(maxS / pageS)));
}

/** Eén pagina als PNG, met de lange kant op 1920 pixels. */
export async function pdfPagePng(file: string, page: number): Promise<Buffer> {
  try {
    const { stdout } = await run("pdftoppm", ["-png", "-f", String(page), "-l", String(page), "-singlefile", "-scale-to", "1920", file], {
      encoding: "buffer",
      maxBuffer: 50 * 1024 * 1024,
      timeout: TIMEOUT,
    });
    if (stdout.length) return stdout;
  } catch {
    // Hieronder dezelfde melding als bij een lege uitvoer.
  }
  throw new Error(`Pagina ${page} van de pdf kan niet worden gelezen.`);
}
