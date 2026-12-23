import dns from "node:dns/promises";
import net from "node:net";

/** Adressen waar de proxy op dezelfde machine of in het Docker-netwerk vandaan komt. */
const internal = new net.BlockList();
internal.addSubnet("127.0.0.0", 8, "ipv4");
internal.addSubnet("10.0.0.0", 8, "ipv4");
internal.addSubnet("172.16.0.0", 12, "ipv4");
internal.addSubnet("192.168.0.0", 16, "ipv4");
internal.addSubnet("169.254.0.0", 16, "ipv4");
internal.addAddress("::1", "ipv6");
internal.addSubnet("fc00::", 7, "ipv6");
internal.addSubnet("fe80::", 10, "ipv6");

/** ::ffff:1.2.3.4 is gewoon 1.2.3.4. */
const plain = (ip: string) => ip.replace(/^::ffff:(?=\d+\.)/i, "");

/**
 * Welke adressen in X-Forwarded-For zijn een proxy van onszelf? De eerste van rechts die dat niet is, is de
 * bezoeker (req.ip). Alles links daarvan kan de bezoeker zelf verzonnen hebben, dus dat telt niet mee.
 *
 * Bij Plesk staat er soms nog een Apache tussen op het openbare adres van de server zelf. Zonder dat adres
 * te kennen zou elke bezoeker hetzelfde IP-adres lijken te hebben; daarom zoeken we het op bij PUBLIC_URL.
 */
export class ProxyTrust {
  private own = new Set<string>();

  constructor(private lookup: (host: string) => Promise<{ address: string }[]> = (host) => dns.lookup(host, { all: true })) {}

  async refresh(publicUrl: string): Promise<void> {
    if (!publicUrl) return;
    try {
      this.own = new Set((await this.lookup(new URL(publicUrl).hostname)).map((a) => plain(a.address)));
    } catch {
      // Even geen DNS: de vorige adressen blijven gelden.
    }
  }

  trusts = (address: string): boolean => {
    const ip = plain(address);
    const version = net.isIP(ip);
    return version !== 0 && (internal.check(ip, version === 6 ? "ipv6" : "ipv4") || this.own.has(ip));
  };
}

/** Eén aansluiting heeft bij IPv6 een heel blok (/64) aan adressen; tel die als één bezoeker. */
export function clientKey(address: string): string {
  const ip = plain(address);
  if (net.isIP(ip) !== 6) return ip;
  const [head, tail] = ip.split("%")[0].split("::");
  const groups = head ? head.split(":") : [];
  if (tail !== undefined) {
    const end = tail ? tail.split(":") : [];
    while (groups.length + end.length < 8) groups.push("0");
    groups.push(...end);
  }
  return groups.slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(":");
}
