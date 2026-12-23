import crypto from "node:crypto";

// Geen 0/O, 1/I/L, zodat de code op een tv-scherm niet verkeerd wordt overgetypt.
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

export function generatePairingCode(length = 6): string {
  const bytes = crypto.randomBytes(length);
  let code = "";
  for (const b of bytes) code += ALPHABET[b % ALPHABET.length];
  return code;
}

/** Pincode voor het instellingenscherm van een speler: vier cijfers, want je typt hem met een afstandsbediening. */
export function generateSettingsPin(): string {
  return String(crypto.randomInt(10_000)).padStart(4, "0");
}

/** Maakt invoer van de beheerder gelijk aan het formaat op de tv (hoofdletters, zonder spaties of streepjes). */
export function normalizePairingCode(input: string): string {
  return input.toUpperCase().replace(/[^A-Z0-9]/g, "");
}
