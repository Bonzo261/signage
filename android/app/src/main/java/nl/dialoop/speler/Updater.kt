package nl.dialoop.speler

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.content.pm.PackageInstaller.SessionParams
import android.os.Build
import android.util.Log
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.File
import java.io.IOException

private const val TAG = "Dialoop"

/** De app die de server aanbiedt (GET /apk/versie). */
data class ApkInfo(val version: String, val versionCode: Long?, val sha256: String, val url: String) {
    /** Kent de server de versiecode niet, dan telt een andere naam als nieuw; na het downloaden volgt de echte controle. */
    fun isNewerThan(currentCode: Long, currentName: String) =
        if (versionCode != null) versionCode > currentCode else version != currentName

    companion object {
        fun parse(text: String): ApkInfo {
            val o = JSONObject(text)
            return ApkInfo(
                version = o.getString("version"),
                versionCode = if (o.isNull("versionCode")) null else o.getLong("versionCode"),
                sha256 = o.getString("sha256"),
                url = o.getString("url"),
            )
        }
    }
}

/**
 * De app bijwerken vanaf de eigen server: kijken of er een nieuwere APK is, downloaden, controleren en aan
 * Android geven. In kioskmodus, en meestal vanaf Android 12, installeert Android hem zonder vragen; anders toont
 * Android zelf een bevestiging. Android weigert een APK die met een andere sleutel is ondertekend.
 * Na het installeren start BootReceiver de speler weer (MY_PACKAGE_REPLACED). Gebruik dit op de hoofdthread.
 */
class Updater(private val context: Context, private val controller: Controller) {
    private val scope = MainScope()
    private var job: Job? = null
    private val apkFile = File(context.cacheDir, "update.apk")

    private var message = ""
        set(value) {
            field = value
            onChange?.invoke(value)
        }

    /** Het instellingenscherm luistert hier zolang het open staat. */
    var onChange: ((String) -> Unit)? = null
        set(value) {
            field = value
            value?.invoke(message)
        }

    fun check() = run(install = false)

    fun update() = run(install = true)

    private fun run(install: Boolean) {
        if (job?.isActive == true) return
        job = scope.launch {
            try {
                work(install)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                Log.w(TAG, "Bijwerken mislukt", e)
                message = (if (install) "Bijwerken mislukt: " else "Kan niet kijken of er een nieuwe versie is: ") + e.message
            }
        }
    }

    private suspend fun work(install: Boolean) {
        val api = controller.api
        if (api == null) {
            message = "Vul eerst het serveradres in."
            return
        }
        // Bij alleen kijken de vorige melding (zoals "geannuleerd") laten staan tot er een antwoord is.
        if (install || message.isEmpty()) message = "Kijken of er een nieuwe versie is…"
        val info = withContext(Dispatchers.IO) { api.apkInfo() }
        if (info == null) {
            message = "Er staat geen app op de server."
            return
        }
        if (!info.isNewerThan(BuildConfig.VERSION_CODE.toLong(), BuildConfig.VERSION_NAME)) {
            message = "De app is bijgewerkt (versie ${BuildConfig.VERSION_NAME})."
            return
        }
        if (!install) {
            message = "Versie ${info.version} staat klaar. Je hebt nu ${BuildConfig.VERSION_NAME}." +
                if (Kiosk.canAutostart(context)) "" else "\nLet op: open Dialoop na het bijwerken zelf weer, want automatisch starten staat nog niet aan."
            return
        }
        message = "Versie ${info.version} downloaden…"
        try {
            val newer = withContext(Dispatchers.IO) {
                api.download(info.url, null, apkFile, info.sha256)
                verify()
            }
            if (!newer) {
                message = "De app is bijgewerkt (versie ${BuildConfig.VERSION_NAME})."
                return
            }
            message = "Versie ${info.version} installeren…"
            withContext(Dispatchers.IO) { commit() }
        } finally {
            withContext(Dispatchers.IO) { apkFile.delete() }
        }
    }

    /** Is dit echt een nieuwere versie van deze app? */
    @Suppress("DEPRECATION")
    private fun verify(): Boolean {
        val pkg = context.packageManager.getPackageArchiveInfo(apkFile.path, 0)
            ?: throw IOException("het bestand van de server is geen geldige app")
        if (pkg.packageName != context.packageName) throw IOException("het bestand van de server is een andere app")
        val code = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) pkg.longVersionCode else pkg.versionCode.toLong()
        return code > BuildConfig.VERSION_CODE
    }

    private fun commit() {
        val installer = context.packageManager.packageInstaller
        // Resten van een eerdere poging (bijvoorbeeld een bevestiging die niemand beantwoordde) opruimen.
        installer.mySessions.forEach { runCatching { installer.abandonSession(it.sessionId) } }
        val params = SessionParams(SessionParams.MODE_FULL_INSTALL).apply {
            setAppPackageName(context.packageName)
            setSize(apkFile.length())
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                setRequireUserAction(SessionParams.USER_ACTION_NOT_REQUIRED)
            }
        }
        val id = installer.createSession(params)
        try {
            installer.openSession(id).use { session ->
                session.openWrite("dialoop.apk", 0, apkFile.length()).use { out ->
                    apkFile.inputStream().use { it.copyTo(out) }
                    session.fsync(out)
                }
                // Android vult de uitslag in deze intent in, dus hij moet aanpasbaar zijn.
                val mutable = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0
                val result = PendingIntent.getBroadcast(
                    context, 2, Intent(context, UpdateReceiver::class.java), mutable or PendingIntent.FLAG_UPDATE_CURRENT,
                )
                session.commit(result.intentSender)
            }
        } catch (e: Exception) {
            runCatching { installer.abandonSession(id) }
            throw e
        }
    }

    /** Uitslag van Android. Bij succes is deze app al vervangen en start de nieuwe versie. */
    fun onResult(intent: Intent) {
        val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
        val detail = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE)
        Log.i(TAG, "Bijwerken: status $status ${detail ?: ""}")
        when (status) {
            PackageInstaller.STATUS_SUCCESS -> Unit
            PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                message = "Bevestig het bijwerken op het scherm. Vraagt Android om toestemming voor onbekende apps, sta dat dan toe voor Dialoop. Sluit de app daarbij, open hem dan en kies nog een keer Bijwerken."
                @Suppress("DEPRECATION")
                val confirm = intent.getParcelableExtra<Intent>(Intent.EXTRA_INTENT) ?: return
                try {
                    context.startActivity(confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                } catch (e: Exception) {
                    Log.w(TAG, "Bevestiging openen mislukt", e)
                    message = "Bijwerken mislukt: Android kan de bevestiging niet tonen."
                }
            }
            PackageInstaller.STATUS_FAILURE_ABORTED -> message = "Het bijwerken is geannuleerd."
            PackageInstaller.STATUS_FAILURE_CONFLICT ->
                message = "Bijwerken mislukt: de nieuwe versie heeft een andere sleutel. Verwijder de app en installeer hem opnieuw via /apk."
            PackageInstaller.STATUS_FAILURE_STORAGE -> message = "Bijwerken mislukt: er is te weinig ruimte op dit apparaat."
            else -> message = "Bijwerken mislukt: ${detail ?: "Android weigert de installatie (status $status)"}"
        }
    }
}

class UpdateReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        (context.applicationContext as App).controller.updater.onResult(intent)
    }
}
