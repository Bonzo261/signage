import { describe, expect, it } from "vitest";
import { renderSlidePng } from "../src/render.js";
import { fitFontSize, parseLines, templates } from "../src/templates.js";

const brand = { orgName: "Zwemschool Test", primary: "#0b5fa5", accent: "#f5b301", logo: null };

describe("sjablonen", () => {
  it.each(Object.keys(templates))("%s rendert naar een PNG van 1920x1080", async (id) => {
    const png = await renderSlidePng(id, { title: "Titel", body: "Tekst", lines: "a | b", headline: "Hallo", caption: "Foto" }, {}, brand);
    expect(png.subarray(1, 4).toString()).toBe("PNG");
    expect(png.readUInt32BE(16)).toBe(1920);
    expect(png.readUInt32BE(20)).toBe(1080);
  });

  it("splitst regels in twee kolommen bij een |", () => {
    expect(parseLines("Za 17 jan | A-diploma\n\n  Geen kolom  ")).toEqual([
      { left: "Za 17 jan", right: "A-diploma" },
      { left: "Geen kolom", right: null },
    ]);
  });

  it("maakt de letters kleiner bij veel tekst, maar niet onder het minimum", () => {
    expect(fitFontSize(100, 58, 32)).toBe(58);
    expect(fitFontSize(360, 58, 32)).toBe(41);
    expect(fitFontSize(100_000, 58, 32)).toBe(32);
  });
});
