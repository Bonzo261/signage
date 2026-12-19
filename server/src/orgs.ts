import type { Db } from "./db.js";
import { hashPassword } from "./auth.js";
import { DEFAULT_BRANCH, applyBranch, getBranch } from "./branches.js";

export async function createOrganization(
  db: Db,
  input: { orgName: string; userName: string; email: string; password: string; /** Bestaand account met dit e-mailadres als beheerder koppelen. */ linkExisting?: boolean;
    /** Startsjabloon (branche); onbekend of leeg = Algemeen. */ branch?: string;
  },
): Promise<{ orgId: string; userId: string; presentationId: string; linked: boolean }> {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const org = await client.query("INSERT INTO organizations (name) VALUES ($1) RETURNING id", [input.orgName]);
    const orgId: string = org.rows[0].id;
    const existing = input.linkExisting ? await client.query("SELECT id FROM users WHERE email = lower($1)", [input.email]) : null;
    const user = existing?.rowCount
      ? existing
      : await client.query("INSERT INTO users (email, name, password_hash) VALUES (lower($1), $2, $3) RETURNING id", [
          input.email,
          input.userName,
          await hashPassword(input.password),
        ]);
    await client.query("INSERT INTO memberships (user_id, org_id, role) VALUES ($1, $2, 'admin')", [user.rows[0].id, orgId]);
    const branch = getBranch(input.branch) ?? getBranch(DEFAULT_BRANCH)!;
    const presentationId = await applyBranch(client, orgId, branch, { orgName: input.orgName, brand: true });
    await client.query("COMMIT");
    return { orgId, userId: user.rows[0].id, presentationId, linked: !!existing?.rowCount };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}
