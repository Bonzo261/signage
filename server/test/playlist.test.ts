import { describe, expect, it } from "vitest";
import { activeSlides, inTimeWindow, localNow, manifestVersion, todayIn } from "../src/playlist.js";

const slide = (o: Partial<Parameters<typeof activeSlides>[0][number]> & { id: string; position: number }) => ({
  enabled: true,
  show_from: null,
  show_until: null,
  clip_sha: "abc",
  clip_duration_ms: 10_000,
  ...o,
});

describe("activeSlides", () => {
  it("toont alleen dia's die aan staan, binnen hun datums vallen en een clip hebben, op volgorde", () => {
    const slides = [
      slide({ id: "c", position: 3 }),
      slide({ id: "uit", position: 0, enabled: false }),
      slide({ id: "a", position: 1, show_from: "2026-12-16", show_until: "2026-12-16" }),
      slide({ id: "verlopen", position: 2, show_until: "2026-12-15" }),
      slide({ id: "toekomst", position: 4, show_from: "2026-12-17" }),
      slide({ id: "zonder-clip", position: 5, clip_sha: null }),
    ];
    expect(activeSlides(slides, { date: "2026-12-16", weekday: 3, time: "12:00" }).map((s) => s.id)).toEqual(["a", "c"]);
  });
});

describe("planning per dia", () => {
  const aquavitaal = slide({ id: "aqua", position: 0, show_days: [1, 5], show_time_from: "08:00", show_time_until: "11:00" });
  const at = (weekday: number, time: string) => activeSlides([aquavitaal], { date: "2026-12-14", weekday, time }).length === 1;

  it("toont een dia alleen op de gekozen dagen en tussen de gekozen tijden", () => {
    expect(at(1, "09:30")).toBe(true); // maandag
    expect(at(5, "08:00")).toBe(true); // vrijdag, precies om 8:00
    expect(at(5, "11:00")).toBe(false); // eindtijd telt niet meer mee
    expect(at(3, "09:30")).toBe(false); // woensdag
    expect(at(1, "07:59")).toBe(false);
  });

  it("ondersteunt tijdvakken over middernacht en open einden", () => {
    expect(inTimeWindow("23:00", "22:00", "02:00")).toBe(true);
    expect(inTimeWindow("01:00", "22:00", "02:00")).toBe(true);
    expect(inTimeWindow("12:00", "22:00", "02:00")).toBe(false);
    expect(inTimeWindow("18:00", "17:00", null)).toBe(true);
    expect(inTimeWindow("18:00", null, "17:00")).toBe(false);
    expect(inTimeWindow("03:00", null, null)).toBe(true);
  });
});

describe("localNow", () => {
  it("geeft datum, weekdag en tijd in de tijdzone van de school", () => {
    // Woensdag 16 december 2026, 19:05 UTC = 20:05 in Amsterdam.
    expect(localNow("Europe/Amsterdam", new Date("2026-12-16T19:05:00Z"))).toEqual({ date: "2026-12-16", weekday: 3, time: "20:05" });
    // Zondagavond laat in UTC is in Amsterdam al maandag.
    expect(localNow("Europe/Amsterdam", new Date("2026-12-20T23:30:00Z"))).toEqual({ date: "2026-12-21", weekday: 1, time: "00:30" });
  });
});

describe("todayIn", () => {
  it("gebruikt de tijdzone van de school, niet UTC", () => {
    // 23:30 UTC op 31 december is in Amsterdam al 1 januari.
    const now = new Date("2026-12-31T23:30:00Z");
    expect(todayIn("Europe/Amsterdam", now)).toBe("2027-01-01");
    expect(todayIn("UTC", now)).toBe("2026-12-31");
  });
});

describe("manifestVersion", () => {
  it("verandert als de inhoud verandert", () => {
    expect(manifestVersion({ clips: ["a"] })).toBe(manifestVersion({ clips: ["a"] }));
    expect(manifestVersion({ clips: ["a"] })).not.toBe(manifestVersion({ clips: ["a", "b"] }));
  });
});
