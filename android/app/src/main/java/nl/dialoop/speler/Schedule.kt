package nl.dialoop.speler

import java.time.LocalTime
import java.time.ZonedDateTime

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
