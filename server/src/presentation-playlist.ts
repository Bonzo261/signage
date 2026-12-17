import type { Db } from "./db.js";
import { activeSlides, localNow, type PlaylistSlide } from "./playlist.js";

export type PlaylistRow = PlaylistSlide & { label: string; clip_sha: string | null; clip_duration_ms: number | null };

/**
 * De dia's die een presentatie nu toont. Staat er een spoedmelding aan, dan alleen die dia
 * (ook als hij normaal uit staat of buiten zijn planning valt), zolang er een clip van is.
 */
export async function currentPlaylist(
  db: Db,
  presentationId: string,
  orgId: string,
  timezone: string,
): Promise<{ slides: PlaylistRow[]; urgent: { label: string; until: Date | null } | null }> {
  const { rows } = await db.query(
    `SELECT s.id, s.label, s.position, s.enabled, s.show_from, s.show_until, s.show_days, s.show_time_from, s.show_time_until,
            s.clip_sha, s.clip_duration_ms, (s.id = p.urgent_slide_id AND (p.urgent_until IS NULL OR p.urgent_until > now())) AS urgent,
            p.urgent_until
       FROM slides s JOIN presentations p ON p.id = s.presentation_id
      WHERE s.presentation_id = $1 AND s.org_id = $2`,
    [presentationId, orgId],
  );
  const urgent = (rows as Array<PlaylistRow & { urgent: boolean; urgent_until: Date | null }>).find((r) => r.urgent && r.clip_sha);
  if (urgent) return { slides: [urgent], urgent: { label: urgent.label, until: urgent.urgent_until } };
  return { slides: activeSlides(rows as PlaylistRow[], localNow(timezone)), urgent: null };
}
