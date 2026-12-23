package nl.dialoop.speler

import java.time.LocalTime
import java.time.ZonedDateTime
import java.util.Locale

/**
 * Hoort de tv volgens het schema aan te staan? Zelfde regels als player/signage_player/schedule.py:
 * geen schema = altijd aan; een periode over middernacht (aan 18:00, uit 02:00) hoort bij de dag waarop
 * hij begint; 1 = maandag.
 */
fun tvShouldBeOn(schedule: TvSchedule?, now: ZonedDateTime): Boolean {
    if (schedule == null) return true
    val on = parseTime(schedule.on)
    val off = parseTime(schedule.off)
    val today = now.dayOfWeek.value
    val time = now.toLocalTime()
    if (on == off) return today in schedule.days
    if (on < off) return today in schedule.days && time >= on && time < off
    if (time >= on) return today in schedule.days
    if (time < off) return now.minusDays(1).dayOfWeek.value in schedule.days
    return false
}

private fun parseTime(value: String): LocalTime {
    val (h, m) = value.split(":")
    return LocalTime.of(h.trim().toInt(), m.trim().toInt())
}

private fun inWindow(time: String, from: String?, until: String?): Boolean = when {
    from == null && until == null -> true
    until == null -> time >= from!!
    from == null -> time < until
    from <= until -> time >= from && time < until
    else -> time >= from || time < until
}

/** Hoort een dia nu op het scherm? Zelfde regels als shownNow in server/src/playlist.ts. */
fun shownNow(w: When?, now: ZonedDateTime): Boolean {
    if (w == null) return true
    val date = now.toLocalDate().toString()
    if (w.from != null && date < w.from) return false
    if (w.until != null && date > w.until) return false
    if (w.days.isNotEmpty() && now.dayOfWeek.value !in w.days) return false
    return inWindow(String.format(Locale.ROOT, "%02d:%02d", now.hour, now.minute), w.timeFrom, w.timeUntil)
}

data class Resolved(val playlist: Playlist?, val clips: List<Clip>, val urgent: Boolean)

/**
 * Kiest uit het plan van de server wat er nu op het scherm hoort, ook zonder internet: eerst een spoedmelding
 * van een van de presentaties, dan het eerste tijdvak dat nu geldt, dan de gewone presentatie. Wat nu niets te
 * tonen heeft of nog niet binnen is (available), slaan we over. Zelfde regels als resolvePlan in
 * server/src/planning.ts.
 */
fun resolvePlan(plan: Plan, now: ZonedDateTime, available: (Clip) -> Boolean = { true }): Resolved {
    val byId = plan.playlists.associateBy { it.id }
    val due = (plan.windows.filter { tvShouldBeOn(it.schedule, now) }.map { it.playlist } + listOfNotNull(plan.default)).mapNotNull { byId[it] }
    val nowMs = now.toInstant().toEpochMilli()
    for (p in due + plan.playlists) {
        val urgent = p.urgent ?: continue
        if (urgent.untilMs != null && urgent.untilMs <= nowMs) continue
        val clips = urgent.clips.filter(available)
        if (clips.isNotEmpty()) return Resolved(p, clips, true)
    }
    for (p in due) {
        val clips = p.clips.filter { shownNow(it.whenShown, now) && available(it) }
        if (clips.isNotEmpty()) return Resolved(p, clips, false)
    }
    return Resolved(due.firstOrNull(), emptyList(), false)
}
