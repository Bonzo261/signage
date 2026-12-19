/**
 * Uitgaande mail: de melding dat een scherm offline is, en facturen. De mailserver stel je in bij
 * Platformbeheer > Instellingen; staat daar niets, dan SMTP_URL en MAIL_FROM. Zonder mailserver wordt
 * er niets verstuurd.
 */
import nodemailer from "nodemailer";
import { config } from "./config.js";
import type { Db } from "./db.js";
import { mailTransport } from "./settings.js";

export const mailConfigured = async (db: Db) => config.smtpUrl === "test" || Boolean(await mailTransport(db));

/** Voor de tests: mail niet versturen maar hier bewaren. */
export const sentMail: Array<{ to: string[]; subject: string; text: string; attachments: string[] }> = [];

export type MailExtras = {
  attachments?: Array<{ filename: string; content: Buffer; contentType: string }>;
  replyTo?: string;
};

export async function sendMail(db: Db, to: string[], subject: string, text: string, extras: MailExtras = {}): Promise<void> {
  if (!to.length) return;
  if (config.smtpUrl === "test") {
    sentMail.push({ to, subject, text, attachments: (extras.attachments ?? []).map((a) => a.filename) });
    return;
  }
  const mail = await mailTransport(db);
  if (!mail) throw new Error("Er is geen mailserver ingesteld (Platformbeheer > Instellingen).");
  // Elke keer een nieuw transport: zo geldt een gewijzigde instelling meteen, ook in de worker.
  const transport = nodemailer.createTransport(mail.transport as Parameters<typeof nodemailer.createTransport>[0]);
  try {
    await transport.sendMail({ from: mail.from || undefined, to: to.join(", "), subject, text, attachments: extras.attachments, replyTo: extras.replyTo });
  } finally {
    transport.close();
  }
}

/** E-mailadressen uit een komma- of regelgescheiden lijst; ongeldige vallen weg. */
export function parseEmails(text: string): string[] {
  return [
    ...new Set(
      text
        .split(/[\s,;]+/)
        .map((e) => e.trim().toLowerCase())
        .filter((e) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)),
    ),
  ].slice(0, 10);
}
