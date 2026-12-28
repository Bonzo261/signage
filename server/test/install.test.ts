import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "../src/db.js";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { codeVersion } from "../src/player-package.js";
import { setupTestApp } from "./helpers.js";

let db: Db;
let app: FastifyInstance;

beforeAll(async () => {
  ({ db, app } = await setupTestApp());
});
afterAll(async () => {
  await app.close();
  await db.end();
});

describe("speler installeren vanaf de server", () => {
  it("geeft een installatiescript met het adres van deze server, zonder in te loggen", async () => {
    const res = await app.inject({ method: "GET", url: "/install", headers: { host: "signage.voorbeeld.nl", "x-forwarded-proto": "https" } });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('SERVER="https://signage.voorbeeld.nl"');
    expect(res.body).toContain('curl -fsSL "$SERVER/install/player.tar.gz"');
    // Het script moet geldige bash zijn.
    execFileSync("bash", ["-n"], { input: res.body });
  });

  it("gebruikt PUBLIC_URL als die is ingesteld (achter een proxy zonder X-Forwarded-Proto)", async () => {
    const { config } = await import("../src/config.js");
    config.publicUrl = "https://signage.voorbeeld.nl";
    try {
      const res = await app.inject({ method: "GET", url: "/install", headers: { host: "127.0.0.1:3080" } });
      expect(res.body).toContain('SERVER="https://signage.voorbeeld.nl"');
    } finally {
      config.publicUrl = "";
    }
  });

  it("geeft een eigen script voor een Smart Clock met Alpine", async () => {
    const res = await app.inject({ method: "GET", url: "/install/klok", headers: { host: "signage.voorbeeld.nl", "x-forwarded-proto": "https" } });
    expect(res.body).toContain('SERVER="https://signage.voorbeeld.nl"');
    execFileSync("sh", ["-n"], { input: res.body });
    expect((await app.inject({ method: "GET", url: "/install/klok", headers: { host: "x.nl;rm -rf /" } })).statusCode).toBe(400);
  });

  it("geeft een script dat een Smart Clock vanaf een Linux-pc ombouwt", async () => {
    const res = await app.inject({ method: "GET", url: "/install/smart-clock", headers: { host: "signage.voorbeeld.nl", "x-forwarded-proto": "https" } });
    expect(res.body).toContain('SERVER="https://signage.voorbeeld.nl"');
    execFileSync("bash", ["-n"], { input: res.body });
    expect((await app.inject({ method: "GET", url: "/install/smart-clock", headers: { host: "x.nl;rm -rf /" } })).statusCode).toBe(400);
  });

  it("weigert een vreemd host-adres (komt in een shellscript)", async () => {
    const res = await app.inject({ method: "GET", url: "/install", headers: { host: "x.nl;rm -rf /" } });
    expect(res.statusCode).toBe(400);
  });

  it("levert de spelersoftware als tar.gz, zonder tests", async () => {
    const res = await app.inject({ method: "GET", url: "/install/player.tar.gz" });
    expect(res.statusCode).toBe(200);
    const list = execFileSync("tar", ["-tz"], { input: res.rawPayload }).toString().split("\n");
    expect(list).toContain("install.sh");
    expect(list).toContain("rollback.sh");
    expect(list).toContain("signage_player/agent.py");
    expect(list).toContain("signage_player/setup_web.py");
    expect(list).toContain("systemd/signage-player.service");
    expect(list).toContain("wifi/dialoop-wifi");
    expect(list).toContain("clock/install.sh");
    expect(list).toContain("clock/start.sh");
    expect(list).toContain("clock/ombouwen.sh");
    expect(list.some((f) => f.startsWith("tests"))).toBe(false);
    expect(list.some((f) => f.includes("__pycache__"))).toBe(false);
  });

  it("server en speler berekenen dezelfde versie van de spelersoftware", async () => {
    const dir = path.resolve("..", "player");
    const fromPython = execFileSync("python3", ["-c", "import sys; from signage_player.update import code_version; from pathlib import Path; print(code_version(Path(sys.argv[1])))", dir], {
      cwd: dir,
    })
      .toString()
      .trim();
    expect(codeVersion(dir)).toBe(fromPython);
    const res = await app.inject({ method: "GET", url: "/install/player.tar.gz" });
    expect(res.headers["x-player-version"]).toBe(fromPython);
  });

  it("biedt de APK van de Android-speler aan op /apk, zonder in te loggen", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "apk-"));
    const old = process.env.ANDROID_APK_DIR;
    process.env.ANDROID_APK_DIR = dir;
    try {
      let res = await app.inject({ method: "GET", url: "/apk" });
      expect(res.statusCode).toBe(404);
      expect(res.body).toContain("Android-speler");

      await writeFile(path.join(dir, "README.md"), "geen apk");
      await writeFile(path.join(dir, "dialoop-speler-0.5.0.apk"), "PK-nep-apk");
      for (const url of ["/apk", "/install/android.apk"]) {
        res = await app.inject({ method: "GET", url });
        expect(res.statusCode).toBe(200);
        expect(res.headers["content-type"]).toBe("application/vnd.android.package-archive");
        expect(res.headers["content-disposition"]).toBe('attachment; filename="dialoop-speler-0.5.0.apk"');
        expect(res.headers["x-apk-version"]).toBe("0.5.0");
        expect(res.body).toBe("PK-nep-apk");
      }
      res = await app.inject({ method: "GET", url: "/apk/versie" });
      const sha256 = createHash("sha256").update("PK-nep-apk").digest("hex");
      expect(res.json()).toEqual({ version: "0.5.0", versionCode: null, size: 10, sha256, url: "/apk" });

      // Met de versiecode uit de bouw, zodat de app weet of deze APK nieuwer is.
      await writeFile(path.join(dir, "dialoop-speler-0.5.0.json"), '{"versionCode": 57}');
      res = await app.inject({ method: "GET", url: "/apk/versie" });
      expect(res.json()).toEqual({ version: "0.5.0", versionCode: 57, size: 10, sha256, url: "/apk" });
    } finally {
      if (old === undefined) delete process.env.ANDROID_APK_DIR;
      else process.env.ANDROID_APK_DIR = old;
      await rm(dir, { recursive: true, force: true });
    }
  });
});
