package nl.dialoop.speler

import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.time.LocalDate

/** Hoe vaak een dia op een dag is getoond; [reported] is het aantal dat de server al heeft. */
private data class Plays(val count: Int, val ms: Long, val reported: Int)

/**
 * Telt per dag en per dia hoe vaak hij helemaal is afgespeeld, voor het afspeelrapport. Zelfde regels als
 * player/signage_player/plays.py: de server krijgt steeds het totaal van die dag tot nu toe, dus twee keer
 * melden telt niet dubbel. Gebruik hem op de hoofdthread; alleen [write] mag daarbuiten.
 */
class PlayLog(private val file: File) {
    private val rows = sortedMapOf<String, Plays>()
    private var dirty = false

    init {
        runCatching {
            val o = JSONObject(file.readText())
            for (key in o.keys()) {
                val v = o.getJSONArray(key)
                rows[key] = Plays(v.getInt(0), v.getLong(1), v.getInt(2))
            }
        }
    }

    fun count(clip: Clip, day: LocalDate) {
        val key = "$day|${clip.id}"
        val old = rows[key] ?: Plays(0, 0, 0)
        rows[key] = old.copy(count = old.count + 1, ms = old.ms + clip.durationMs)
        dirty = true
    }

    /** Wat de server nog niet weet, oudste dag eerst. */
    fun pending(): JSONArray {
        val out = JSONArray()
        rows.entries.filter { it.value.count != it.value.reported }.take(MAX_ROWS).forEach { (key, v) ->
            out.put(
                JSONObject().put("day", key.substringBefore('|')).put("slideId", key.substringAfter('|')).put("plays", v.count).put("ms", v.ms),
            )
        }
        return out
    }

    /** De server heeft deze aantallen; wat klaar en een paar dagen oud is, kan weg. */
    fun reported(sent: JSONArray, today: LocalDate) {
        for (i in 0 until sent.length()) {
            val s = sent.getJSONObject(i)
            val key = "${s.getString("day")}|${s.getString("slideId")}"
            rows[key]?.let { rows[key] = it.copy(reported = s.getInt("plays")) }
        }
        val oldest = today.minusDays(KEEP_DAYS).toString()
        rows.entries.removeAll { it.value.count == it.value.reported && it.key < oldest }
        dirty = true
    }

    fun clear() {
        rows.clear()
        dirty = false
        file.delete()
    }

    /** De inhoud om te bewaren, of null als er niets is veranderd. */
    fun snapshot(): String? {
        if (!dirty) return null
        dirty = false
        val o = JSONObject()
        rows.forEach { (key, v) -> o.put(key, JSONArray().put(v.count).put(v.ms).put(v.reported)) }
        return o.toString()
    }

    fun write(text: String) {
        val tmp = File(file.parentFile, file.name + ".tmp")
        tmp.writeText(text)
        tmp.renameTo(file)
    }

    companion object {
        const val MAX_ROWS = 500
        /** Loopt de klok een keer terug, dan telt de speler zo door in plaats van opnieuw. */
        private const val KEEP_DAYS = 3L
    }
}
