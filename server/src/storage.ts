import fs from "node:fs/promises";
import path from "node:path";
import { paths } from "./config.js";

export async function ensureDirs(): Promise<void> {
  for (const dir of [paths.media(), paths.clips(), paths.previews(), paths.screenshots()]) await fs.mkdir(dir, { recursive: true });
}

/** Schrijft eerst naar een tijdelijk bestand en hernoemt dan, zodat lezers nooit een half bestand zien. */
export async function writeAtomic(file: string, data: Buffer): Promise<void> {
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(tmp, data);
  await fs.rename(tmp, file);
}

export const clipPath = (sha: string) => path.join(paths.clips(), `${sha}.mp4`);
export const previewPath = (slideId: string) => path.join(paths.previews(), `${slideId}.png`);
export const mediaPath = (storedName: string) => path.join(paths.media(), storedName);
export const screenshotPath = (playerId: string) => path.join(paths.screenshots(), `${playerId}.jpg`);

/** LIKE-patroon voor de media die in een veld van deze soort passen. */
export const mimeLike = (kind: string) => (kind === "pdf" ? "application/pdf" : `${kind}/%`);

/** Herkent een pdf aan de inhoud. */
export function detectPdf(data: Buffer): { ext: "pdf"; mime: "application/pdf" } | null {
  return data.subarray(0, 5).toString("latin1") === "%PDF-" ? { ext: "pdf", mime: "application/pdf" } : null;
}

/** Herkent PNG en JPEG aan de inhoud, niet aan wat de browser opgeeft. */
export function detectImageType(data: Buffer): { ext: "png" | "jpg"; mime: "image/png" | "image/jpeg" } | null {
  if (data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { ext: "png", mime: "image/png" };
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return { ext: "jpg", mime: "image/jpeg" };
  return null;
}
