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
import android.provider.Settings
import android.text.InputType
import android.view.Gravity
import android.view.View
import android.view.inputmethod.EditorInfo
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast

/** Instellingen op het apparaat zelf: serveradres, opnieuw koppelen en automatisch starten. Werkt met touch en afstandsbediening. */
class SettingsActivity : Activity() {
    private companion object {
        val BACKGROUND = Color.parseColor("#0B1B2E")
    }

    private val controller get() = (application as App).controller
    private lateinit var status: TextView
    private lateinit var autostart: TextView
    private lateinit var update: TextView
    private lateinit var url: EditText
    private lateinit var leaveKiosk: Button

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        requestedOrientation = Kiosk.orientation(controller.manifest?.rotation)
        val pad = (24 * resources.displayMetrics.density).toInt()
        val col = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(pad, pad, pad, pad)
        }
        col.addView(text("Dialoop instellen", 26f, bold = true))
        status = text("", 16f)
        col.addView(status)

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
        // Altijd een dichte achtergrond: zonder die tekenen sommige GPU-stuurprogramma's (o.a. LineageOS op de
        // Lenovo ThinkSmart) het oude beeld niet weg, waardoor tekst en knoppen over elkaar heen schuiven.
        window.setBackgroundDrawable(ColorDrawable(BACKGROUND))
        setContentView(ScrollView(this).apply {
            setBackgroundColor(BACKGROUND)
            isFillViewport = true
            addView(col)
        })
    }

    override fun onResume() {
        super.onResume()
        refresh()
        controller.updater.onChange = { update.text = it }
        controller.updater.check()
    }

    override fun onPause() {
        controller.updater.onChange = null
        super.onPause()
    }

    private fun refresh() {
        val addresses = Controller.localAddresses().joinToString(", ").ifEmpty { "geen netwerk" }
        status.text = controller.statusLabel() +
            "\nIP-adres: $addresses\nVersie: ${BuildConfig.VERSION_NAME}" +
            "\nLive webpagina's: ${if (controller.webCapable) "ja" else "nee (geen WebView op dit apparaat)"}"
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
