/**
 * Instellingen van het platform die de platformbeheerder in de browser invult (Platform >
 * Instellingen): contactgegevens en prijs op de homepage, en de mailserver voor meldingen.
 * Ze staan in platform_settings. Wat daar niet is ingevuld, valt terug op de omgevingsvariabelen
 * (CONTACT_EMAIL, SMTP_URL, MAIL_FROM), zodat bestaande installaties gewoon blijven werken.
 */
import { config } from "./config.js";
import type { Db } from "./db.js";

export type ContactSettings = { email: string; phone: string; address: string };
export type PriceSettings = { amount: string; note: string; points: string[] };
export type SmtpSecurity = "ssl" | "starttls" | "none";
export type MailSettings = { host: string; port: number; security: SmtpSecurity; user: string; pass: string; from: string };

/** App bij Meta waarmee organisaties hun Instagram-account met één knop koppelen. */
export type InstagramSettings = { appId: string; appSecret: string };

export const PRICE_DEFAULTS: PriceSettings = {
  amount: "Prijs op aanvraag",
  note: "Een prijs op maat voor het aantal schermen dat je hebt.",
  points: ["Onbeperkt dia's en presentaties", "Onbeperkt gebruikers", "Automatische updates voor server en speler"],
};

export const DEFAULT_PORT: Record<SmtpSecurity, number> = { ssl: 465, starttls: 587, none: 25 };

async function read<T>(db: Db, key: string): Promise<Partial<T>> {
  const { rows } = await db.query("SELECT value FROM platform_settings WHERE key = $1", [key]);
  const value = rows[0]?.value;
  return value && typeof value === "object" ? (value as Partial<T>) : {};
}

export async function saveSetting(db: Db, key: "contact" | "price" | "mail" | "instagram", value: object): Promise<void> {
  await db.query(
    `INSERT INTO platform_settings (key, value) VALUES ($1, $2::jsonb)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [key, JSON.stringify(value)],
  );
}

/** Contactgegevens zoals ingevuld; het e-mailadres valt terug op CONTACT_EMAIL. */
export async function contactSettings(db: Db): Promise<ContactSettings> {
  const s = await read<ContactSettings>(db, "contact");
  return { email: s.email || config.contactEmail, phone: s.phone ?? "", address: s.address ?? "" };
}

export async function priceSettings(db: Db): Promise<PriceSettings> {
  const s = await read<PriceSettings>(db, "price");
  return {
    amount: s.amount || PRICE_DEFAULTS.amount,
    note: s.note ?? PRICE_DEFAULTS.note,
    points: Array.isArray(s.points) ? s.points : PRICE_DEFAULTS.points,
  };
}

/** De Meta-app zoals ingevuld in het platform, of null als die er (nog) niet is. */
export async function instagramSettings(db: Db): Promise<InstagramSettings | null> {
  const s = await read<InstagramSettings>(db, "instagram");
  return s.appId && s.appSecret ? { appId: s.appId, appSecret: s.appSecret } : null;
}

/** De mailserver zoals ingevuld in het platform, of null als daar niets staat. */
export async function storedMailSettings(db: Db): Promise<MailSettings | null> {
  const s = await read<MailSettings>(db, "mail");
  if (!s.host) return null;
  const security: SmtpSecurity = s.security === "ssl" || s.security === "none" ? s.security : "starttls";
  return { host: s.host, port: Number(s.port) || DEFAULT_PORT[security], security, user: s.user ?? "", pass: s.pass ?? "", from: s.from ?? "" };
}

/**
 * Wat nodemailer nodig heeft: een transport (URL of opties) en de afzender. Eerst wat in het
 * platform is ingevuld, anders SMTP_URL en MAIL_FROM. null = geen mailserver.
 */
export async function mailTransport(db: Db): Promise<{ transport: string | object; from: string; source: "platform" | "env" } | null> {
  const s = await storedMailSettings(db);
  if (s) {
    return {
      transport: {
        host: s.host,
        port: s.port,
        secure: s.security === "ssl",
        requireTLS: s.security === "starttls",
        ignoreTLS: s.security === "none",
        auth: s.user ? { user: s.user, pass: s.pass } : undefined,
      },
      from: s.from || s.user,
      source: "platform",
    };
  }
  if (config.smtpUrl) return { transport: config.smtpUrl, from: config.mailFrom, source: "env" };
  return null;
}
