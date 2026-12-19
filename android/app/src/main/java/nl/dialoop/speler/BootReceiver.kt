package nl.dialoop.speler

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log

/**
 * Start de speler na het aanzetten van het apparaat en na een update van de app.
 * Android staat dat alleen toe als de app "weergeven over andere apps" mag, in kioskmodus draait of
 * het startscherm is (dan start hij sowieso). Zie docs/android-speler.md.
 */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        Log.i("Dialoop", "Opstarten na ${intent.action}")
        try {
            context.startActivity(App.launchIntent(context))
        } catch (e: Exception) {
            Log.w("Dialoop", "Speler starten na het opstarten mislukt", e)
        }
    }
}
