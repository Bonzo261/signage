package nl.dialoop.speler

import org.json.JSONObject

/** Live webpagina die over een clip heen getoond wordt (alleen bij capability "web"). */
data class WebPage(val url: String, val zoom: Double)

data class Clip(
    val id: String,
    val sha256: String,
    val durationMs: Long,
    val url: String,
    val footer: Boolean,
    val web: WebPage?,
    /** false: op deze dia staat de klok uit. Oudere servers sturen dit niet: dan aan. */
    val clock: Boolean = true,
)

data class TvSchedule(val on: String, val off: String, val days: Set<Int>)

data class Command(val id: String, val type: String)

/** Het manifest van GET /api/player/manifest (zie docs/speler-api.md). */
data class Manifest(
    val state: String,
    val pairingCode: String?,
    val name: String?,
    val timezone: String,
    val version: String,
    val urgent: Boolean,
    val clips: List<Clip>,
    val clockEnabled: Boolean,
    val clockPosition: String,
    val schedule: TvSchedule?,
    val screen: String,
    /** Stand van het apparaat: auto (standsensor), normaal of omgekeerd (liggend op z'n kop). */
    val rotation: String,
    val command: Command?,
    /** Pincode voor het instellingenscherm; null bij een server die dat niet kent. */
    val settingsPin: String?,
    val raw: String,
) {
    val active get() = state == "active"

    companion object {
        fun parse(text: String): Manifest {
            val o = JSONObject(text)
            val clips = mutableListOf<Clip>()
            val arr = o.optJSONArray("clips")
            if (arr != null) {
                for (i in 0 until arr.length()) {
                    val c = arr.getJSONObject(i)
                    val web = c.optJSONObject("web")?.let { w ->
                        val url = w.optString("url")
                        if (url.isBlank()) null else WebPage(url, w.optDouble("zoom", 1.0).takeIf { it > 0 } ?: 1.0)
                    }
                    clips += Clip(
                        id = c.optString("id"),
                        sha256 = c.getString("sha256"),
                        durationMs = c.optLong("durationMs", 10_000),
                        url = c.getString("url"),
                        footer = c.optBoolean("footer", false),
                        web = web,
                        clock = c.optBoolean("clock", true),
                    )
                }
            }
            val clock = o.optJSONObject("clock")
            val schedule = o.optJSONObject("schedule")?.let { s ->
                val days = mutableSetOf<Int>()
                s.optJSONArray("days")?.let { d -> for (i in 0 until d.length()) days += d.getInt(i) }
                TvSchedule(s.getString("on"), s.getString("off"), days.ifEmpty { (1..7).toSet() })
            }
            val command = o.optJSONObject("command")?.let { c ->
                val id = c.optString("id")
                if (id.isBlank()) null else Command(id, c.optString("type"))
            }
            return Manifest(
                state = o.optString("state", "pending"),
                pairingCode = o.optString("pairingCode").ifBlank { null },
                name = o.optString("name").ifBlank { null },
                timezone = o.optString("timezone").ifBlank { "Europe/Amsterdam" },
                version = o.optString("version"),
                urgent = o.optBoolean("urgent", false),
                clips = clips,
                clockEnabled = clock?.optBoolean("enabled", false) ?: false,
                clockPosition = clock?.optString("position")?.ifBlank { null } ?: "top-right",
                schedule = schedule,
                screen = o.optString("screen").ifBlank { "liggend" },
                rotation = o.optString("rotation").ifBlank { "auto" },
                command = command,
                settingsPin = o.optString("settingsPin").ifBlank { null },
                raw = text,
            )
        }
    }
}
