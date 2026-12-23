import fs from "node:fs/promises";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { paths } from "../src/config.js";
import type { Db } from "../src/db.js";
import { mediaPath } from "../src/storage.js";
import { multipart, post, setupTestApp, signup } from "./helpers.js";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=", "base64");

let db: Db;
let app: FastifyInstance;
let beheer: string;
let weg: string;
let blijft: string;
let wegId: string;
let blijftId: string;

const orgId = async (name: string) => (await db.query("SELECT id FROM organizations WHERE name = $1", [name])).rows[0].id as string;

beforeAll(async () => {
  ({ db, app } = await setupTestApp());
  beheer = await signup(app, "Platform", "platform@beheer.nl");
  weg = await signup(app, "Oude Friettent", "frites@weg.nl");
  blijft = await signup(app, "Zwemschool Blijft", "zwem@blijft.nl");
  wegId = await orgId("Oude Friettent");
  blijftId = await orgId("Zwemschool Blijft");
  // Een redacteur die ook bij de zwemschool hoort, moet blijven bestaan.
  await post(app, beheer, `/platform/orgs/${wegId}/users`, { name: "Redacteur", email: "zwem@blijft.nl", role: "editor" });
  const up = multipart({ field: "file", filename: "logo.png", type: "image/png", data: PNG });
  await app.inject({ method: "POST", url: "/media", headers: { cookie: weg, ...up.headers }, payload: up.payload });
  await db.query("INSERT INTO players (org_id, secret_hash, name) VALUES ($1, md5(random()::text), 'Tv')", [wegId]);
});
afterAll(async () => {
  await app.close();
  await db.end();
});

describe("organisatie verwijderen", () => {
  it("is alleen voor de platformbeheerder", async () => {
    const page = await app.inject({ method: "GET", url: `/platform/orgs/${wegId}/verwijderen`, headers: { cookie: blijft } });
    expect(page.statusCode).toBe(404);
    const res = await post(app, blijft, `/platform/orgs/${wegId}/verwijderen`, { name: "Oude Friettent" });
    expect(res.statusCode).toBe(404);
    expect((await db.query("SELECT 1 FROM organizations WHERE id = $1", [wegId])).rowCount).toBe(1);
  });

  it("toont wat er verdwijnt en vraagt de naam", async () => {
    const list = await app.inject({ method: "GET", url: "/platform", headers: { cookie: beheer } });
    expect(list.body).toContain(`/platform/orgs/${wegId}/verwijderen`);
    const page = await app.inject({ method: "GET", url: `/platform/orgs/${wegId}/verwijderen`, headers: { cookie: beheer } });
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain("Oude Friettent verwijderen");
    expect(page.body).toContain("1 mediabestanden");
    expect(page.body).toContain("Definitief verwijderen");
  });

  it("verwijdert niets als de naam niet klopt", async () => {
    const res = await post(app, beheer, `/platform/orgs/${wegId}/verwijderen`, { name: "oude friet" });
    expect(res.statusCode).toBe(303);
    expect(decodeURIComponent(res.headers.location as string)).toContain("De naam klopt niet");
    expect((await db.query("SELECT 1 FROM organizations WHERE id = $1", [wegId])).rowCount).toBe(1);
  });

  it("verwijdert de organisatie, maakt eerst een backup en ruimt bestanden en losse gebruikers op", async () => {
    const stored = (await db.query("SELECT stored_name FROM media WHERE org_id = $1", [wegId])).rows[0].stored_name;
    await expect(fs.stat(mediaPath(stored))).resolves.toBeTruthy();

    const res = await post(app, beheer, `/platform/orgs/${wegId}/verwijderen`, { name: " Oude Friettent " });
    expect(res.statusCode).toBe(303);
    expect(decodeURIComponent(res.headers.location as string)).toContain("Oude Friettent is verwijderd, met 1 gebruiker");

    expect((await db.query("SELECT 1 FROM organizations WHERE id = $1", [wegId])).rowCount).toBe(0);
    for (const t of ["presentations", "slides", "media", "players", "memberships"])
      expect((await db.query(`SELECT 1 FROM ${t} WHERE org_id = $1`, [wegId])).rowCount, t).toBe(0);
    await expect(fs.stat(mediaPath(stored))).rejects.toThrow();
    // De eigenaar hoorde nergens anders bij en is weg; de redacteur van de zwemschool en de platformbeheerder blijven.
    expect((await db.query("SELECT 1 FROM users WHERE email = 'frites@weg.nl'")).rowCount).toBe(0);
    expect((await db.query("SELECT 1 FROM users WHERE email = 'zwem@blijft.nl'")).rowCount).toBe(1);
    expect((await db.query("SELECT 1 FROM users WHERE email = 'platform@beheer.nl'")).rowCount).toBe(1);
    // De andere organisatie werkt gewoon door.
    const other = await app.inject({ method: "GET", url: "/media", headers: { cookie: blijft } });
    expect(other.statusCode).toBe(200);

    const files = await fs.readdir(paths.deletedOrgs());
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/Z-oude-friettent\.tar\.gz$/);
    const list = await app.inject({ method: "GET", url: "/platform", headers: { cookie: beheer } });
    expect(list.body).toContain("Backups van verwijderde organisaties");
    const dl = await app.inject({ method: "GET", url: `/platform/verwijderd/${files[0]}`, headers: { cookie: beheer } });
    expect(dl.statusCode).toBe(200);
    expect(dl.rawPayload.subarray(0, 2)).toEqual(Buffer.from([0x1f, 0x8b]));
    // De backup is terug te zetten in een andere organisatie.
    const up = multipart({ field: "file", filename: files[0], type: "application/gzip", data: dl.rawPayload });
    await app.inject({ method: "POST", url: "/settings/backup/restore", headers: { cookie: blijft, ...up.headers }, payload: up.payload });
    expect((await db.query("SELECT 1 FROM media WHERE org_id = $1", [blijftId])).rowCount).toBe(1);
  });

  it("geeft geen bestanden buiten de backupmap", async () => {
    await fs.writeFile(path.join(paths.deletedOrgs(), "..", "geheim.tar.gz"), "x");
    const res = await app.inject({ method: "GET", url: "/platform/verwijderd/..%2Fgeheim.tar.gz", headers: { cookie: beheer } });
    expect(res.statusCode).toBe(404);
  });

  it("weigert de laatste organisatie", async () => {
    await db.query("DELETE FROM organizations WHERE id NOT IN ($1)", [blijftId]);
    const page = await app.inject({ method: "GET", url: `/platform/orgs/${blijftId}/verwijderen`, headers: { cookie: beheer } });
    expect(page.body).toContain("Dit is de enige organisatie");
    const res = await post(app, beheer, `/platform/orgs/${blijftId}/verwijderen`, { name: "Zwemschool Blijft" });
    expect(decodeURIComponent(res.headers.location as string)).toContain("enige organisatie");
    expect((await db.query("SELECT 1 FROM organizations WHERE id = $1", [blijftId])).rowCount).toBe(1);
  });
});
