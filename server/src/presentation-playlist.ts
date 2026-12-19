import type { Db } from "./db.js";
import { activeSlides, localNow, type PlaylistSlide } from "./playlist.js";
import { hasFooter, resolveFields, templates } from "./templates.js";

export type PlaylistRow = PlaylistSlide & {
  label: string;
  clip_sha: string | null;
  clip_duration_ms: number | null;
  /** De dia heeft de balk onderin; een klok "in de balk" komt daar dan in. */
  footer: boolean;
};

type Row = PlaylistRow & { template: string; fields: Record<string, string>; slide_style: Record<string, string> | null };

function withFooter(r: Row): PlaylistRow {
  const def = templates[r.template];
  const { template: _t, fields: _f, slide_style: _s, ...rest } = r;
  return { ...rest, footer: def ? hasFooter(def, resolveFields(def, r.slide_style ?? {}, r.fields ?? {})) : false };
}

/**
 * De dia's die een presentatie nu toont. Staat er een spoedmelding aan, dan alleen die dia
 * (ook als hij normaal uit staat of buiten zijn planning valt), zolang er een clip van is.
 */
export async function currentPlaylist(
  db: Db,
  presentationId: string,
  orgId: string,
  timezone: string,
): Promise<{ slides: PlaylistRow[]; urgent: { label: string; until: Date | null } | null; orientation: string }> {
  const { rows } = await db.query(
    `SELECT s.id, s.label, s.position, s.enabled, s.show_from, s.show_until, s.show_days, s.show_time_from, s.show_time_until,
            s.clip_sha, s.clip_duration_ms, (s.id = p.urgent_slide_id AND (p.urgent_until IS NULL OR p.urgent_until > now())) AS urgent,
            p.urgent_until, p.orientation, s.template, s.fields, o.slide_style
       FROM slides s JOIN presentations p ON p.id = s.presentation_id JOIN organizations o ON o.id = s.org_id
      WHERE s.presentation_id = $1 AND s.org_id = $2`,
    [presentationId, orgId],
  );
  const all = (rows as Array<Row & { urgent: boolean; urgent_until: Date | null; orientation: string }>).map((r) => ({ ...withFooter(r), urgent: r.urgent, urgent_until: r.urgent_until }));
  const orientation =
    (rows[0] as { orientation?: string } | undefined)?.orientation ??
    (await db.query("SELECT orientation FROM presentations WHERE id = $1", [presentationId])).rows[0]?.orientation ??
    "liggend";
  const urgent = all.find((r) => r.urgent && r.clip_sha);
  if (urgent) return { slides: [urgent], urgent: { label: urgent.label, until: urgent.urgent_until }, orientation };
  return { slides: activeSlides(all, localNow(timezone)), urgent: null, orientation };
}
