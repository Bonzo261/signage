package nl.dialoop.speler

import android.app.Activity
import android.app.AlertDialog
import android.content.ActivityNotFoundException
import android.content.Intent
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.ColorDrawable
import android.net.Uri
import android.os.Bundle
import android.os.SystemClock
import android.provider.Settings
import android.text.InputType
import android.view.Gravity
import android.view.KeyEvent
import android.view.View
import android.view.inputmethod.EditorInfo
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast

/**
 * Instellingen op het apparaat zelf: wifi, serveradres, opnieuw koppelen en automatisch starten. Werkt met touch en
 * afstandsbediening. Is de speler gekoppeld, dan vraagt het scherm eerst de pincode (zie PinLock.kt).
 */
class SettingsActivity : Activity() {
    private companion object {
        val BACKGROUND = Color.parseColor("#0B1B2E")
        const val UNLOCKED = "unlocked"
        const val LOCATION_REQUEST = 1
        const val PIN_IDLE_MS = 30_000L
        const val SETTINGS_IDLE_MS = 5 * 60_000L
    }

    private val controller get() = (application as App).controller
    private val wifi get() = (application as App).wifi
    private lateinit var status: TextView
    private lateinit var autostart: TextView
    private lateinit var update: TextView
    private lateinit var wifiStatus: TextView
    private lateinit var wifiButton: Button
    private var dialog: AlertDialog? = null
    private lateinit var url: EditText
    private lateinit var leaveKiosk: Button
    /** Het pincodescherm, zolang de instellingen nog op slot zitten. */
    private var pinView: PinView? = null
    private val closeWhenIdle = Runnable { finish() }
    private var pausedAt = 0L

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        requestedOrientation = Kiosk.orientation(controller.manifest?.rotation)
        // Altijd een dichte achtergrond: zonder die tekenen sommige GPU-stuurprogramma's (o.a. LineageOS op de
        // Lenovo ThinkSmart) het oude beeld niet weg, waardoor tekst en knoppen over elkaar heen schuiven.
        window.setBackgroundDrawable(ColorDrawable(BACKGROUND))
        if (controller.store.settingsPin == null || savedInstanceState?.getBoolean(UNLOCKED) == true) showSettings() else showPin()
    }

    private fun showPin() {
        val view = PinView(
            this,
            controller.pinLock,
            pin = { controller.store.settingsPin },
            onUnlock = {
                pinView = null
                showSettings()
                openSettings()
                restartIdleTimer()
            },
            onCancel = { finish() },
        )
        pinView = view
        show(view)
    }

    private fun showSettings() {
        val pad = (24 * resources.displayMetrics.density).toInt()
        val col = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(pad, pad, pad, pad)
        }
        col.addView(text("Dialoop instellen", 26f, bold = true))
        status = text("", 16f)
        col.addView(status)

        col.addView(heading("Wifi"))
        wifiStatus = text("", 16f)
        col.addView(wifiStatus)
        wifiButton = button("Wifi wijzigen") { changeWifi() }
        col.addView(wifiButton)

        col.addView(heading("App bijwerken"))
        update = text("", 16f)
        col.addView(update)
        col.addView(button("Bijwerken") { controller.updater.update() })

        col.addView(heading("Server"))
        url = EditText(this).apply {
            hint = "https://signage.voorbeeld.nl"
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
            imeOptions = EditorInfo.IME_ACTION_DONE
            setSingleLine()
            setText(controller.store.serverUrl ?: "")
            setTextColor(Color.WHITE)
        }
        col.addView(url)
        col.addView(button("Opslaan en koppelen") { saveUrl() })
        col.addView(button("Opnieuw koppelen (nieuwe code)") {
            confirm("Opnieuw koppelen?", "De speler krijgt een nieuwe koppelcode en moet opnieuw worden gekoppeld bij Spelers.") {
                controller.repair()
                finish()
            }
        })

        col.addView(heading("Automatisch starten"))
        autostart = text("", 16f)
        col.addView(autostart)
        col.addView(button("Als startscherm gebruiken") { useAsHome() })
        col.addView(button("Weergeven over andere apps toestaan") { allowOverlay() })
        leaveKiosk = button("Kioskmodus uitzetten") {
            confirm("Kioskmodus uitzetten?", "De speler is dan niet meer vastgezet en het apparaat kan weer gewoon gebruikt worden. Weer aanzetten kan alleen met adb.") {
                Kiosk.leave(this)
                refresh()
            }
        }
        col.addView(leaveKiosk)
        col.addView(text(
            "Met adb vanaf een computer (zie docs/android-speler.md):\n" +
                "• Weergeven over andere apps: adb shell appops set $packageName SYSTEM_ALERT_WINDOW allow\n" +
                "• Kioskmodus (alleen zonder accounts op het apparaat): adb shell dpm set-device-owner $packageName/.KioskAdmin",
            14f,
        ).apply { setTextColor(Color.parseColor("#B8C7D9")) })

        col.addView(button("Terug naar de speler") { finish() }.apply { requestFocus() })
        show(col)
    }

    private fun show(content: View) {
        setContentView(ScrollView(this).apply {
            setBackgroundColor(BACKGROUND)
            isFillViewport = true
            addView(content)
        })
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putBoolean(UNLOCKED, pinView == null)
    }

    override fun onResume() {
        super.onResume()
        // Lang weg geweest (bijvoorbeeld via de Home-knop): niet open blijven staan voor de volgende.
        if (controller.store.settingsPin != null && pausedAt > 0 && SystemClock.elapsedRealtime() - pausedAt > SETTINGS_IDLE_MS) {
            finish()
            return
        }
        if (pinView == null) openSettings()
        restartIdleTimer()
    }

    override fun onPause() {
        controller.updater.onChange = null
        wifi.onChange = null
        pausedAt = SystemClock.elapsedRealtime()
        window.decorView.removeCallbacks(closeWhenIdle)
        super.onPause()
    }

    override fun onDestroy() {
        dialog?.dismiss()
        super.onDestroy()
    }

    override fun onUserInteraction() {
        super.onUserInteraction()
        restartIdleTimer()
    }

    /** Met een pincode sluit het scherm vanzelf: anders blijft de tv op het pincodescherm of open op de instellingen staan. */
    private fun restartIdleTimer() {
        window.decorView.removeCallbacks(closeWhenIdle)
        if (controller.store.settingsPin == null) return
        window.decorView.postDelayed(closeWhenIdle, if (pinView != null) PIN_IDLE_MS else SETTINGS_IDLE_MS)
    }

    override fun onKeyDown(keyCode: Int, event: KeyEvent): Boolean =
        pinView?.handleKey(keyCode) == true || super.onKeyDown(keyCode, event)

    /** De instellingen staan (weer) in beeld: gegevens verversen en kijken of er een nieuwe versie is. */
    private fun openSettings() {
        refresh()
        controller.updater.onChange = { update.text = it }
        controller.updater.check()
        wifi.onChange = { refresh() }
    }

    // ---------- Wifi ----------

    private fun changeWifi() {
        if (!wifi.canManage) {
            // Android 10 en nieuwer zonder kioskmodus: alleen Android zelf mag de wifi wijzigen.
            try {
                startActivity(Intent(Settings.ACTION_WIFI_SETTINGS))
            } catch (e: ActivityNotFoundException) {
                toast("Wijzig de wifi in de instellingen van het apparaat")
            }
        } else if (wifi.canScan || Kiosk.isOwner(this)) {
            scanWifi()
        } else {
            requestPermissions(wifi.scanPermissions, LOCATION_REQUEST)
        }
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        // Ook zonder toestemming: dan blijft de naam van het netwerk zelf typen over.
        if (requestCode == LOCATION_REQUEST && pinView == null) scanWifi()
    }

    private fun scanWifi() {
        wifiButton.isEnabled = false
        wifiStatus.text = "Netwerken zoeken…"
        wifi.scan { found ->
            if (isFinishing || isDestroyed) return@scan
            wifiButton.isEnabled = true
            refresh()
            restartIdleTimer()
            val labels = found.map { if (it.security == WifiSecurity.UNSUPPORTED) "${it.ssid} (kan niet: andere beveiliging)" else it.ssid }
            dialog = AlertDialog.Builder(this)
                .setTitle(if (found.isEmpty()) "Geen netwerken gevonden" else "Kies een netwerk")
                .setItems((labels + "Ander netwerk…").toTypedArray()) { _, i ->
                    val network = found.getOrNull(i)
                    if (network?.security == WifiSecurity.UNSUPPORTED) toast("Dit netwerk heeft een beveiliging die de speler niet kan") else askWifi(network)
                }
                .setNegativeButton("Annuleren", null)
                .show()
        }
    }

    /** Vraagt het wachtwoord, en zonder [network] ook de naam. */
    private fun askWifi(network: WifiNetwork?) {
        restartIdleTimer()
        val pad = (20 * resources.displayMetrics.density).toInt()
        val name = EditText(this).apply {
            hint = "Naam van het netwerk"
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
            setSingleLine()
        }
        // Zichtbaar: op een klein scherm of met een afstandsbediening typ je anders snel iets verkeerd.
        val password = EditText(this).apply {
            hint = "Wachtwoord (leeg: open of al bewaard)"
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD
            setSingleLine()
        }
        val fields = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(pad, 0, pad, 0)
            if (network == null) addView(name)
            if (network?.security != WifiSecurity.OPEN) addView(password)
        }
        val builder = AlertDialog.Builder(this)
            .setTitle(network?.ssid ?: "Ander netwerk")
            .setView(ScrollView(this).apply { addView(fields) })
            .setPositiveButton("Verbinden", null)
            .setNegativeButton("Annuleren", null)
        if (network == null) builder.setNeutralButton("Alleen bewaren", null)
        val asked = builder.show()
        dialog = asked
        // Bij een fout blijft het venster open, zodat je niet opnieuw hoeft te typen.
        fun submit(action: (String, String) -> Unit) {
            val ssid = network?.ssid ?: name.text.toString().trim()
            val error = wifiInputError(ssid, password.text.toString())
            if (error != null) {
                toast(error)
                return
            }
            asked.dismiss()
            action(ssid, password.text.toString())
        }
        asked.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener { submit { ssid, pw -> wifi.connect(ssid, pw, hidden = network == null) } }
        asked.getButton(AlertDialog.BUTTON_NEUTRAL)?.setOnClickListener { submit { ssid, pw -> wifi.saveOnly(ssid, pw) } }
    }

    private fun refresh() {
        val addresses = Controller.localAddresses().joinToString(", ").ifEmpty { "geen netwerk" }
        status.text = controller.statusLabel() +
            "\nIP-adres: $addresses\nVersie: ${BuildConfig.VERSION_NAME}" +
            "\nLive webpagina's: ${if (controller.webCapable) "ja" else "nee (geen WebView op dit apparaat)"}"
        wifiStatus.text = listOfNotNull(wifi.message, wifi.currentSsid()?.let { "Netwerk: $it" }).joinToString("\n")
            .ifEmpty { if (wifi.canManage) "Kies een ander netwerk, ook zonder internet." else "Opent de wifi-instellingen van Android." }
        wifiButton.isEnabled = !wifi.busy
        val yes = { b: Boolean -> if (b) "ja" else "nee" }
        autostart.text = "Startscherm: ${yes(Kiosk.isDefaultHome(this))}\n" +
            "Weergeven over andere apps: ${yes(Kiosk.canDrawOverlays(this))}\n" +
            "Kioskmodus: ${yes(Kiosk.isOwner(this))}\n" +
            if (Kiosk.canAutostart(this)) "De speler start vanzelf na het aanzetten." else "Let op: de speler start nog niet vanzelf na het aanzetten."
        leaveKiosk.visibility = if (Kiosk.isOwner(this)) View.VISIBLE else View.GONE
    }

    private fun saveUrl() {
        var value = url.text.toString().trim().trimEnd('/')
        if (value.isEmpty()) {
            toast("Vul het adres van de server in")
            return
        }
        if (!value.startsWith("http://") && !value.startsWith("https://")) value = "https://$value"
        if (Uri.parse(value).host.isNullOrEmpty()) {
            toast("Dit is geen geldig adres")
            return
        }
        controller.setServerUrl(value)
        toast("Opgeslagen; de speler haalt een koppelcode op")
        finish()
    }

    private fun useAsHome() {
        Kiosk.setHomeEnabled(this, true)
        try {
            startActivity(Intent(Settings.ACTION_HOME_SETTINGS))
        } catch (e: ActivityNotFoundException) {
            // Geen instelscherm voor het startscherm: dan vraagt Android het bij de volgende druk op Home.
            try {
                startActivity(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            } catch (e2: ActivityNotFoundException) {
                toast("Kies Dialoop als startscherm bij de volgende druk op Home")
            }
        }
    }

    private fun allowOverlay() {
        try {
            startActivity(Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:$packageName")))
        } catch (e: ActivityNotFoundException) {
            AlertDialog.Builder(this)
                .setTitle("Niet te openen op dit apparaat")
                .setMessage("Op Google TV en sommige tv's kan dit alleen via adb vanaf een computer:\n\nadb shell appops set $packageName SYSTEM_ALERT_WINDOW allow")
                .setPositiveButton("OK", null)
                .show()
        }
    }

    private fun confirm(title: String, message: String, action: () -> Unit) {
        AlertDialog.Builder(this)
            .setTitle(title)
            .setMessage(message)
            .setPositiveButton("Ja") { _, _ -> action() }
            .setNegativeButton("Annuleren", null)
            .show()
    }

    private fun toast(message: String) = Toast.makeText(this, message, Toast.LENGTH_LONG).show()

    private fun text(value: String, size: Float, bold: Boolean = false) = TextView(this).apply {
        text = value
        textSize = size
        setTextColor(Color.WHITE)
        setPadding(0, 8, 0, 8)
        if (bold) typeface = Typeface.DEFAULT_BOLD
    }

    private fun heading(value: String) = text(value, 20f, bold = true).apply {
        setTextColor(Color.parseColor("#96D6F2"))
        setPadding(0, 32, 0, 8)
    }

    private fun button(label: String, onClick: () -> Unit) = Button(this).apply {
        text = label
        isAllCaps = false
        gravity = Gravity.CENTER
        setOnClickListener { onClick() }
    }
}
