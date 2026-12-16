import fs from "node:fs/promises";
import path from "node:path";
import { paths } from "./config.js";

export async function ensureDirs(): Promise<void> {
  for (const dir of [paths.media(), paths.clips(), paths.previews()]) await fs.mkdir(dir, { recursive: true });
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
