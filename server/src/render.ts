import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { Resvg } from "@resvg/resvg-js";
import satori from "satori";
import { sha256 } from "./auth.js";
import { HEIGHT, WIDTH, getTemplate, type Brand, type ResolvedImages, type SlideFields } from "./templates.js";

const run = promisify(execFile);
const require = createRequire(import.meta.url);

/** Verhoog dit als de opmaak of de clip-instellingen veranderen, zodat alle dia's opnieuw renderen. */
export const RENDER_VERSION = 1;
export const FPS = 30;
const FADE_S = 0.5;

let fontsPromise: Promise<{ name: string; data: Buffer; weight: 400 | 700; style: "normal" }[]> | null = null;

function loadFonts() {
  fontsPromise ??= (async () => {
    const dir = path.join(path.dirname(require.resolve("@fontsource/inter/package.json")), "files");
    const [regular, bold] = await Promise.all([
      fs.readFile(path.join(dir, "inter-latin-400-normal.woff")),
      fs.readFile(path.join(dir, "inter-latin-700-normal.woff")),
    ]);
    return [
      { name: "Inter", data: regular, weight: 400 as const, style: "normal" as const },
      { name: "Inter", data: bold, weight: 700 as const, style: "normal" as const },
    ];
  })();
  return fontsPromise;
}

export async function renderSlidePng(template: string, fields: SlideFields, images: ResolvedImages, brand: Brand): Promise<Buffer> {
  const def = getTemplate(template);
  // satori verwacht React-elementen; ons eigen El-formaat heeft dezelfde vorm.
  const svg = await satori(def.build(fields, images, brand) as unknown as Parameters<typeof satori>[0], {
    width: WIDTH,
    height: HEIGHT,
    fonts: await loadFonts(),
  });
  return Buffer.from(new Resvg(svg, { fitTo: { mode: "width", value: WIDTH } }).render().asPng());
}

/**
 * Maakt van een dia-afbeelding een H.264-clip van `durationS` seconden, met een fade
 * vanuit en naar zwart. Met kenBurns zoomt het beeld langzaam in.
 */
export async function pngToClip(png: Buffer, durationS: number, opts: { kenBurns?: boolean } = {}): Promise<Buffer> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "signage-render-"));
  try {
    const input = path.join(dir, "slide.png");
    const output = path.join(dir, "clip.mp4");
    await fs.writeFile(input, png);
    const frames = Math.round(durationS * FPS);
    const fade = `fade=t=in:st=0:d=${FADE_S},fade=t=out:st=${(durationS - FADE_S).toFixed(2)}:d=${FADE_S}`;
    const zoom = opts.kenBurns
      ? `scale=${WIDTH * 2}:${HEIGHT * 2},zoompan=z='min(1+0.08*on/${frames},1.08)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${frames}:s=${WIDTH}x${HEIGHT}:fps=${FPS},`
      : "";
    await run("ffmpeg", [
      "-y", "-loglevel", "error",
      "-loop", "1", "-framerate", String(FPS), "-i", input,
      "-t", String(durationS),
      "-vf", `${zoom}${fade},format=yuv420p`,
      "-c:v", "libx264", "-preset", "veryfast", "-tune", opts.kenBurns ? "film" : "stillimage",
      "-profile:v", "high", "-level", "4.1", "-r", String(FPS),
      "-movflags", "+faststart", "-an",
      output,
    ]);
    return await fs.readFile(output);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

/** Alles waar het eindresultaat van afhangt; gelijk hash = niet opnieuw renderen. */
export function renderHash(input: {
  template: string;
  fields: SlideFields;
  durationS: number;
  brand: { orgName: string; primary: string; accent: string; logoSha: string | null };
  imageShas: Record<string, string | null>;
}): string {
  return sha256(JSON.stringify({ v: RENDER_VERSION, ...input }));
}

/** Haalt lengte en beeldformaat van een video op met ffprobe. Geeft null als het geen bruikbare video is. */
export async function probeVideo(file: string): Promise<{ durationMs: number; width: number; height: number } | null> {
  try {
    const { stdout } = await run("ffprobe", [
      "-v", "error", "-select_streams", "v:0",
      "-show_entries", "stream=width,height,codec_type:format=duration",
      "-of", "json", file,
    ]);
    const info = JSON.parse(stdout);
    const stream = info.streams?.[0];
    const duration = Number(info.format?.duration);
    if (stream?.codec_type !== "video" || !(duration > 0) || !stream.width) return null;
    return { durationMs: Math.round(duration * 1000), width: stream.width, height: stream.height };
  } catch {
    return null;
  }
}

/**
 * Zet een geüploade video om naar een clip voor de speler: 1920x1080 (met zwarte randen als
 * de verhouding anders is), 30 fps, H.264 zonder geluid, met fade, `durationS` seconden lang
 * (een kortere video wordt herhaald).
 */
export async function videoToClip(input: string, durationS: number): Promise<Buffer> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "signage-video-"));
  try {
    const output = path.join(dir, "clip.mp4");
    const fade = `fade=t=in:st=0:d=${FADE_S},fade=t=out:st=${Math.max(0, durationS - FADE_S).toFixed(2)}:d=${FADE_S}`;
    await run(
      "ffmpeg",
      [
        "-y", "-loglevel", "error",
        // Herhalen als de dia langer moet duren dan de video zelf.
        "-stream_loop", "-1", "-i", input,
        "-t", durationS.toFixed(2),
        "-vf", `scale=${WIDTH}:${HEIGHT}:force_original_aspect_ratio=decrease,pad=${WIDTH}:${HEIGHT}:(ow-iw)/2:(oh-ih)/2:color=black,fps=${FPS},${fade},format=yuv420p`,
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "21",
        "-profile:v", "high", "-level", "4.1",
        "-movflags", "+faststart", "-an",
        output,
      ],
      { maxBuffer: 1024 * 1024 },
    );
    return await fs.readFile(output);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

/** Eén beeld uit de video (na 1 seconde, of het eerste beeld bij kortere video's) als PNG. */
export async function videoFrame(input: string, durationMs: number): Promise<Buffer> {
  const at = durationMs > 2000 ? "1" : "0";
  const { stdout } = await run(
    "ffmpeg",
    ["-loglevel", "error", "-ss", at, "-i", input, "-frames:v", "1", "-vf", `scale=${WIDTH}:${HEIGHT}:force_original_aspect_ratio=decrease,pad=${WIDTH}:${HEIGHT}:(ow-iw)/2:(oh-ih)/2:color=black`, "-f", "image2pipe", "-c:v", "png", "-"],
    { encoding: "buffer", maxBuffer: 50 * 1024 * 1024 },
  );
  return stdout as unknown as Buffer;
}
