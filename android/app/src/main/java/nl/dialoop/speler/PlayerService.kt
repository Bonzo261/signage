package nl.dialoop.speler

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.wifi.WifiManager
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.util.Log

/**
 * Houdt de speler in leven, ook als het scherm buiten het schema uit gaat: Android zet een app
 * zonder voorgrondservice anders stil, en dan haalt hij geen manifest meer op en hoort hij geen
 * opdrachten. Houdt ook de processor en de wifi wakker (het apparaat hangt aan de stroom).
 */
class PlayerService : Service() {
    private var cpu: PowerManager.WakeLock? = null
    private var wifi: WifiManager.WifiLock? = null

    override fun onBind(intent: Intent?): IBinder? = null

    @Suppress("DEPRECATION")
    override fun onCreate() {
        super.onCreate()
        val nm = getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(CHANNEL, "Speler", NotificationManager.IMPORTANCE_MIN))
        val open = PendingIntent.getActivity(this, 0, App.launchIntent(this), PendingIntent.FLAG_IMMUTABLE)
        val notification = Notification.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.icon)
            .setContentTitle("Dialoop-speler")
            .setContentText("Speelt de dia's af")
            .setContentIntent(open)
            .setOngoing(true)
            .build()
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(1, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
            } else {
                startForeground(1, notification)
            }
        } catch (e: Exception) {
            Log.w("Dialoop", "Voorgrondservice kan niet starten", e)
        }
        cpu = (getSystemService(POWER_SERVICE) as PowerManager)
            .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "dialoop:speler").apply { acquire() }
        wifi = (applicationContext.getSystemService(WIFI_SERVICE) as WifiManager)
            .createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "dialoop:speler").apply {
                setReferenceCounted(false)
                acquire()
            }
        (application as App).controller.start()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int) = START_STICKY

    override fun onDestroy() {
        cpu?.takeIf { it.isHeld }?.release()
        wifi?.takeIf { it.isHeld }?.release()
        super.onDestroy()
    }

    companion object {
        private const val CHANNEL = "speler"

        fun start(context: Context) {
            try {
                context.startForegroundService(Intent(context, PlayerService::class.java))
            } catch (e: Exception) {
                Log.w("Dialoop", "Service starten mislukt", e)
            }
        }
    }
}
