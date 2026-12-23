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
   * voor spelers en in de mail bij "wachtwoord vergeten" (die wordt zonder dit adres niet verstuurd). Leeg = afleiden uit het verzoek (vereist X-Forwarded-Proto achter een proxy).
   */
  publicUrl: env("PUBLIC_URL", "").replace(/\/+$/, ""),
  /** Zet op true achter HTTPS, zodat de sessiecookie alleen via HTTPS gaat. */
  secureCookies: env("SECURE_COOKIES", "false") === "true",
  /**
   * Publieke homepage op / voor wie niet is ingelogd. Zet op false voor een server die je alleen zelf
   * gebruikt: dan gaat / meteen naar het inlogscherm.
   */
  homepage: env("HOMEPAGE", "true") !== "false",
  /** E-mailadres voor "Neem contact op" op de homepage. Leeg = geen contactknop. */
  contactEmail: env("CONTACT_EMAIL", "").trim(),
  /**
   * Uitgaande mail (voor de melding "scherm offline"), bijv. smtps://gebruiker:wachtwoord@smtp.voorbeeld.nl:465
   * of smtp://smtp.voorbeeld.nl:587. Leeg = geen mail.
   */
  smtpUrl: env("SMTP_URL", "").trim(),
  /** Afzender van die mail, bijv. "Dialoop <meldingen@voorbeeld.nl>". */
  mailFrom: env("MAIL_FROM", "").trim(),
  /**
   * Chromium voor momentopnamen van webpagina-dia's. Leeg = /usr/bin/chromium als die er is
   * (zit in het Docker-image).
   */
  chromiumPath: env("CHROMIUM_PATH", "").trim(),
  /** Hoe lang een koppelcode op de tv geldig is. */
  pairingCodeTtlMinutes: Number(env("PAIRING_CODE_TTL_MINUTES", "15")),
};

export const paths = {
  media: () => path.join(config.dataDir, "media"),
  screenshots: () => path.join(config.dataDir, "screenshots"),
  clips: () => path.join(config.dataDir, "clips"),
  previews: () => path.join(config.dataDir, "previews"),
  /** Backups die automatisch gemaakt zijn vlak voordat een organisatie werd verwijderd. */
  deletedOrgs: () => path.join(config.dataDir, "verwijderde-organisaties"),
  /** Map met de spelersoftware (player/ in de repo), die de server aanbiedt via /install. */
  /** Map met de handleiding (docs/handleiding in de repo), getoond op /handleiding. */
  handleiding: () => path.resolve(process.env.HANDLEIDING_DIR ?? path.join(process.cwd(), "..", "docs", "handleiding")),
  /** Map met de APK van de Android-speler (android/dist in de repo), aangeboden via /apk. */
  androidApk: () => path.resolve(process.env.ANDROID_APK_DIR ?? path.join(process.cwd(), "..", "android", "dist")),
  player: () => path.resolve(process.env.PLAYER_DIR ?? path.join(process.cwd(), "..", "player")),
};
