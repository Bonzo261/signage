/**
 * Uitgaande mail via SMTP (SMTP_URL, MAIL_FROM). Wordt gebruikt voor de melding dat een scherm
 * offline is. Zonder SMTP_URL wordt er niets verstuurd.
 */
import nodemailer, { type Transporter } from "nodemailer";
import { config } from "./config.js";

let transport: Transporter | null = null;

export const mailConfigured = () => Boolean(config.smtpUrl);

/** Voor de tests: mail niet versturen maar hier bewaren. */
export const sentMail: Array<{ to: string[]; subject: string; text: string }> = [];

export async function sendMail(to: string[], subject: string, text: string): Promise<void> {
  if (!to.length) return;
  if (config.smtpUrl === "test") {
    sentMail.push({ to, subject, text });
    return;
  }
  if (!config.smtpUrl) throw new Error("Er is geen mailserver ingesteld (SMTP_URL).");
  transport ??= nodemailer.createTransport(config.smtpUrl);
  await transport.sendMail({ from: config.mailFrom || undefined, to: to.join(", "), subject, text });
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
