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
