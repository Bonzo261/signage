import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { Resvg } from "@resvg/resvg-js";
import satori from "satori";
import { sha256 } from "./auth.js";
import { HEIGHT, WIDTH, getTemplate, h, type Brand, type El, type FrameBox, type NewsData, type ResolvedImages, type SlideFields } from "./templates.js";

const run = promisify(execFile);
const require = createRequire(import.meta.url);

/** Verhoog dit als de opmaak of de clip-instellingen veranderen, zodat alle dia's opnieuw renderen. */
export const RENDER_VERSION = 2;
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

async function elToPng(el: El, width: number, height: number): Promise<Buffer> {
  // satori verwacht React-elementen; ons eigen El-formaat heeft dezelfde vorm.
  const svg = await satori(el as unknown as Parameters<typeof satori>[0], { width, height, fonts: await loadFonts() });
  return Buffer.from(new Resvg(svg, { fitTo: { mode: "width", value: width } }).render().asPng());
}

export async function renderSlidePng(template: string, fields: SlideFields, images: ResolvedImages, brand: Brand, news?: NewsData): Promise<Buffer> {
  return elToPng(getTemplate(template).build(fields, images, brand, news), WIDTH, HEIGHT);
}

/** Zwart vlak met een wit (afgerond) vlak erin: bepaalt welk deel van de video zichtbaar is. */
function maskPng(box: FrameBox): Promise<Buffer> {
  return elToPng(
    h("div", { display: "flex", width: box.w, height: box.h, backgroundColor: "#000000" }, h("div", { display: "flex", width: box.w, height: box.h, borderRadius: box.radius, backgroundColor: "#ffffff" })),
    box.w,
    box.h,
  );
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
  /** Bij een nieuwsdia: wat er uit de feed op de dia komt. */
  news?: { source: string; items: unknown[]; imageSha: string | null };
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

export type VideoFit = "vullen" | "vervaagd" | "kleur" | "zwart";

/**
 * ffmpeg-filter dat een video op `w`x`h` brengt. "vullen" snijdt de randen weg zodat er geen
 * balken zijn; "vervaagd" zet de video passend over een vergrote, vage kopie van zichzelf;
 * "kleur" en "zwart" zetten hem passend op een egale kleur.
 */
export function fitFilter(fit: VideoFit, w: number, h: number, color: string, input = "0:v", output = "fit"): string {
  const fitted = `scale=${w}:${h}:force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1`;
  switch (fit) {
    case "vullen":
      return `[${input}]scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},setsar=1[${output}]`;
    case "vervaagd":
      return (
        `[${input}]split[bga][fga];` +
        `[bga]scale=${Math.round(w / 4)}:${Math.round(h / 4)}:force_original_aspect_ratio=increase,crop=${Math.round(w / 4)}:${Math.round(h / 4)},boxblur=12:2,eq=brightness=-0.12,scale=${w}:${h},setsar=1[bgb];` +
        `[fga]${fitted}[fgb];[bgb][fgb]overlay=(W-w)/2:(H-h)/2[${output}]`
      );
    default:
      return `[${input}]${fitted},pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:color=${fit === "zwart" ? "black" : color.replace("#", "0x")}[${output}]`;
  }
}

const videoArgs = (durationS: number, output: string) => [
  "-t", durationS.toFixed(2),
  "-c:v", "libx264", "-preset", "veryfast", "-crf", "21",
  "-profile:v", "high", "-level", "4.1", "-r", String(FPS),
  "-movflags", "+faststart", "-an",
  output,
];

const fadeFilter = (durationS: number) =>
  `fade=t=in:st=0:d=${FADE_S},fade=t=out:st=${Math.max(0, durationS - FADE_S).toFixed(2)}:d=${FADE_S}`;

/**
 * Zet een geüploade video om naar een clip voor de speler: 1920x1080 volgens `fit`, 30 fps,
 * H.264 zonder geluid, met fade, `durationS` seconden lang (een kortere video wordt herhaald).
 */
export async function videoToClip(input: string, durationS: number, opts: { fit?: VideoFit; color?: string } = {}): Promise<Buffer> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "signage-video-"));
  try {
    const output = path.join(dir, "clip.mp4");
    const graph = `${fitFilter(opts.fit ?? "vullen", WIDTH, HEIGHT, opts.color ?? "#000000")};[fit]fps=${FPS},${fadeFilter(durationS)},format=yuv420p[out]`;
    await run(
      "ffmpeg",
      // Herhalen als de dia langer moet duren dan de video zelf.
      ["-y", "-loglevel", "error", "-stream_loop", "-1", "-i", input, "-filter_complex", graph, "-map", "[out]", ...videoArgs(durationS, output)],
      { maxBuffer: 1024 * 1024 },
    );
    return await fs.readFile(output);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

/**
 * Laat een video spelen binnen een kader op een opgemaakte dia. `slide` is de dia als PNG,
 * `box` de binnenkant van het kader. De video vult het kader (of past erin met `color`
 * eromheen) en krijgt dezelfde afgeronde hoeken.
 */
export async function videoInFrameClip(
  slide: Buffer,
  input: string,
  box: FrameBox,
  durationS: number,
  opts: { fit: "vullen" | "kleur"; color: string },
): Promise<Buffer> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "signage-frame-"));
  try {
    const base = path.join(dir, "slide.png");
    const mask = path.join(dir, "mask.png");
    const output = path.join(dir, "clip.mp4");
    await fs.writeFile(base, slide);
    await fs.writeFile(mask, await maskPng(box));
    const graph = [
      fitFilter(opts.fit, box.w, box.h, opts.color, "1:v", "vid"),
      `[2:v]format=gray[mask]`,
      `[vid]fps=${FPS},format=yuv420p[vidf]`,
      `[vidf][mask]alphamerge[clip]`,
      `[0:v][clip]overlay=${box.x}:${box.y}:format=auto,${fadeFilter(durationS)},format=yuv420p[out]`,
    ].join(";");
    await run(
      "ffmpeg",
      [
        "-y", "-loglevel", "error",
        "-loop", "1", "-framerate", String(FPS), "-i", base,
        "-stream_loop", "-1", "-i", input,
        "-loop", "1", "-framerate", String(FPS), "-i", mask,
        "-filter_complex", graph, "-map", "[out]",
        ...videoArgs(durationS, output),
      ],
      { maxBuffer: 1024 * 1024 },
    );
    return await fs.readFile(output);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

/**
 * Eén beeld uit de video (na 1 seconde, of het eerste beeld bij kortere video's) als PNG.
 * Zonder `fit` op het eigen formaat (om in een kader te zetten), anders op 1920x1080.
 */
export async function videoFrame(input: string, durationMs: number, fit?: { fit: VideoFit; color: string }): Promise<Buffer> {
  const at = durationMs > 2000 ? "1" : "0";
  const graph = fit ? fitFilter(fit.fit, WIDTH, HEIGHT, fit.color) : "[0:v]null[fit]";
  const { stdout } = await run(
    "ffmpeg",
    ["-loglevel", "error", "-ss", at, "-i", input, "-frames:v", "1", "-filter_complex", graph, "-map", "[fit]", "-f", "image2pipe", "-c:v", "png", "-"],
    { encoding: "buffer", maxBuffer: 50 * 1024 * 1024 },
  );
  return stdout as unknown as Buffer;
}
