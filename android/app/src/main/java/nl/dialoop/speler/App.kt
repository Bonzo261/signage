package nl.dialoop.speler

import android.app.AlarmManager
import android.app.Application
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.util.Log

class App : Application() {
    lateinit var controller: Controller
        private set
    lateinit var wifi: Wifi
        private set

    override fun onCreate() {
        super.onCreate()
        controller = Controller(this)
        wifi = Wifi(this)
        // Loopt de app toch vast, dan over een paar seconden opnieuw starten (lukt als de app het startscherm
        // is, in kioskmodus draait of "weergeven over andere apps" mag).
        val previous = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { thread, error ->
            Log.e("Dialoop", "App vastgelopen; opnieuw starten", error)
            runCatching { scheduleLaunch(this, 3_000) }
            previous?.uncaughtException(thread, error)
        }
    }

    companion object {
        fun launchIntent(context: Context) = Intent(context, PlayerActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_REORDER_TO_FRONT)

        fun scheduleLaunch(context: Context, delayMs: Long) {
            val pi = PendingIntent.getActivity(context, 1, launchIntent(context), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
            val am = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
            am.set(AlarmManager.RTC, System.currentTimeMillis() + delayMs, pi)
        }
    }
}
