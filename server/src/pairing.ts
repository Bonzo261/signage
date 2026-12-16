import crypto from "node:crypto";

// Geen 0/O, 1/I/L, zodat de code op een tv-scherm niet verkeerd wordt overgetypt.
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

export function generatePairingCode(length = 6): string {
  const bytes = crypto.randomBytes(length);
  let code = "";
  for (const b of bytes) code += ALPHABET[b % ALPHABET.length];
  return code;
}

/** Maakt invoer van de beheerder gelijk aan het formaat op de tv (hoofdletters, zonder spaties of streepjes). */
export function normalizePairingCode(input: string): string {
  return input.toUpperCase().replace(/[^A-Z0-9]/g, "");
}
