package nl.dialoop.speler

import android.Manifest.permission.ACCESS_COARSE_LOCATION
import android.Manifest.permission.ACCESS_FINE_LOCATION
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.net.wifi.SupplicantState
import android.net.wifi.WifiConfiguration
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Log

enum class WifiSecurity { OPEN, PASSWORD, UNSUPPORTED }

/** Een netwerk in de buurt; [level] is de sterkte in dBm (dichter bij 0 is sterker). */
data class WifiNetwork(val ssid: String, val level: Int, val security: WifiSecurity)

/** Wat Android over de beveiliging zegt, bijvoorbeeld "[WPA2-PSK-CCMP][ESS]". Alleen open netwerken en WPA(2) met een wachtwoord kunnen. */
fun wifiSecurity(capabilities: String) = when {
    capabilities.contains("PSK") -> WifiSecurity.PASSWORD
    listOf("WEP", "EAP", "SAE", "OWE").any { capabilities.contains(it) } -> WifiSecurity.UNSUPPORTED
    else -> WifiSecurity.OPEN
}

/** Elk netwerk één keer (een netwerk met meer zenders het sterkst), het sterkste bovenaan, zonder verborgen netwerken. */
fun nearbyNetworks(found: List<WifiNetwork>): List<WifiNetwork> =
    found.filter { it.ssid.isNotBlank() }.sortedByDescending { it.level }.distinctBy { it.ssid }

/** Waarom deze naam en dit wachtwoord niet kunnen, of null als het goed is. Een leeg wachtwoord is een open of bewaard netwerk. */
fun wifiInputError(ssid: String, password: String): String? = when {
    ssid.isBlank() -> "Vul de naam van het netwerk in"
    ssid.toByteArray().size > 32 -> "De naam van een netwerk is hoogstens 32 tekens"
    password.isNotEmpty() && password.length !in 8..63 -> "Een wifi-wachtwoord heeft 8 tot 63 tekens"
    else -> null
}

/**
 * Wifi wijzigen vanaf de instellingen, zonder internet. Android laat een app dat zelf doen tot en met versie 9
 * (zoals de Lenovo Smart Clock), en daarna alleen in kioskmodus; anders openen we de wifi-instellingen van Android.
 * Lukt verbinden niet, dan gaat het apparaat terug naar het netwerk waar het op zat.
 */
@SuppressLint("MissingPermission")
@Suppress("DEPRECATION")
class Wifi(private val context: Context) {
    private companion object {
        const val SCAN_MS = 5_000L
        const val POLL_MS = 1_000L
        const val CONNECT_MS = 45_000L
    }

    private val wm = context.getSystemService(Context.WIFI_SERVICE) as WifiManager
    private val handler = Handler(Looper.getMainLooper())

    /** Hoe de laatste wijziging afliep of ervoor staat; blijft staan als de instellingen even dicht gaan. */
    var message: String? = null
        private set
    var busy = false
        private set
    var onChange: (() -> Unit)? = null

    val canManage get() = Build.VERSION.SDK_INT < Build.VERSION_CODES.Q || Kiosk.isOwner(context)

    /** Android geeft netwerken in de buurt alleen aan een app die de locatie mag weten. */
    val canScan get() = context.checkSelfPermission(ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
    val scanPermissions = arrayOf(ACCESS_FINE_LOCATION, ACCESS_COARSE_LOCATION)

    private fun say(text: String?) {
        message = text
        onChange?.invoke()
    }

    /** Naam van het netwerk van nu, of null als er geen is of Android hem niet geeft. */
    fun currentSsid(): String? = connection()?.ssid?.removeSurrounding("\"")?.takeIf { it.isNotEmpty() && it != "<unknown ssid>" }

    private fun connection() = wm.connectionInfo?.takeIf { it.supplicantState == SupplicantState.COMPLETED && it.ipAddress != 0 }

    fun scan(done: (List<WifiNetwork>) -> Unit) {
        if (Kiosk.isOwner(context)) Kiosk.allowWifiScan(context, scanPermissions)
        if (!wm.isWifiEnabled) wm.setWifiEnabled(true)
        // Het toestaan hierboven duurt soms even; daarna een paar seconden zoeken.
        handler.postDelayed({ runCatching { wm.startScan() } }, 500)
        handler.postDelayed({
            val found = runCatching { wm.scanResults.orEmpty() }.getOrDefault(emptyList())
            done(nearbyNetworks(found.map { WifiNetwork(it.SSID.orEmpty(), it.level, wifiSecurity(it.capabilities.orEmpty())) }))
        }, SCAN_MS)
    }

    private fun saved(ssid: String) = runCatching { wm.configuredNetworks.orEmpty() }.getOrDefault(emptyList()).find { it.SSID == "\"$ssid\"" }

    /** Zet het netwerk bij de bewaarde netwerken; geeft het nummer, of -1 als Android het weigert. */
    private fun store(ssid: String, password: String, hidden: Boolean): Int {
        val old = saved(ssid)
        // Bewaard netwerk zonder nieuw wachtwoord: laten zoals het is.
        if (old != null && password.isEmpty()) return old.networkId
        val config = WifiConfiguration().apply {
            SSID = "\"$ssid\""
            hiddenSSID = hidden
            if (password.isEmpty()) {
                allowedKeyManagement.set(WifiConfiguration.KeyMgmt.NONE)
            } else {
                allowedKeyManagement.set(WifiConfiguration.KeyMgmt.WPA_PSK)
                preSharedKey = "\"$password\""
            }
        }
        if (old != null) {
            config.networkId = old.networkId
            val id = wm.updateNetwork(config)
            if (id != -1) return id
            config.networkId = -1
        }
        return wm.addNetwork(config)
    }

    /** Alleen bewaren, voor een plek waar het apparaat straks staat: het verbindt daar vanzelf. */
    fun saveOnly(ssid: String, password: String) {
        val id = attempt { store(ssid, password, hidden = true) }
        if (id == -1) return say("$ssid bewaren is niet gelukt. Android staat het op dit apparaat niet toe.")
        wm.enableNetwork(id, false)
        say("$ssid is bewaard. Het apparaat verbindt vanzelf zodra dit netwerk in de buurt is.")
    }

    fun connect(ssid: String, password: String, hidden: Boolean) {
        if (busy) return
        if (!wm.isWifiEnabled) wm.setWifiEnabled(true)
        val before = connection()?.networkId ?: -1
        val existed = saved(ssid) != null
        val id = attempt { store(ssid, password, hidden) }
        if (id == -1) return say("Verbinden met $ssid is niet gelukt. Android staat het op dit apparaat niet toe.")
        busy = true
        say("Verbinden met $ssid…")
        wm.disconnect()
        wm.enableNetwork(id, true)
        wm.reconnect()
        waitFor(id, ssid, CONNECT_MS) { ok ->
            if (ok) {
                enableAll()
                finish("Verbonden met $ssid.")
            } else {
                if (!existed) wm.removeNetwork(id)
                if (before != -1 && before != id) wm.enableNetwork(before, true)
                enableAll()
                wm.reconnect()
                finish("Verbinden met $ssid is niet gelukt. Klopt het wachtwoord, en is het netwerk in de buurt?" +
                    if (before != -1 && before != id) " Het apparaat gaat terug naar het vorige netwerk." else "")
            }
        }
    }

    private fun attempt(action: () -> Int): Int = try {
        action()
    } catch (e: Exception) {
        Log.w("Dialoop", "Wifi instellen mislukt", e)
        -1
    }

    /** Kiezen voor één netwerk zet op sommige apparaten de andere uit: weer aanzetten, voor als dit netwerk wegvalt. */
    private fun enableAll() {
        runCatching { wm.configuredNetworks.orEmpty() }.getOrDefault(emptyList()).forEach { wm.enableNetwork(it.networkId, false) }
    }

    private fun finish(text: String) {
        busy = false
        say(text)
    }

    private fun waitFor(id: Int, ssid: String, left: Long, done: (Boolean) -> Unit) {
        handler.postDelayed({
            val now = connection()
            when {
                now != null && (now.networkId == id || now.ssid == "\"$ssid\"") -> done(true)
                left <= 0 -> done(false)
                else -> waitFor(id, ssid, left - POLL_MS, done)
            }
        }, POLL_MS)
    }
}
