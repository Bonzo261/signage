import { execFileSync } from "node:child_process";
import http from "node:http";
import type { AddressInfo } from "node:net";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "../src/db.js";
import { clearNewsCache, isBlockedAddress, itemTime, loadNews, parseFeed, plainText, safeGet } from "../src/news.js";
import { queueFeedRefresh, renderNext } from "../src/worker.js";
import { post, setupTestApp, signup } from "./helpers.js";

const T0 = Date.now();
const RSS = (titles: string[]) => `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/"><channel>
<title>Test &amp; Nieuws</title><link>https://example.nl</link>
${titles
  .map(
    (t, i) => `<item><title><![CDATA[${t}]]></title><link>https://example.nl/${i}</link>
<pubDate>${new Date(T0 - i * 3600_000).toUTCString()}</pubDate>
<description>&lt;p&gt;Samenvatting van &lt;b&gt;bericht&lt;/b&gt; ${i}&lt;/p&gt;</description>
<enclosure url="/foto.jpg" length="0" type="image/jpeg"/></item>`,
  )
  .join("\n")}
</channel></rss>`;

describe("feed lezen", () => {
  it("leest RSS met CDATA, escaped HTML en een foto", () => {
    const feed = parseFeed(RSS(["Eerste bericht", "Tweede – bericht"]));
    expect(feed.title).toBe("Test & Nieuws");
    expect(feed.items).toHaveLength(2);
    expect(feed.items[0]).toMatchObject({ title: "Eerste bericht", link: "https://example.nl/0", summary: "Samenvatting van bericht 0", imageUrl: "/foto.jpg" });
    expect(feed.items[1]!.title).toBe("Tweede – bericht");
    expect(feed.items[0]!.date).toBeInstanceOf(Date);
  });

  it("leest Atom", () => {
    const feed = parseFeed(`<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title type="text">Blog</title>
      <entry><title type="html">Hallo &amp;amp; welkom</title><link rel="alternate" href="https://b.nl/1"/><updated>2026-12-18T10:00:00Z</updated>
      <summary>Kort</summary><media:thumbnail url="https://b.nl/t.jpg"/></entry></feed>`);
    expect(feed.title).toBe("Blog");
    expect(feed.items[0]).toMatchObject({ title: "Hallo & welkom", link: "https://b.nl/1", summary: "Kort", imageUrl: "https://b.nl/t.jpg" });
  });

  it("weigert iets dat geen feed is", () => {
    expect(() => parseFeed("<html><body>Hoi</body></html>")).toThrow(/geen RSS/);
  });

  it("maakt van HTML platte tekst", () => {
    expect(plainText("<![CDATA[<p>A &amp; B<br>C</p>]]>")).toBe("A & B C");
    expect(plainText("caf&#233; &euro;5 &#x2019;")).toBe("café €5 ’");
  });

  it("toont de tijd van vandaag, 'gisteren' of de datum", () => {
    const now = new Date("2026-12-18T15:00:00Z");
    expect(itemTime(new Date("2026-12-18T13:05:00Z"), now, "Europe/Amsterdam")).toBe("14:05");
    expect(itemTime(new Date("2026-12-17T10:00:00Z"), now, "Europe/Amsterdam")).toBe("gisteren");
    expect(itemTime(new Date("2026-12-02T10:00:00Z"), now, "Europe/Amsterdam")).toBe("2 dec");
    expect(itemTime(null, now)).toBe("");
  });

  it("weigert interne adressen", async () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "192.168.1.10", "172.20.0.5", "169.254.169.254", "::1", "fd00::1", "::ffff:127.0.0.1", "0.0.0.0"]) {
      expect(isBlockedAddress(ip), ip).toBe(true);
    }
    for (const ip of ["93.184.216.34", "2606:4700::1111"]) expect(isBlockedAddress(ip), ip).toBe(false);
    await expect(safeGet("http://127.0.0.1:1/feed", 1000)).rejects.toThrow(/niet toegestaan/);
    await expect(safeGet("http://localhost:1/feed", 1000)).rejects.toThrow(/intern adres/);
    await expect(safeGet("file:///etc/passwd", 1000)).rejects.toThrow(/http/);
  });
});

describe("nieuwsdia", () => {
  let db: Db;
  let app: FastifyInstance;
  let server: http.Server;
  let base = "";
  let titles = ["Zwembad gaat vroeger open", "Nieuwe lesroosters bekend", "Diplomazwemmen op zaterdag"];
  let failing = false;
  const jpg = execFileSync("ffmpeg", ["-loglevel", "error", "-f", "lavfi", "-i", "color=c=0x3399cc:s=640x360", "-frames:v", "1", "-f", "image2pipe", "-c:v", "mjpeg", "-"]);

  beforeAll(async () => {
    process.env.FEED_ALLOW_PRIVATE = "true";
    ({ db, app } = await setupTestApp());
    server = http.createServer((req, res) => {
      if (failing) return res.writeHead(500).end();
      if (req.url === "/foto.jpg") return res.writeHead(200, { "content-type": "image/jpeg" }).end(jpg);
      if (req.url === "/oud") return res.writeHead(301, { location: "/rss" }).end();
      res.writeHead(200, { "content-type": "application/rss+xml" }).end(RSS(titles));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    delete process.env.FEED_ALLOW_PRIVATE;
    server.close();
    await app.close();
    await db.end();
  });

  it("haalt nieuws op, met foto bij 'uitgelicht', ook na een doorverwijzing", async () => {
    clearNewsCache();
    const news = await loadNews({ feed_url: `${base}/oud`, layout: "uitgelicht", count: "2" });
    expect(news.source).toBe("Test & Nieuws");
    expect(news.items.map((i) => i.title)).toEqual(titles.slice(0, 2));
    expect(news.items[0]!.summary).toBe("Samenvatting van bericht 0");
    expect(news.items[1]!.summary).toBe("");
    expect(news.image).toMatch(/^data:image\/jpeg;base64,/);
  });

  it("maakt de dia, ververst hem en houdt de vorige versie als de feed niet werkt", async () => {
    clearNewsCache();
    const cookie = await signup(app, "Nieuws", "nieuws@test.nl");
    const { rows: pres } = await db.query("SELECT p.id, p.org_id FROM presentations p JOIN organizations o ON o.id = p.org_id WHERE o.name = 'Nieuws'");
    const { id: presId, org_id: orgId } = pres[0];

    const created = await post(app, cookie, `/presentations/${presId}/slides`, { template: "nieuws", label: "Nieuws" });
    const slideId = /\/slides\/([0-9a-f-]+)/.exec(String(created.headers.location))![1]!;
    const editor = await app.inject({ method: "GET", url: `/slides/${slideId}`, headers: { cookie } });
    expect(editor.body).toContain('value="https://www.nu.nl/rss/Algemeen"');

    // Voorbeeld in de editor toont het nieuws zonder op te slaan.
    const live = await post(app, cookie, `/slides/${slideId}/live-preview.png`, { f_feed_url: `${base}/rss`, f_title: "Nieuws" });
    expect(live.statusCode).toBe(200);
    expect(live.headers["content-type"]).toBe("image/png");

    await post(app, cookie, `/slides/${slideId}`, { label: "Nieuws", f_feed_url: `${base}/rss`, f_title: "Nieuws", f_refresh: "15", enabled: "1", duration_s: "3" });
    while (await renderNext(db, orgId));
    const first = (await db.query("SELECT * FROM slides WHERE id = $1", [slideId])).rows[0];
    expect(first.render_status).toBe("done");
    expect(first.clip_sha).toBeTruthy();
    expect(first.data_refreshed_at).toBeTruthy();

    // Nog niet aan de beurt om te verversen.
    expect(await queueFeedRefresh(db, orgId)).toBe(0);

    // Zelfde nieuws: wel opgehaald, maar geen nieuwe clip.
    const age = () => db.query("UPDATE slides SET data_refreshed_at = now() - interval '20 minutes' WHERE id = $1", [slideId]);
    await age();
    clearNewsCache();
    expect(await queueFeedRefresh(db, orgId)).toBe(1);
    while (await renderNext(db, orgId));
    expect((await db.query("SELECT clip_sha FROM slides WHERE id = $1", [slideId])).rows[0].clip_sha).toBe(first.clip_sha);

    // Nieuw bericht: nieuwe clip.
    titles = ["Extra zwemles in de kerstvakantie", ...titles];
    await age();
    clearNewsCache();
    await queueFeedRefresh(db, orgId);
    while (await renderNext(db, orgId));
    const second = (await db.query("SELECT * FROM slides WHERE id = $1", [slideId])).rows[0];
    expect(second.clip_sha).not.toBe(first.clip_sha);
    expect(second.render_error).toBeNull();

    // Feed stuk: vorige versie blijft, met een melding.
    failing = true;
    await age();
    clearNewsCache();
    await queueFeedRefresh(db, orgId);
    while (await renderNext(db, orgId));
    const third = (await db.query("SELECT * FROM slides WHERE id = $1", [slideId])).rows[0];
    expect(third.render_status).toBe("done");
    expect(third.clip_sha).toBe(second.clip_sha);
    expect(third.render_error).toMatch(/Nieuws ophalen mislukt.*vorige versie/);
    const list = await app.inject({ method: "GET", url: `/presentations/${presId}`, headers: { cookie } });
    expect(list.body).toContain("Nieuws ophalen mislukt");
    failing = false;

    // Uitgezette nieuwsdia's worden niet ververst.
    await db.query("UPDATE slides SET enabled = false WHERE id = $1", [slideId]);
    await age();
    expect(await queueFeedRefresh(db, orgId)).toBe(0);
  });
});
