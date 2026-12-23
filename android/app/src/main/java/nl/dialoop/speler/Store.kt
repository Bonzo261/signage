package nl.dialoop.speler

import android.content.Context
import java.io.File

/** Wat de speler onthoudt: serveradres, geheim, laatste manifest en clips. Blijft staan na een herstart. */
class Store(context: Context) {
    private val prefs = context.getSharedPreferences("speler", Context.MODE_PRIVATE)
    val clipsDir = File(context.filesDir, "clips").apply { mkdirs() }
    private val manifestFile = File(context.filesDir, "manifest.json")

    /** Hoe vaak elke dia is getoond, tot de server het weet. */
    val playLog = PlayLog(File(context.filesDir, "plays.json"))

    var serverUrl: String?
        get() = prefs.getString("server_url", null)
        set(value) = prefs.edit().putString("server_url", value?.trim()?.trimEnd('/')).apply()

    var secret: String?
        get() = prefs.getString("secret", null)
        set(value) = prefs.edit().putString("secret", value).apply()

    var playerId: String?
        get() = prefs.getString("player_id", null)
        set(value) = prefs.edit().putString("player_id", value).apply()

    /** Pincode voor het instellingenscherm, van de server. Zonder pincode (niet gekoppeld, oudere server) is er geen slot. */
    var settingsPin: String?
        get() = prefs.getString("settings_pin", null)
        set(value) = prefs.edit().putString("settings_pin", value).apply()

    /** Laatst uitgevoerde opdracht van de beheerder, zodat hij na een herstart niet nog eens gebeurt. */
    var lastCommand: String?
        get() = prefs.getString("last_command", null)
        set(value) {
            prefs.edit().putString("last_command", value).commit()
        }

    fun clipFile(sha: String) = File(clipsDir, "$sha.mp4")

    fun loadManifest(): Manifest? = runCatching { Manifest.parse(manifestFile.readText()) }.getOrNull()?.takeIf { it.active }

    fun saveManifest(m: Manifest?) {
        if (m == null) {
            manifestFile.delete()
            return
        }
        val tmp = File(manifestFile.parentFile, "manifest.tmp")
        tmp.writeText(m.raw)
        tmp.renameTo(manifestFile)
    }

    fun forgetPairing() {
        prefs.edit().remove("secret").remove("player_id").remove("settings_pin").apply()
        saveManifest(null)
        // De tellingen horen bij de organisatie waar de speler aan gekoppeld was.
        playLog.clear()
    }
}
