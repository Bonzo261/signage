import { describe, expect, it } from "vitest";
import { activeSlides, manifestVersion, todayIn } from "../src/playlist.js";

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
    expect(activeSlides(slides, "2026-12-16").map((s) => s.id)).toEqual(["a", "c"]);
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
