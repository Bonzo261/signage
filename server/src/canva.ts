/**
 * Een Canva-ontwerp tonen via de insluitlink van Canva. Daar is geen account of goedkeuring bij
 * Canva voor nodig: iedereen met de link mag het ontwerp bekijken.
 */

export type CanvaLink = { url: string } | { error: string };

const HOW = "Kopieer in Canva bij Delen > Meer > Insluiten de link voor slim insluiten.";

/**
 * Maakt van wat de gebruiker plakt (de link, of de hele insluitcode) het adres waarop Canva alleen
 * het ontwerp toont. Links waar een ander op moet inloggen, worden geweigerd met uitleg.
 */
export function canvaLink(raw: string | undefined): CanvaLink {
  const text = (raw ?? "").trim();
  if (!text) return { error: "Plak de link van je Canva-ontwerp" };
  const found = /https?:\/\/[^\s"'<>]+/i.exec(text)?.[0] ?? (/^(www\.)?canva\.com\//i.test(text) ? `https://${text}` : "");
  let url: URL;
  try {
    url = new URL(found.replace(/&amp;/g, "&"));
  } catch {
    return { error: `Dit is geen link van Canva. ${HOW}` };
  }
  const host = url.hostname.toLowerCase();
  if (host === "canva.link" || host.endsWith(".canva.link")) return { error: `Korte links van Canva werken hier niet. ${HOW}` };
  if (host !== "canva.com" && !host.endsWith(".canva.com")) return { error: `Dit is geen link van Canva. ${HOW}` };
  const m = /^\/design\/([\w-]+)(?:\/([\w-]+))?\/(view|watch|edit)\/?$/.exec(url.pathname);
  if (!m) return { error: `Deze link van Canva kan niet op een scherm. ${HOW}` };
  if (m[3] === "edit") return { error: `Dit is de link om het ontwerp te bewerken. ${HOW}` };
  return { url: `https://www.canva.com/design/${m[1]}${m[2] ? `/${m[2]}` : ""}/${m[3]}?embed` };
}
