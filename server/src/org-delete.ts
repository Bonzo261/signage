import fs from "node:fs/promises";
import path from "node:path";
import { isPlatformAdmin } from "./auth.js";
import { paths } from "./config.js";
import type { Db } from "./db.js";
import { createOrgBackup } from "./org-backup.js";
import { mediaPath, previewPath, screenshotPath } from "./storage.js";

/** Naam van een bewaarde backup van een verwijderde organisatie: datum-tijd, dan de naam. */
export const DELETED_BACKUP_NAME = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z-[\w-]+\.tar\.gz$/;

export type DeleteResult = { backup: string; users: number; media: number };

/**
 * Verwijdert een organisatie met alles wat erbij hoort. Eerst komt er een backup (zoals bij
 * Instellingen > Backup) in DATA_DIR/verwijderde-organisaties; lukt die niet, dan wordt er niets verwijderd.
 * De database ruimt presentaties, dia's, media, spelers, menukaart en deellinks op (ON DELETE CASCADE);
 * facturen blijven staan zonder koppeling. Gebruikers die nergens anders bij horen, worden ook verwijderd,
 * want die kunnen niet meer inloggen. Platformbeheerders blijven altijd bestaan.
 */
export async function deleteOrganization(db: Db, orgId: string): Promise<DeleteResult> {
  const dir = paths.deletedOrgs();
  await fs.mkdir(dir, { recursive: true });
  const made = await createOrgBackup(db, orgId, dir);
  const stamp = new Date().toISOString().replace(/\.\d+Z$/, "Z").replace(/:/g, "-");
  const backup = `${stamp}-${made.name.replace(/-backup-\d{4}-\d{2}-\d{2}\.tar\.gz$/, "")}.tar.gz`;
  await fs.rename(made.file, path.join(dir, backup));

  const media = (await db.query("SELECT stored_name FROM media WHERE org_id = $1", [orgId])).rows.map((r) => r.stored_name as string);
  const slides = (await db.query("SELECT id FROM slides WHERE org_id = $1", [orgId])).rows.map((r) => r.id as string);
  const players = (await db.query("SELECT id FROM players WHERE org_id = $1", [orgId])).rows.map((r) => r.id as string);

  const client = await db.connect();
  let users = 0;
  try {
    await client.query("BEGIN");
    const { rows: only } = await client.query(
      `SELECT u.id, u.email FROM memberships m JOIN users u ON u.id = m.user_id
        WHERE m.org_id = $1 AND NOT EXISTS (SELECT 1 FROM memberships m2 WHERE m2.user_id = u.id AND m2.org_id <> $1)`,
      [orgId],
    );
    const orphans = only.filter((u) => !isPlatformAdmin(u.email)).map((u) => u.id);
    await client.query("DELETE FROM organizations WHERE id = $1", [orgId]);
    if (orphans.length) users = (await client.query("DELETE FROM users WHERE id = ANY($1::uuid[])", [orphans])).rowCount ?? 0;
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }

  // Bestanden pas na de commit weghalen; een bestand dat (nog) door een andere rij gebruikt wordt, blijft staan.
  const { rows: still } = await db.query("SELECT stored_name FROM media WHERE stored_name = ANY($1::text[])", [media]);
  const keep = new Set(still.map((r) => r.stored_name));
  const files = [...media.filter((m) => !keep.has(m)).map(mediaPath), ...slides.map(previewPath), ...players.map(screenshotPath)];
  await Promise.all(files.map((f) => fs.rm(f, { force: true }).catch(() => {})));
  return { backup, users, media: media.length };
}

export async function deletedOrgBackups(): Promise<Array<{ name: string; size: number }>> {
  const names = await fs.readdir(paths.deletedOrgs()).catch(() => [] as string[]);
  const list = await Promise.all(
    names.filter((n) => DELETED_BACKUP_NAME.test(n)).map(async (name) => ({ name, size: (await fs.stat(path.join(paths.deletedOrgs(), name))).size })),
  );
  return list.sort((a, b) => b.name.localeCompare(a.name));
}
