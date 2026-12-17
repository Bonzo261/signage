import path from "node:path";

function env(name: string, fallback?: string): string {
  const value = process.env[name] ?? fallback;
  if (value === undefined) throw new Error(`Omgevingsvariabele ${name} ontbreekt`);
  return value;
}

export const config = {
  port: Number(env("PORT", "3000")),
  host: env("HOST", "0.0.0.0"),
  databaseUrl: env("DATABASE_URL", "postgres://signage:signage@localhost:5432/signage"),
  dataDir: path.resolve(env("DATA_DIR", "./data")),
  /** Tijdzone waarin "vandaag" wordt bepaald voor begin- en einddatums van dia's. */
  timezone: env("TZ_DISPLAY", "Europe/Amsterdam"),
  /** Mogen nieuwe organisaties zichzelf aanmelden via /signup? Standaardwaarde; platformbeheer kan het wijzigen. */
  allowSignup: env("ALLOW_SIGNUP", "true") === "true",
  /** E-mailadressen (komma-gescheiden) die het platform beheren: alle organisaties zien en aanmaken. */
  platformAdmins: env("PLATFORM_ADMINS", "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean),
  /**
   * Openbaar adres van de server, bijv. https://signage.voorbeeld.nl. Gebruikt in het installatiecommando
   * voor spelers. Leeg = afleiden uit het verzoek (vereist X-Forwarded-Proto achter een proxy).
   */
  publicUrl: env("PUBLIC_URL", "").replace(/\/+$/, ""),
  /** Zet op true achter HTTPS, zodat de sessiecookie alleen via HTTPS gaat. */
  secureCookies: env("SECURE_COOKIES", "false") === "true",
  /** Hoe lang een koppelcode op de tv geldig is. */
  pairingCodeTtlMinutes: Number(env("PAIRING_CODE_TTL_MINUTES", "15")),
};

export const paths = {
  media: () => path.join(config.dataDir, "media"),
  clips: () => path.join(config.dataDir, "clips"),
  previews: () => path.join(config.dataDir, "previews"),
  /** Map met de spelersoftware (player/ in de repo), die de server aanbiedt via /install. */
  player: () => path.resolve(process.env.PLAYER_DIR ?? path.join(process.cwd(), "..", "player")),
};
