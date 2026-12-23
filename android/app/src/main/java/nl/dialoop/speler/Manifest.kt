package nl.dialoop.speler

import org.json.JSONArray
import org.json.JSONObject
import java.time.ZonedDateTime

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
    /** Planning van de dia; null = altijd. Alleen in een plan. */
    val whenShown: When? = null,
)

/** Wanneer een dia op het scherm hoort; null beperkt niets. Datums (jjjj-mm-dd) zijn inclusief, tijden zijn uu:mm. */
data class When(val from: String?, val until: String?, val days: Set<Int>, val timeFrom: String?, val timeUntil: String?)

data class TvSchedule(val on: String, val off: String, val days: Set<Int>)

/** Spoedmelding; untilMs null = tot de server hem weghaalt. */
data class Urgent(val untilMs: Long?, val clips: List<Clip>)

data class Playlist(
    val id: String,
    val screen: String,
    val clockEnabled: Boolean,
    val clockPosition: String,
    val clips: List<Clip>,
    val urgent: Urgent?,
)

data class PlanWindow(val playlist: String, val schedule: TvSchedule)

/** Alle presentaties die op dit scherm kunnen komen, met hun tijden: zo wisselt de speler ook zonder internet. */
data class Plan(val default: String?, val windows: List<PlanWindow>, val playlists: List<Playlist>) {
    /** Alles wat de speler moet bewaren, elke clip een keer. */
    val allClips get() = playlists.flatMap { (it.urgent?.clips ?: emptyList()) + it.clips }.distinctBy { it.sha256 }
}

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
    /** Ontbreekt bij een oudere server; dan geldt alleen `clips`. */
    val plan: Plan?,
    val raw: String,
) {
    val active get() = state == "active"

    /** Alles wat de speler moet bewaren, ook voor later op de dag of in de week. */
    val allClips get() = plan?.allClips ?: clips

    /** Dit manifest met de clips, klok en schermstand die nu aan de beurt zijn. */
    fun at(now: ZonedDateTime, available: (Clip) -> Boolean = { true }): Manifest {
        if (plan == null) return this
        val r = resolvePlan(plan, now, available)
        return copy(
            clips = r.clips,
            urgent = r.urgent,
            screen = r.playlist?.screen ?: "liggend",
            clockEnabled = r.playlist?.clockEnabled ?: false,
            clockPosition = r.playlist?.clockPosition ?: "footer",
        )
    }

    companion object {
        fun parse(text: String): Manifest {
            val o = JSONObject(text)
            val clips = parseClips(o.optJSONArray("clips"))
            val clock = o.optJSONObject("clock")
            val schedule = o.optJSONObject("schedule")?.let(::parseSchedule)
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
                plan = o.optJSONObject("plan")?.let(::parsePlan),
                raw = text,
            )
        }

        private fun parseClips(arr: JSONArray?): List<Clip> = objects(arr).map { c ->
            val web = c.optJSONObject("web")?.let { w ->
                val url = w.optString("url")
                if (url.isBlank()) null else WebPage(url, w.optDouble("zoom", 1.0).takeIf { it > 0 } ?: 1.0)
            }
            Clip(
                id = c.optString("id"),
                sha256 = c.getString("sha256"),
                durationMs = c.optLong("durationMs", 10_000),
                url = c.getString("url"),
                footer = c.optBoolean("footer", false),
                web = web,
                clock = c.optBoolean("clock", true),
                whenShown = c.optJSONObject("when")?.let { w ->
                    When(
                        from = w.optString("from").ifBlank { null },
                        until = w.optString("until").ifBlank { null },
                        days = parseDays(w.optJSONArray("days")),
                        timeFrom = w.optString("timeFrom").ifBlank { null },
                        timeUntil = w.optString("timeUntil").ifBlank { null },
                    )
                },
            )
        }

        private fun parseDays(arr: JSONArray?): Set<Int> = if (arr == null) emptySet() else (0 until arr.length()).map { arr.getInt(it) }.toSet()

        private fun parseSchedule(s: JSONObject) =
            TvSchedule(s.getString("on"), s.getString("off"), parseDays(s.optJSONArray("days")).ifEmpty { (1..7).toSet() })

        fun parsePlan(o: JSONObject) = Plan(
            default = if (o.isNull("default")) null else o.getString("default"),
            windows = objects(o.optJSONArray("windows")).map { PlanWindow(it.getString("playlist"), parseSchedule(it.getJSONObject("schedule"))) },
            playlists = objects(o.optJSONArray("playlists")).map { p ->
                val clock = p.optJSONObject("clock")
                Playlist(
                    id = p.getString("id"),
                    screen = p.optString("screen").ifBlank { "liggend" },
                    clockEnabled = clock?.optBoolean("enabled", false) ?: false,
                    clockPosition = clock?.optString("position")?.ifBlank { null } ?: "footer",
                    clips = parseClips(p.optJSONArray("clips")),
                    urgent = p.optJSONObject("urgent")?.let { u -> Urgent(if (u.isNull("untilMs")) null else u.getLong("untilMs"), parseClips(u.optJSONArray("clips"))) },
                )
            },
        )

        private fun objects(arr: JSONArray?): List<JSONObject> = if (arr == null) emptyList() else (0 until arr.length()).map { arr.getJSONObject(it) }
    }
}
