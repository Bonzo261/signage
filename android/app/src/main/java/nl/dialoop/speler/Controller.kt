package nl.dialoop.speler

import android.content.Context
import android.graphics.Bitmap
import android.net.Uri
import android.os.StatFs
import android.os.SystemClock
import android.util.Log
import android.webkit.WebSettings
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.exoplayer.ExoPlayer
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.net.Inet4Address
import java.net.NetworkInterface
import java.text.SimpleDateFormat
import java.time.ZoneId
import java.time.ZonedDateTime
import java.util.Date
import java.util.Locale

private const val TAG = "Dialoop"
private const val POLL_MS = 30_000L
private const val TICK_MS = 500L
private const val STALL_MS = 90_000L
/** Vertoningen melden we niet bij elk manifest; kent de server het nog niet, dan proberen we het later weer. */
private const val PLAYS_MS = 300_000L
private const val PLAYS_RETRY_MS = 3_600_000L

/** Wat de speler op het scherm zet. PlayerActivity doet dit; zonder activity loopt alleen de server-kant door. */
interface PlayerUi {
    fun showMessage(text: String, code: String)
    fun clearMessage()
    fun configureClock(enabled: Boolean, position: String, footerShas: Set<String>, screen: String, timezone: String, hiddenShas: Set<String> = emptySet())
    fun setCurrentClip(sha: String?)
    fun setRotation(rotation: String)
    fun showWeb(page: WebPage?)
    fun setTvOn(on: Boolean)
    fun screenshot(): Bitmap?
    fun restart()
}

/** De afspeellijst van dit moment met wat er op het scherm bij hoort; verandert er iets, dan zet de speler hem opnieuw klaar. */
private data class Playing(
    val clips: List<Clip>,
    val urgent: Boolean,
    val clockEnabled: Boolean,
    val clockPosition: String,
    val screen: String,
    val rotation: String,
)

/**
 * De hoofdlus van de speler, zoals player/signage_player/agent.py op de Pi:
 * aanmelden en koppelcode tonen, elke 30 seconden het manifest ophalen, clips downloaden met controle,
 * in een lus afspelen (nieuwe lijst na de huidige clip, spoedmelding meteen), live webpagina's,
 * klok, schema (beeld zwart daarbuiten), status en opdrachten op afstand.
 * Draait op de hoofdthread; netwerk en bestanden gaan via Dispatchers.IO.
 */
class Controller(private val context: Context) {
    val store = Store(context)
    private val scope = MainScope()
    private var started = false
    var ui: PlayerUi? = null
        private set

    var player: ExoPlayer = newPlayer()
        private set

    /** Een Android-apparaat heeft (bijna) altijd een WebView; zonder WebView melden we alleen video. */
    val webCapable: Boolean = runCatching { WebSettings.getDefaultUserAgent(context); true }.getOrDefault(false)
    private val capabilities = if (webCapable) "video,web,pin,planning,plays" else "video,pin,planning,plays"
    /** Hier en niet in het scherm zelf, zodat opnieuw openen geen nieuwe pogingen geeft. */
    val pinLock = PinLock()

    var manifest: Manifest? = store.loadManifest()
        private set
    var api: Api? = store.serverUrl?.let { Api(it, capabilities) }
        private set
    val updater = Updater(context, this)
    /** Wat er nu in de speler staat; null = opnieuw klaarzetten. */
    private var playing: Playing? = null
    private var removeFirstWhenAdvanced = false
    private var message: Pair<String, String>? = null
    var pairingCode: String? = null
        private set
    var lastError: String? = null
        private set
    private var lastOk: Long? = null
    private var commandDone: JSONObject? = null
    private var tvOn: Boolean? = null
    /** Tv met de hand aan of uit gezet: (aan?, wat het schema toen zei). Geldt tot het schema omslaat. */
    private var tvOverride: Pair<Boolean, Boolean>? = null
    private var pollJob: Job? = null
    private var lastPoll = 0L
    private var lastPosition = -1L
    private var lastPositionItem = -1
    private var stalledSince: Long? = null
    private var errorAt = 0L
    /** Het scherm als het echt te zien is; staat er een andere app voor of is het toestel in slaap, dan null. */
    var visibleUi: PlayerUi? = null
    /** De dia die nu speelt, voor de telling als hij is uitgespeeld. */
    private var currentSlide: Clip? = null
    private var nextPlays = 0L

    private fun newPlayer(): ExoPlayer = ExoPlayer.Builder(context).build().apply {
        repeatMode = Player.REPEAT_MODE_ALL
        volume = 0f
        addListener(object : Player.Listener {
            override fun onMediaItemTransition(mediaItem: MediaItem?, reason: Int) {
                // Alleen als de vorige clip helemaal is uitgespeeld, niet als wij de lijst vervangen.
                if (reason == Player.MEDIA_ITEM_TRANSITION_REASON_AUTO || reason == Player.MEDIA_ITEM_TRANSITION_REASON_REPEAT) countPlay()
                currentSlide = mediaItem?.localConfiguration?.tag as? Clip
                // Na het uitspelen van de laatste clip van de oude lijst: die clip weghalen.
                if (removeFirstWhenAdvanced && currentMediaItemIndex > 0) {
                    removeFirstWhenAdvanced = false
                    removeMediaItem(0)
                }
                ui?.setCurrentClip(mediaItem?.mediaId)
            }

            override fun onPlayerError(error: PlaybackException) {
                Log.w(TAG, "Afspelen mislukt", error)
                lastError = "Afspelen mislukt: ${error.errorCodeName}"
                errorAt = SystemClock.elapsedRealtime()
                playing = null // apply() zet de lijst na een pauze opnieuw klaar
            }
        })
    }

    private fun countPlay() {
        val slide = currentSlide ?: return
        val m = manifest ?: return
        if (visibleUi != null && tvOn != false) store.playLog.count(slide, ZonedDateTime.now(zone(m)).toLocalDate())
    }

    fun start() {
        if (started) return
        started = true
        scope.launch { loop() }
    }

    fun attach(ui: PlayerUi) {
        this.ui = ui
        message?.let { ui.showMessage(it.first, it.second) } ?: ui.clearMessage()
        current()?.let {
            configureClock(it)
            ui.setRotation(it.rotation)
        }
        tvOn?.let { ui.setTvOn(it) }
        ui.setCurrentClip(player.currentMediaItem?.mediaId)
        start()
    }

    fun detach(ui: PlayerUi) {
        if (this.ui === ui) this.ui = null
    }

    // ---------- Instellingen ----------

    fun setServerUrl(url: String) {
        store.serverUrl = url
        api = Api(store.serverUrl!!, capabilities)
        repair()
    }

    /** Opnieuw koppelen: geheim en manifest vergeten, nieuwe koppelcode halen. */
    fun repair() {
        store.forgetPairing()
        manifest = null
        pairingCode = null
        lastError = null
        stopPlayback()
        lastPoll = 0
    }

    fun statusLabel(): String = when {
        api == null -> "Geen server ingesteld"
        pairingCode != null -> "Wacht op koppelen (code $pairingCode)"
        manifest != null -> "Gekoppeld als \"${manifest?.name ?: "?"}\", speelt af"
        else -> "Verbinden met de server"
    } + (lastOk?.let { "\nLaatst contact: " + SimpleDateFormat("dd-MM-yyyy HH:mm:ss", Locale.ROOT).format(Date(it)) } ?: "") +
        (lastError?.let { "\nFout: $it" } ?: "")

    // ---------- Lus ----------

    private suspend fun loop() {
        while (true) {
            try {
                val now = SystemClock.elapsedRealtime()
                if (pollJob?.isActive != true && (lastPoll == 0L || now - lastPoll >= POLL_MS)) {
                    lastPoll = now
                    pollJob = scope.launch { poll() }
                }
                apply()
                applySchedule()
                syncWeb()
                checkPlayback()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                Log.e(TAG, "Fout in de hoofdlus", e)
            }
            delay(TICK_MS)
        }
    }

    private suspend fun poll() {
        savePlays()
        val api = api
        if (api == null) {
            show("Geen server ingesteld.\nDruk op OK (of MENU) op de afstandsbediening, of houd het scherm 3 seconden ingedrukt, en vul het serveradres in.")
            return
        }
        val m: Manifest
        try {
            m = withContext(Dispatchers.IO) {
                if (store.secret == null) {
                    val reg = api.register()
                    store.secret = reg.getString("secret")
                    store.playerId = reg.optString("playerId")
                    Log.i(TAG, "Aangemeld als speler ${store.playerId}")
                }
                api.manifest(store.secret!!)
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: ApiError) {
            if (e.status == 401) {
                Log.w(TAG, "Server kent deze speler niet meer; opnieuw aanmelden")
                repair()
                return
            }
            lastError = "Serverfout ${e.status}"
            offlineNotice()
            return
        } catch (e: Exception) {
            lastError = "Server niet bereikbaar: ${e.message}".take(200)
            Log.w(TAG, lastError!!)
            offlineNotice()
            return
        }
        if (api !== this.api) return // serveradres is intussen gewijzigd
        lastOk = System.currentTimeMillis()
        lastError = null
        // Meteen, ook als het downloaden straks mislukt: de beheerder ziet deze pincode nu al bij Spelers.
        store.settingsPin = if (m.active) m.settingsPin else null

        if (!m.active) {
            manifest = null
            store.saveManifest(null)
            stopPlayback()
            ui?.configureClock(false, "top-right", emptySet(), "liggend", "Europe/Amsterdam")
            pairingCode = m.pairingCode
            show("Voer deze code in bij Spelers in de beheeromgeving van Dialoop.\n\nInstellen: druk op OK (of MENU), of houd het scherm 3 seconden ingedrukt.", m.pairingCode ?: "")
            return
        }
        pairingCode = null
        try {
            // Eerst wat er nu hoort te spelen; dan staat een wijziging of spoedmelding meteen op het scherm.
            downloadMissing(m.at(ZonedDateTime.now(zone(m))).clips)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            lastError = "Downloaden mislukt: ${e.message}".take(200)
            Log.w(TAG, lastError!!)
            sendStatus(m)
            return // vorige afspeellijst blijft spelen
        }
        manifest = m
        withContext(Dispatchers.IO) { store.saveManifest(m) }
        try {
            downloadMissing(m.allClips)
            withContext(Dispatchers.IO) { cleanup(m) }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            // Wat later aan de beurt is, komt bij een volgende poging; de oude clips blijven tot dan staan.
            lastError = "Downloaden mislukt: ${e.message}".take(200)
            Log.w(TAG, lastError!!)
        }
        sendPlays(m)
        handleCommand(m)
        sendStatus(m)
    }

    private suspend fun savePlays() {
        val text = store.playLog.snapshot() ?: return
        withContext(Dispatchers.IO) { runCatching { store.playLog.write(text) }.onFailure { Log.w(TAG, "Vertoningen bewaren mislukt", it) } }
    }

    /** Meldt hoe vaak de dia's zijn getoond; mislukt het, dan blijft het staan voor een volgende keer. */
    private suspend fun sendPlays(m: Manifest) {
        val api = api ?: return
        val secret = store.secret ?: return
        if (SystemClock.elapsedRealtime() < nextPlays) return
        val plays = store.playLog.pending()
        if (plays.length() == 0) return
        try {
            withContext(Dispatchers.IO) { api.reportPlays(secret, plays) }
        } catch (e: CancellationException) {
            throw e
        } catch (e: ApiError) {
            Log.i(TAG, "Server neemt de vertoningen niet aan: ${e.message}")
            nextPlays = SystemClock.elapsedRealtime() + PLAYS_RETRY_MS
            return
        } catch (e: Exception) {
            Log.d(TAG, "Vertoningen melden mislukt: ${e.message}")
            return
        }
        store.playLog.reported(plays, ZonedDateTime.now(zone(m)).toLocalDate())
        savePlays()
        // Na een tijd zonder internet kan er meer klaarstaan: dan meteen door bij het volgende manifest.
        nextPlays = SystemClock.elapsedRealtime() + if (plays.length() == PlayLog.MAX_ROWS) 0L else PLAYS_MS
    }

    private suspend fun downloadMissing(clips: List<Clip>) {
        val api = api ?: return
        val secret = store.secret ?: return
        withContext(Dispatchers.IO) {
            for (clip in clips) {
                val target = store.clipFile(clip.sha256)
                if (!target.exists()) {
                    Log.i(TAG, "Downloaden: ${clip.sha256.take(12)}")
                    api.download(clip.url, secret, target, clip.sha256)
                }
            }
        }
    }

    private fun cleanup(m: Manifest) {
        val keep = m.allClips.map { "${it.sha256}.mp4" }.toSet()
        // Een clip die nog speelt mag weg: Linux houdt het bestand leesbaar tot de speler het sluit.
        store.clipsDir.listFiles()?.forEach { if (it.name !in keep) it.delete() }
    }

    private fun offlineNotice() {
        if (manifest == null) {
            show("Geen verbinding met de server.\nControleer de wifi of het netwerk van dit apparaat.\nWifi wijzigen: tik op het scherm of druk op OK.\n\n${api?.baseUrl ?: ""}")
        }
    }

    private suspend fun sendStatus(m: Manifest) {
        val api = api ?: return
        val secret = store.secret ?: return
        val status = JSONObject()
            .put("clipSha", currentClip() ?: JSONObject.NULL)
            .put("tvOn", tvOn ?: JSONObject.NULL)
            .put("cached", m.allClips.count { store.clipFile(it.sha256).exists() })
            .put("total", m.allClips.size)
            .put("addresses", JSONArray(localAddresses().take(5)))
            .put("uptimeS", SystemClock.elapsedRealtime() / 1000)
            .put("diskFreeMb", runCatching { StatFs(store.clipsDir.path).availableBytes / (1024 * 1024) }.getOrDefault(0L))
            .put("error", lastError ?: JSONObject.NULL)
            .put("commandDone", commandDone ?: JSONObject.NULL)
        try {
            withContext(Dispatchers.IO) { api.report(secret, status) }
            commandDone = null
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Log.d(TAG, "Status melden mislukt: ${e.message}")
        }
    }

    // ---------- Opdrachten op afstand ----------

    private suspend fun handleCommand(m: Manifest) {
        val command = m.command ?: return
        if (command.id == store.lastCommand) return
        // Eerst onthouden, zodat een opdracht die de speler herstart niet steeds opnieuw gebeurt.
        store.lastCommand = command.id
        Log.i(TAG, "Opdracht van de beheerder: ${command.type}")
        var ok = true
        var msg: String? = null
        try {
            when (command.type) {
                "screenshot" -> takeScreenshot().let { (o, t) -> ok = o; msg = t }
                "clear-cache" -> {
                    stopPlayback()
                    withContext(Dispatchers.IO) { store.clipsDir.listFiles()?.forEach { it.delete() } }
                    downloadMissing(m.allClips)
                }
                "tv-on", "tv-off" -> setTvOverride(command.type == "tv-on")
                "restart", "reboot" -> {
                    // Eerst melden; daarna is de speler even weg.
                    val reboot = command.type == "reboot"
                    if (reboot && !Kiosk.canReboot(context)) {
                        ok = false
                        msg = "Opnieuw opstarten kan alleen in kioskmodus (device owner); de app is wel herstart."
                    }
                    commandDone = JSONObject().put("id", command.id).put("ok", ok).put("message", msg ?: JSONObject.NULL)
                    sendStatus(m)
                    if (reboot && ok) {
                        Kiosk.reboot(context)
                    } else {
                        restart()
                    }
                    return
                }
                else -> {
                    ok = false
                    msg = "Onbekende opdracht: ${command.type}"
                }
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Log.w(TAG, "Opdracht ${command.type} mislukt", e)
            ok = false
            msg = (e.message ?: e.javaClass.simpleName).take(200)
        }
        commandDone = JSONObject().put("id", command.id).put("ok", ok).put("message", msg ?: JSONObject.NULL)
    }

    private suspend fun takeScreenshot(): Pair<Boolean, String?> {
        val bmp = ui?.screenshot() ?: return false to "Er staat geen speler op het scherm"
        val jpeg = withContext(Dispatchers.Default) {
            val scaled = if (bmp.width > 1920) Bitmap.createScaledBitmap(bmp, 1920, bmp.height * 1920 / bmp.width, true) else bmp
            var quality = 85
            var bytes: ByteArray
            do {
                val out = ByteArrayOutputStream()
                scaled.compress(Bitmap.CompressFormat.JPEG, quality, out)
                bytes = out.toByteArray()
                quality -= 15
            } while (bytes.size > 3_000_000 && quality > 20)
            bytes
        }
        withContext(Dispatchers.IO) { api!!.uploadScreenshot(store.secret!!, jpeg) }
        return true to null
    }

    /** Spelersoftware opnieuw starten: nieuwe videospeler, scherm opnieuw opbouwen, alles opnieuw laden. */
    fun restart() {
        Log.i(TAG, "Speler opnieuw starten")
        ui?.showWeb(null)
        player.release()
        player = newPlayer()
        playing = null
        message = null
        tvOn = null
        lastPoll = 0
        ui?.restart()
    }

    private fun setTvOverride(on: Boolean) {
        val m = manifest ?: return
        tvOverride = on to tvShouldBeOn(m.schedule, ZonedDateTime.now(zone(m)))
        applySchedule()
    }

    // ---------- Weergave ----------

    private fun show(text: String, code: String = "") {
        if (message != text to code) {
            message = text to code
            ui?.showMessage(text, code)
        }
    }

    private fun clearMessage() {
        if (message != null) {
            message = null
            ui?.clearMessage()
        }
    }

    private fun stopPlayback() {
        ui?.showWeb(null)
        player.stop()
        player.clearMediaItems()
        playing = null
        removeFirstWhenAdvanced = false
    }

    private fun currentClip(): String? =
        if (player.playbackState == Player.STATE_IDLE || player.mediaItemCount == 0) null else player.currentMediaItem?.mediaId

    private fun configureClock(m: Manifest) {
        ui?.configureClock(
            m.clockEnabled,
            m.clockPosition,
            m.clips.filter { it.footer }.map { it.sha256 }.toSet(),
            m.screen,
            m.timezone,
            m.clips.filter { !it.clock }.map { it.sha256 }.toSet(),
        )
    }

    private fun mediaItem(clip: Clip) =
        MediaItem.Builder().setMediaId(clip.sha256).setTag(clip).setUri(Uri.fromFile(store.clipFile(clip.sha256))).build()

    /** Het manifest met wat er op dit moment hoort te spelen en al binnen is. */
    private fun current(): Manifest? = manifest?.let { m ->
        val now = m.at(ZonedDateTime.now(zone(m))) { store.clipFile(it.sha256).exists() }
        now.copy(clips = now.clips.filter { store.clipFile(it.sha256).exists() })
    }

    private fun apply() {
        val m = current() ?: return
        val wanted = Playing(m.clips, m.urgent, m.clockEnabled, m.clockPosition, m.screen, m.rotation)
        if (wanted == playing) return
        // Na een afspeelfout even wachten, zodat een kapotte clip de speler niet laat rondtollen.
        if (SystemClock.elapsedRealtime() - errorAt < 5_000) return
        configureClock(m)
        ui?.setRotation(m.rotation)
        val clips = m.clips
        if (clips.isEmpty()) {
            stopPlayback()
            show("Er staan geen dia's aan voor dit scherm.")
        } else {
            clearMessage()
            val idle = player.mediaItemCount == 0 || player.playbackState == Player.STATE_IDLE || player.playbackState == Player.STATE_ENDED
            // Staat het beeld uit, dan ook: anders begint de ochtend met de rest van een oude clip.
            if (idle || m.urgent || playing?.urgent == true || tvOn == false) {
                // Een spoedmelding (of het einde ervan) gaat meteen in.
                player.setMediaItems(clips.map(::mediaItem))
                player.prepare()
                removeFirstWhenAdvanced = false
            } else {
                // Huidige clip laten uitspelen: de rest weg, nieuwe lijst erachter.
                val cur = player.currentMediaItemIndex
                if (cur + 1 < player.mediaItemCount) player.removeMediaItems(cur + 1, player.mediaItemCount)
                if (cur > 0) player.removeMediaItems(0, cur)
                player.addMediaItems(clips.map(::mediaItem))
                removeFirstWhenAdvanced = true
            }
            player.playWhenReady = tvOn != false
            Log.i(TAG, "Nieuwe afspeellijst: ${clips.size} clips${if (m.urgent) " (spoedmelding)" else ""}")
        }
        playing = wanted
    }

    private fun zone(m: Manifest): ZoneId = runCatching { ZoneId.of(m.timezone) }.getOrDefault(ZoneId.systemDefault())

    private fun applySchedule() {
        val m = manifest ?: return
        val scheduled = tvShouldBeOn(m.schedule, ZonedDateTime.now(zone(m)))
        var should = scheduled
        tvOverride?.let { (on, whenSet) ->
            if (whenSet == scheduled) should = on else tvOverride = null
        }
        if (should != tvOn) {
            Log.i(TAG, "Beeld ${if (should) "aan" else "uit"}")
            tvOn = should
            player.playWhenReady = should
            ui?.setTvOn(should)
        }
    }

    private fun syncWeb() {
        val m = current()
        // Live webpagina's alleen liggend; staand krijgt de speler de momentopname.
        val page = if (webCapable && m != null && tvOn != false && message == null && m.screen == "liggend") {
            val sha = currentClip()
            m.clips.firstOrNull { it.sha256 == sha }?.web
        } else {
            null
        }
        ui?.showWeb(page)
    }

    /** Start het afspelen opnieuw als het beeld stilstaat terwijl er iets hoort te spelen. */
    private fun checkPlayback() {
        val shouldPlay = manifest != null && tvOn != false && player.playWhenReady && player.mediaItemCount > 0
        val pos = player.currentPosition
        val item = player.currentMediaItemIndex
        if (!shouldPlay || pos != lastPosition || item != lastPositionItem) {
            lastPosition = pos
            lastPositionItem = item
            stalledSince = null
            return
        }
        val now = SystemClock.elapsedRealtime()
        val since = stalledSince ?: now.also { stalledSince = it }
        if (now - since > STALL_MS) {
            Log.w(TAG, "Beeld staat al ${STALL_MS / 1000} seconden stil; opnieuw laden")
            stalledSince = null
            stopPlayback()
        }
    }

    companion object {
        fun localAddresses(): List<String> = runCatching {
            NetworkInterface.getNetworkInterfaces().toList()
                .filter { it.isUp && !it.isLoopback }
                .flatMap { it.inetAddresses.toList() }
                .filterIsInstance<Inet4Address>()
                .map { it.hostAddress ?: "" }
                .filter { it.isNotEmpty() }
        }.getOrDefault(emptyList())
    }
}
