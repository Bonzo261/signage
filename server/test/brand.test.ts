import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "../src/db.js";
import { setupTestApp, signup } from "./helpers.js";

let db: Db;
let app: FastifyInstance;

beforeAll(async () => {
  ({ db, app } = await setupTestApp());
});
afterAll(async () => {
  await app.close();
  await db.end();
});

describe("Dialoop-huisstijl van de beheeromgeving", () => {
  it("serveert favicon, app-icoon en lettertypen zonder in te loggen", async () => {
    const svg = await app.inject({ method: "GET", url: "/favicon.svg" });
    expect(svg.statusCode).toBe(200);
    expect(svg.headers["content-type"]).toContain("image/svg+xml");
    for (const url of ["/favicon.ico", "/apple-touch-icon.png"]) {
      const res = await app.inject({ method: "GET", url });
      expect(res.statusCode).toBe(200);
      expect(res.rawPayload.subarray(1, 4).toString()).toBe("PNG");
    }
    const font = await app.inject({ method: "GET", url: "/assets/fonts/space-grotesk-700.woff2" });
    expect(font.statusCode).toBe(200);
    expect(font.rawPayload.subarray(0, 4).toString()).toBe("wOF2");
    expect((await app.inject({ method: "GET", url: "/assets/fonts/../../package.json" })).statusCode).toBe(404);
  });

  it("toont naam, logo en favicon op de inlogpagina", async () => {
    const res = await app.inject({ method: "GET", url: "/login" });
    expect(res.body).toContain("<title>Inloggen · Dialoop</title>");
    expect(res.body).toContain('rel="icon" href="/favicon.svg"');
    expect(res.body).toContain('class="login-mark"');
  });

  it("markeert het actieve menu-onderdeel", async () => {
    const cookie = await signup(app, "Zwemschool Huisstijl", "huisstijl@test.nl");
    const res = await app.inject({ method: "GET", url: "/media", headers: { cookie } });
    expect(res.body).toContain('<a href="/media" aria-current="page">Media</a>');
    expect(res.body).toContain('<a href="/presentations">Presentaties</a>');
  });
});
