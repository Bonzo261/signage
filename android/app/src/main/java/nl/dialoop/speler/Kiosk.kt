package nl.dialoop.speler

import android.app.Activity
import android.app.ActivityManager
import android.app.admin.DeviceAdminReceiver
import android.app.admin.DevicePolicyManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ActivityInfo
import android.content.pm.PackageManager
import android.os.Build
import android.provider.Settings
import android.util.Log

/** Nodig voor de kioskmodus: adb shell dpm set-device-owner nl.dialoop.speler/.KioskAdmin */
class KioskAdmin : DeviceAdminReceiver()

/**
 * Kioskmodus (de app is "device owner"): de speler is vast het startscherm, niemand kan hem verlaten,
 * het vergrendelscherm staat uit en de beheerder kan het apparaat op afstand herstarten.
 * Startscherm: de app kan zich ook zonder kioskmodus als startscherm aanbieden.
 */
object Kiosk {
    private fun dpm(context: Context) = context.getSystemService(Context.DEVICE_POLICY_SERVICE) as DevicePolicyManager
    private fun admin(context: Context) = ComponentName(context, KioskAdmin::class.java)
    private fun homeAlias(context: Context) = ComponentName(context.packageName, "${context.packageName}.Startscherm")

    fun isOwner(context: Context) = dpm(context).isDeviceOwnerApp(context.packageName)

    fun canReboot(context: Context) = isOwner(context)

    fun reboot(context: Context) {
        dpm(context).reboot(admin(context))
    }

    /** In kioskmodus: netwerken in de buurt mogen zien zonder dat iemand het hoeft toe te staan. Daarvoor moet ook locatie aan staan. */
    fun allowWifiScan(context: Context, permissions: Array<String>) {
        val dpm = dpm(context)
        val admin = admin(context)
        permissions.forEach {
            runCatching { dpm.setPermissionGrantState(admin, context.packageName, it, DevicePolicyManager.PERMISSION_GRANT_STATE_GRANTED) }
        }
        runCatching {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                dpm.setLocationEnabled(admin, true)
            } else {
                @Suppress("DEPRECATION")
                dpm.setSecureSetting(admin, Settings.Secure.LOCATION_MODE, Settings.Secure.LOCATION_MODE_SENSORS_ONLY.toString())
            }
        }.onFailure { Log.w("Dialoop", "Locatie aanzetten voor wifi mislukt", it) }
    }

    /** In kioskmodus: vastzetten als startscherm en de app niet laten verlaten. */
    fun enterIfOwner(activity: Activity) {
        if (!isOwner(activity)) return
        try {
            val dpm = dpm(activity)
            val admin = admin(activity)
            setHomeEnabled(activity, true)
            dpm.setLockTaskPackages(admin, arrayOf(activity.packageName))
            val home = IntentFilter(Intent.ACTION_MAIN).apply {
                addCategory(Intent.CATEGORY_HOME)
                addCategory(Intent.CATEGORY_DEFAULT)
            }
            dpm.addPersistentPreferredActivity(admin, home, homeAlias(activity))
            dpm.setKeyguardDisabled(admin, true)
            val am = activity.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
            if (am.lockTaskModeState == ActivityManager.LOCK_TASK_MODE_NONE) activity.startLockTask()
        } catch (e: Exception) {
            Log.w("Dialoop", "Kioskmodus aanzetten mislukt", e)
        }
    }

    /** Kioskmodus helemaal uitzetten, zodat het apparaat weer gewoon te gebruiken is (of de app te verwijderen). */
    fun leave(activity: Activity) {
        val dpm = dpm(activity)
        val admin = admin(activity)
        runCatching { activity.stopLockTask() }
        runCatching { dpm.clearPackagePersistentPreferredActivities(admin, activity.packageName) }
        runCatching { dpm.setKeyguardDisabled(admin, false) }
        runCatching { dpm.setLockTaskPackages(admin, arrayOf()) }
        @Suppress("DEPRECATION")
        runCatching { dpm.clearDeviceOwnerApp(activity.packageName) }
    }

    fun isHomeEnabled(context: Context) =
        context.packageManager.getComponentEnabledSetting(homeAlias(context)) == PackageManager.COMPONENT_ENABLED_STATE_ENABLED

    fun setHomeEnabled(context: Context, enabled: Boolean) {
        context.packageManager.setComponentEnabledSetting(
            homeAlias(context),
            if (enabled) PackageManager.COMPONENT_ENABLED_STATE_ENABLED else PackageManager.COMPONENT_ENABLED_STATE_DISABLED,
            PackageManager.DONT_KILL_APP,
        )
    }

    /** Is de speler nu het standaard startscherm? */
    fun isDefaultHome(context: Context): Boolean {
        val intent = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME)
        val info = context.packageManager.resolveActivity(intent, PackageManager.MATCH_DEFAULT_ONLY)
        return info?.activityInfo?.packageName == context.packageName
    }

    /** Schermstand bij de instelling van de speler (manifest `rotation`): altijd liggend. */
    fun orientation(rotation: String?) = when (rotation) {
        "normaal" -> ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE
        "omgekeerd" -> ActivityInfo.SCREEN_ORIENTATION_REVERSE_LANDSCAPE
        else -> ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
    }

    fun canDrawOverlays(context: Context) = Settings.canDrawOverlays(context)

    /** Mag de app na het opstarten zelf naar voren komen? */
    fun canAutostart(context: Context) = isOwner(context) || isDefaultHome(context) || canDrawOverlays(context) ||
        Build.VERSION.SDK_INT < Build.VERSION_CODES.Q
}
