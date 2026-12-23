import crypto from "node:crypto";
import { createWriteStream } from "node:fs";
import fs from "node:fs/promises";
import { Transform, type Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { detectFontType } from "./fonts.js";
import { probeVideo } from "./render.js";
import { pdfPageCount } from "./pdf.js";
import { detectImageType, detectPdf, mediaPath } from "./storage.js";

export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
export const MAX_VIDEO_BYTES = 200 * 1024 * 1024;
export const MAX_PDF_BYTES = 20 * 1024 * 1024;
export const MAX_FONT_BYTES = 10 * 1024 * 1024;

export type StoredMedia = { storedName: string; mime: string; sha256: string; durationMs: number | null };

const VIDEO_EXT = new Map([
  ["mp4", "video/mp4"],
  ["m4v", "video/mp4"],
  ["mov", "video/quicktime"],
  ["webm", "video/webm"],
  ["mkv", "video/x-matroska"],
]);

/**
 * Slaat een upload op in de mediamap. Afbeeldingen (PNG/JPEG, maximaal 20 MB), pdf's (maximaal
 * 20 MB) en lettertypen (TTF/OTF/WOFF, maximaal 10 MB) worden aan hun inhoud herkend; al het andere moet een video
 * zijn die ffprobe kan lezen (maximaal 200 MB).
 * Gooit een Error met een Nederlandse melding als het bestand niet bruikbaar is.
 * `truncated` geeft aan of de upload bij de maximale grootte is afgekapt.
 */
export async function storeUpload(stream: Readable, filename: string, truncated: () => boolean): Promise<StoredMedia> {
  const tmpName = `${crypto.randomUUID()}.upload`;
  const tmp = mediaPath(tmpName);
  const hash = crypto.createHash("sha256");
  let head = Buffer.alloc(0);
  let size = 0;
  const tap = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      hash.update(chunk);
      size += chunk.length;
      if (head.length < 16) head = Buffer.concat([head, chunk.subarray(0, 16 - head.length)]);
      cb(null, chunk);
    },
  });
  try {
    const tooLarge = new Error("Het bestand is te groot (foto's maximaal 20 MB, video's maximaal 200 MB).");
    await pipeline(stream, tap, createWriteStream(tmp)).catch((err) => {
      throw err?.code === "FST_REQ_FILE_TOO_LARGE" || truncated() ? tooLarge : err;
    });
    if (truncated()) throw tooLarge;
    if (size === 0) throw new Error("Het bestand is leeg.");

    const image = detectImageType(head);
    const font = detectFontType(head);
    const pdf = detectPdf(head);
    let ext: string;
    let mime: string;
    let durationMs: number | null = null;
    if (image) {
      if (size > MAX_IMAGE_BYTES) throw new Error("De foto is te groot (maximaal 20 MB).");
      ({ ext, mime } = image);
    } else if (pdf) {
      if (size > MAX_PDF_BYTES) throw new Error("De pdf is te groot (maximaal 20 MB).");
      await pdfPageCount(tmp);
      ({ ext, mime } = pdf);
    } else if (font === "woff2") {
      throw new Error("WOFF2-lettertypen worden niet ondersteund. Gebruik het TTF-, OTF- of WOFF-bestand van het lettertype.");
    } else if (font) {
      if (size > MAX_FONT_BYTES) throw new Error("Het lettertype is te groot (maximaal 10 MB).");
      ({ ext, mime } = font);
    } else {
      const info = await probeVideo(tmp);
      if (!info) throw new Error("Alleen PNG- en JPEG-foto's, video's (MP4, MOV, WebM), pdf's en lettertypen (TTF, OTF, WOFF) worden ondersteund.");
      if (info.durationMs < 1000) throw new Error("De video is korter dan 1 seconde.");
      durationMs = info.durationMs;
      const given = filename.split(".").pop()?.toLowerCase() ?? "";
      ext = VIDEO_EXT.has(given) ? given : "mp4";
      mime = VIDEO_EXT.get(ext)!;
    }
    const storedName = `${crypto.randomUUID()}.${ext}`;
    await fs.rename(tmp, mediaPath(storedName));
    return { storedName, mime, sha256: hash.digest("hex"), durationMs };
  } finally {
    await fs.rm(tmp, { force: true });
  }
}
