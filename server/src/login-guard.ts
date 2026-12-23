import { clientKey } from "./client-ip.js";

const MINUTE = 60_000;

/** Hoeveel mislukte pogingen er mogen binnen een periode, die begint bij de eerste mislukte poging. */
export const LOGIN_LIMITS = {
  /** Eén bezoeker op één account: iemand die zijn wachtwoord niet meer weet, of raadt. */
  visitor: { max: 10, windowMs: 15 * MINUTE },
  /** Eén adres op alle accounts samen. Ruim, want op een school zit iedereen achter hetzelfde adres. */
  address: { max: 50, windowMs: 15 * MINUTE },
  /** Eén account vanaf alle adressen samen, tegen raden vanaf veel computers tegelijk. */
  account: { max: 50, windowMs: 60 * MINUTE },
};

type Counter = { count: number; reset: number };

/**
 * Rem op het raden van wachtwoorden. Een poging telt al mee voordat het wachtwoord is gecontroleerd, zodat
 * veel pogingen tegelijk er niet langs komen; na een goed wachtwoord gaat hij er weer af.
 * De tellers staan in het geheugen (er draait één serverproces) en beginnen na een herstart opnieuw.
 */
export class LoginGuard {
  private counters = new Map<string, Counter>();
  private lastSweep = 0;

  constructor(private now: () => number = Date.now) {}

  private rules(account: string, ip: string) {
    const visitor = clientKey(ip);
    return [
      { key: `v|${account}|${visitor}`, ...LOGIN_LIMITS.visitor },
      { key: `i|${visitor}`, ...LOGIN_LIMITS.address },
      { key: `a|${account}`, ...LOGIN_LIMITS.account },
    ];
  }

  /** Telt een poging. Geeft 0 als hij door mag, en anders hoeveel seconden iemand nog moet wachten. */
  attempt(account: string, ip: string): number {
    const now = this.now();
    this.sweep(now);
    const rules = this.rules(account, ip);
    const wait = Math.max(
      0,
      ...rules.map((r) => {
        const c = this.counters.get(r.key);
        return c && c.reset > now && c.count >= r.max ? c.reset - now : 0;
      }),
    );
    // Een geweigerde poging telt niet mee: doorgaan met proberen maakt het wachten niet langer.
    if (wait) return Math.ceil(wait / 1000);
    for (const r of rules) {
      const c = this.counters.get(r.key);
      if (c && c.reset > now) c.count++;
      else this.counters.set(r.key, { count: 1, reset: now + r.windowMs });
    }
    return 0;
  }

  /** Het wachtwoord klopte. Het adres houdt zijn eerdere missers, anders wist een eigen account de teller. */
  success(account: string, ip: string): void {
    const [visitor, address, all] = this.rules(account, ip);
    this.counters.delete(visitor.key);
    this.counters.delete(all.key);
    const c = this.counters.get(address.key);
    if (c && c.count > 0) c.count--;
  }

  /** Nieuw wachtwoord gekozen via de mail: dit account mag meteen weer inloggen. */
  clear(account: string): void {
    for (const key of this.counters.keys()) {
      if (key === `a|${account}` || key.startsWith(`v|${account}|`)) this.counters.delete(key);
    }
  }

  private sweep(now: number): void {
    if (now - this.lastSweep < MINUTE) return;
    this.lastSweep = now;
    for (const [key, c] of this.counters) if (c.reset <= now) this.counters.delete(key);
  }
}

/** "1 minuut" of "14 minuten", voor in een melding. */
export function waitText(seconds: number): string {
  const minutes = Math.ceil(seconds / 60);
  return minutes === 1 ? "1 minuut" : `${minutes} minuten`;
}
