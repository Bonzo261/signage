import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { Resvg } from "@resvg/resvg-js";
import satori from "satori";
import { sha256 } from "./auth.js";
import { builtinFont, type SatoriFont } from "./fonts.js";
import { HEIGHT, SMALL_WIDTHS, TOO_MUCH, WIDTH, canvas, getTemplate, h, type Brand, type El, type Format, type FrameBox, type LiveData, type ResolvedImages, type SlideFields, type TickerDef } from "./templates.js";

const run = promisify(execFile);

/** Verhoog dit als de opmaak of de clip-instellingen veranderen, zodat alle dia's opnieuw renderen. */
export const RENDER_VERSION = 3;
export const FPS = 30;
const FADE_S = 0.5;

async function elToPng(el: El, width: number, height: number, fonts?: SatoriFont[]): Promise<Buffer> {
  // satori verwacht React-elementen; ons eigen El-formaat heeft dezelfde vorm.
  const svg = await satori(el as unknown as Parameters<typeof satori>[0], { width, height, fonts: fonts ?? (await builtinFont("inter")) });
  return Buffer.from(new Resvg(svg, { fitTo: { mode: "width", value: width } }).render().asPng());
}

/**
 * Maakt de dia als PNG: 1920x1080, of 1080x1920 bij een staand scherm. `fontFiles` zijn de
 * lettertypen uit de huisstijl (zie fonts.ts); zonder alleen Inter.
 */
export async function renderSlidePng(
  template: string,
  fields: SlideFields,
  images: ResolvedImages,
  brand: Brand,
  data?: LiveData,
  fontFiles?: SatoriFont[],
): Promise<Buffer> {
  const { w, h: hgt } = canvas(brand);
  return elToPng(getTemplate(template).build(fields, images, brand, data), w, hgt, fontFiles);
}

/** Een onderdeel met een naam (zie `named` in templates.ts) en waar het op de dia staat, in pixels. */
export type PlacedNode = { key: string; x: number; y: number; w: number; h: number; style: Record<string, unknown> };

/** Rekent uit waar de onderdelen met een naam op een dia staan, zonder er een afbeelding van te maken. */
export async function measureSlide(template: string, fields: SlideFields, images: ResolvedImages, brand: Brand, fontFiles?: SatoriFont[]): Promise<PlacedNode[]> {
  const { w, h: hgt } = canvas(brand);
  const nodes: PlacedNode[] = [];
  await satori(getTemplate(template).build(fields, images, brand) as unknown as Parameters<typeof satori>[0], {
    width: w,
    height: hgt,
    fonts: fontFiles ?? (await builtinFont("inter")),
    onNodeDetected: (n) => {
      if (n.key) nodes.push({ key: String(n.key), x: n.left, y: n.top, w: n.width, h: n.height, style: (n.props.style ?? {}) as Record<string, unknown> });
    },
  });
  return nodes;
}

/**
 * Klein scherm: kiest van de vlakken waar de inhoud op past dat met de grootste letters. Meestal is dat het
 * kleinste; een volle menukaart of agenda past de letters zelf aan en heeft soms meer aan een groter vlak,
 * omdat de kop dan minder ruimte inneemt. Geeft `brand` met die maat terug.
 * Een vrije dia en een scherm in vakken hebben een vaste indeling en houden de gewone maat.
 */
export async function fitSmall(template: string, fields: SlideFields, images: ResolvedImages, brand: Brand, data?: LiveData, fontFiles?: SatoriFont[]): Promise<Brand> {
  const def = getTemplate(template);
  if (!brand.small || template === "vrij" || def.ticker) return brand;
  let best: { small: number; letter: number } | null = null;
  for (const small of SMALL_WIDTHS) {
    const { w, h: hgt } = canvas({ small });
    let fits = true;
    // De kleinste letter op de dia, als deel van de breedte.
    let letter = 1;
    await satori(def.build(fields, images, { ...brand, small }, data) as unknown as Parameters<typeof satori>[0], {
      width: w,
      height: hgt,
      fonts: fontFiles ?? (await builtinFont("inter")),
      onNodeDetected: (n) => {
        if (n.key === TOO_MUCH || n.top + n.height > hgt + 2 || n.left + n.width > w + 2 || n.top < -2 || n.left < -2) fits = false;
        const size = Number((n.props.style as { fontSize?: number } | undefined)?.fontSize);
        if (size) letter = Math.min(letter, size / w);
      },
    });
    if (fits && (!best || letter > best.letter * 1.02)) best = { small, letter };
  }
  return { ...brand, small: best?.small ?? SMALL_WIDTHS.at(-1) };
}

/** Hoogte die een onderdeel nodig heeft als het `width` pixels breed is. */
export async function measureHeight(el: El, width: number, fontFiles?: SatoriFont[]): Promise<number> {
  const svg = await satori(el as unknown as Parameters<typeof satori>[0], { width, fonts: fontFiles ?? (await builtinFont("inter")) });
  return Math.ceil(Number(/ height="([\d.]+)"/.exec(svg)?.[1] ?? 0));
}

/**
 * Hoe een clip gedraaid wordt voor een staand scherm. De speler krijgt altijd een liggende
 * 1920x1080-clip (dat kan elke hardwaredecoder aan); bij een staande tv staat het beeld er
 * gedraaid in. "rechtsom": de tv hangt een kwartslag rechtsom gedraaid, dus het beeld draait
 * linksom (transpose=cclock). "linksom" andersom.
 */
export type Rotation = "rechtsom" | "linksom" | null;

/** `w`x`h` is het vlak waarop de dia is opgemaakt; `out` de maat van de clip als die daarvan afwijkt (klein scherm). */
export type ClipShape = { w: number; h: number; rotation: Rotation; out?: { w: number; h: number } };

/** Van de opgemaakte dia naar het beeld in de clip: draaien of verkleinen. Met een komma erachter, zoals de andere filterstukken. */
function toScreen({ rotation, out }: Pick<ClipShape, "rotation" | "out">): string {
  if (out) return `scale=${out.w}:${out.h}:flags=lanczos,`;
  return rotation === "rechtsom" ? "transpose=cclock," : rotation === "linksom" ? "transpose=clock," : "";
}

const LANDSCAPE: ClipShape = { w: WIDTH, h: HEIGHT, rotation: null };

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
 * vanuit en naar zwart (tenzij `fade: false`). Met kenBurns zoomt het beeld langzaam in.
 */
export async function pngToClip(png: Buffer, durationS: number, opts: { kenBurns?: boolean; shape?: ClipShape; fade?: boolean } = {}): Promise<Buffer> {
  const shape = opts.shape ?? LANDSCAPE;
  const { w, h: hgt } = shape;
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "signage-render-"));
  try {
    const input = path.join(dir, "slide.png");
    const output = path.join(dir, "clip.mp4");
    await fs.writeFile(input, png);
    const frames = Math.round(durationS * FPS);
    const fade = fadeFilter(durationS, opts.fade);
    const zoom = opts.kenBurns
      ? `scale=${w * 2}:${hgt * 2},zoompan=z='min(1+0.08*on/${frames},1.08)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${frames}:s=${w}x${hgt}:fps=${FPS},`
      : "";
    await run("ffmpeg", [
      "-y", "-loglevel", "error",
      "-loop", "1", "-framerate", String(FPS), "-i", input,
      "-t", String(durationS),
      "-vf", `${zoom}${fade}${toScreen(shape)}format=yuv420p`,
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

/** Plakt clips van `pngToClip` achter elkaar tot één clip, zonder opnieuw te coderen. */
export async function joinClips(clips: Buffer[]): Promise<Buffer> {
  if (clips.length === 1) return clips[0]!;
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "signage-join-"));
  try {
    for (const [i, c] of clips.entries()) await fs.writeFile(path.join(dir, `${i}.mp4`), c);
    const list = path.join(dir, "list.txt");
    const output = path.join(dir, "clip.mp4");
    await fs.writeFile(list, clips.map((_, i) => `file '${i}.mp4'`).join("\n"));
    await run("ffmpeg", ["-y", "-loglevel", "error", "-f", "concat", "-i", list, "-c", "copy", "-movflags", "+faststart", output]);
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
  /** Bij een weerdia: wat er van de verwachting op de dia komt. */
  weather?: unknown;
  /** Bij een agendadia: de afspraken op de dia. */
  agenda?: unknown;
  /** Bij een webpagina-dia: hash van de momentopname, of waarom die niet lukte. */
  web?: string;
  webError?: string;
  /** Bij een scherm in vakken: de plek van de klok, waar de dia ruimte voor vrijhoudt. */
  clock?: string;
  /** Bij een Instagram-dia: het account en de berichten (zonder de foto's). */
  instagram?: unknown;
  /** Lettertypen uit de huisstijl (BrandFonts.key). */
  fonts?: string;
  /** Liggend of staand, en hoe gedraaid. */
  orientation?: string;
  /** Alleen bij 'direct' (geen fade); bij de standaard blijft de hash gelijk aan die van vroeger. */
  transition?: string;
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

/** Fade vanuit en naar zwart, met een komma erachter; leeg bij een directe overgang. */
function fadeFilter(durationS: number, fade = true): string {
  return fade ? `fade=t=in:st=0:d=${FADE_S},fade=t=out:st=${Math.max(0, durationS - FADE_S).toFixed(2)}:d=${FADE_S},` : "";
}

/**
 * Zet een geüploade video om naar een clip voor de speler: 1920x1080 volgens `fit`, 30 fps,
 * H.264 zonder geluid, met fade, `durationS` seconden lang (een kortere video wordt herhaald).
 */
export async function videoToClip(input: string, durationS: number, opts: { fit?: VideoFit; color?: string; shape?: ClipShape; fade?: boolean } = {}): Promise<Buffer> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "signage-video-"));
  try {
    const output = path.join(dir, "clip.mp4");
    const shape = opts.shape ?? LANDSCAPE;
    const { w, h: hgt } = shape;
    const graph = `${fitFilter(opts.fit ?? "vullen", w, hgt, opts.color ?? "#000000")};[fit]fps=${FPS},${fadeFilter(durationS, opts.fade)}${toScreen(shape)}format=yuv420p[out]`;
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
 * Hoe de lichtkrant door zijn balk schuift: `step` hele pixels per beeld (anders trilt de tekst), en na
 * `loop` pixels begint de tekst opnieuw. Waar het kan komt dat precies uit aan het einde van de clip,
 * zodat de tekst doorloopt als de dia zichzelf opvolgt. `tooLong`: niet de hele tekst komt in beeld.
 */
export type TickerPlan = { step: number; loop: number; tooLong: boolean };
const TICKER_STEPS = [4, 3, 5];

export function planTicker(textW: number, boxW: number, durationS: number): TickerPlan {
  const frames = Math.round(durationS * FPS);
  let best: TickerPlan | null = null;
  for (const step of TICKER_STEPS) {
    const rounds = Math.floor((frames * step) / textW);
    if (!rounds) continue;
    const loop = Math.floor((frames * step) / rounds);
    if (!best || loop < best.loop) best = { step, loop, tooLong: false };
  }
  // Past er geen hele ronde in: zo snel als leesbaar is.
  const step = Math.max(...TICKER_STEPS);
  return best ?? { step, loop: textW, tooLong: frames * step + boxW < textW };
}

/** Seconden die een lichtkrant van `textW` pixels nodig heeft om één keer rond te gaan. */
export const tickerSeconds = (textW: number) => Math.ceil(textW / (TICKER_STEPS[0]! * FPS));

/** Breedte van één keer de tekst van een lichtkrant. */
export async function tickerWidth(def: TickerDef, fontFiles?: SatoriFont[]): Promise<number> {
  const svg = await satori(def.text as unknown as Parameters<typeof satori>[0], { height: def.box.h, fonts: fontFiles ?? (await builtinFont("inter")) });
  return Math.ceil(Number(/ width="([\d.]+)"/.exec(svg)?.[1] ?? 0));
}

/** De strook tekst die door de balk schuift: zo vaak herhaald dat de balk altijd vol is. */
export async function tickerPng(def: TickerDef, plan: TickerPlan, fontFiles?: SatoriFont[]): Promise<Buffer> {
  const width = plan.loop + def.box.w;
  const copies = Math.ceil(width / plan.loop);
  const el = h(
    "div",
    { display: "flex", width, height: def.box.h, overflow: "hidden", backgroundColor: def.color },
    ...Array.from({ length: copies }, () => h("div", { display: "flex", flexShrink: 0, width: plan.loop, height: def.box.h }, def.text)),
  );
  return elToPng(el, width, def.box.h, fontFiles);
}

/**
 * Laat een video spelen binnen een kader op een opgemaakte dia. `slide` is de dia als PNG,
 * `box` de binnenkant van het kader. De video vult het kader (of past erin met `color`
 * eromheen) en krijgt dezelfde afgeronde hoeken.
 */
export function videoInFrameClip(
  slide: Buffer,
  input: string,
  box: FrameBox,
  durationS: number,
  opts: { fit: "vullen" | "kleur"; color: string; shape?: ClipShape; fade?: boolean },
): Promise<Buffer> {
  return composeClip(slide, durationS, { video: { input, box, fit: opts.fit, color: opts.color }, shape: opts.shape, fade: opts.fade });
}

/** Een opgemaakte dia met daaroverheen een video in een kader en/of een lichtkrant, in één clip. */
export async function composeClip(
  slide: Buffer,
  durationS: number,
  opts: {
    video?: { input: string; box: FrameBox; fit: "vullen" | "kleur"; color: string };
    ticker?: { png: Buffer; box: TickerDef["box"]; plan: TickerPlan };
    shape?: ClipShape;
    fade?: boolean;
  },
): Promise<Buffer> {
  const { video, ticker } = opts;
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "signage-frame-"));
  try {
    const output = path.join(dir, "clip.mp4");
    const args: string[] = [];
    let inputs = 0;
    const still = async (name: string, png: Buffer) => {
      const file = path.join(dir, name);
      await fs.writeFile(file, png);
      args.push("-loop", "1", "-framerate", String(FPS), "-i", file);
      return inputs++;
    };
    const graph: string[] = [];
    let last = `${await still("slide.png", slide)}:v`;
    if (video) {
      const { box } = video;
      args.push("-stream_loop", "-1", "-i", video.input);
      const vid = inputs++;
      const mask = await still("mask.png", await maskPng(box));
      graph.push(
        fitFilter(video.fit, box.w, box.h, video.color, `${vid}:v`, "vid"),
        `[${mask}:v]format=gray[mask]`,
        `[vid]fps=${FPS},format=yuv420p[vidf]`,
        `[vidf][mask]alphamerge[clip]`,
        `[${last}][clip]overlay=${box.x}:${box.y}:format=auto[framed]`,
      );
      last = "framed";
    }
    if (ticker) {
      const { box, plan } = ticker;
      const strip = await still("ticker.png", ticker.png);
      // Eerst in hele pixels uitsnijden (rgb), dan pas op de dia: zo schuift de tekst zonder trillen.
      graph.push(
        `[${strip}:v]format=rgb24,crop=${box.w}:${box.h}:x='mod(n*${plan.step},${plan.loop})':y=0[strip]`,
        `[${last}][strip]overlay=${box.x}:${box.y}:format=auto[krant]`,
      );
      last = "krant";
    }
    graph.push(`[${last}]${fadeFilter(durationS, opts.fade)}${toScreen(opts.shape ?? LANDSCAPE)}format=yuv420p[out]`);
    await run("ffmpeg", ["-y", "-loglevel", "error", ...args, "-filter_complex", graph.join(";"), "-map", "[out]", ...videoArgs(durationS, output)], { maxBuffer: 1024 * 1024 });
    return await fs.readFile(output);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

/**
 * Eén beeld uit de video (na 1 seconde, of het eerste beeld bij kortere video's) als PNG.
 * Zonder `fit` op het eigen formaat (om in een kader te zetten), anders op de maat van de dia (zie canvas).
 */
export async function videoFrame(input: string, durationMs: number, fit?: { fit: VideoFit; color: string } & Format): Promise<Buffer> {
  const at = durationMs > 2000 ? "1" : "0";
  const size = canvas(fit ?? {});
  const graph = fit ? fitFilter(fit.fit, size.w, size.h, fit.color) : "[0:v]null[fit]";
  const { stdout } = await run(
    "ffmpeg",
    ["-loglevel", "error", "-ss", at, "-i", input, "-frames:v", "1", "-filter_complex", graph, "-map", "[fit]", "-f", "image2pipe", "-c:v", "png", "-"],
    { encoding: "buffer", maxBuffer: 50 * 1024 * 1024 },
  );
  return stdout as unknown as Buffer;
}
