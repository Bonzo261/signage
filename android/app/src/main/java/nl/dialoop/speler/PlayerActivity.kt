package nl.dialoop.speler

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.TextureView
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.view.WindowManager
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import kotlin.math.roundToInt

/**
 * Het scherm van de speler: video, live webpagina, klok en meldingen in een 16:9-vlak.
 * Instellingen: MENU, of OK lang indrukken, of het scherm 3 seconden aanraken. Bij een melding
 * (koppelcode, geen server) is OK of één tik genoeg.
 */
class PlayerActivity : Activity(), PlayerUi {
    private lateinit var controller: Controller
    private lateinit var stage: Stage
    private lateinit var video: TextureView
    private var web: WebView? = null
    private lateinit var clock: ClockView
    private lateinit var messageView: MessageView
    private lateinit var black: View
    private var webUrl: String? = null
    private var webZoom = 1.0
    private var screenWake: PowerManager.WakeLock? = null
    private val openSettingsLater = Runnable { openSettings() }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        controller = (application as App).controller
        handleProvisioning(intent)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)

        val root = FrameLayout(this).apply { setBackgroundColor(Color.BLACK) }
        stage = Stage(this)
        video = TextureView(this)
        clock = ClockView(this)
        messageView = MessageView(this).apply { visibility = View.GONE }
        black = View(this).apply {
            setBackgroundColor(Color.BLACK)
            visibility = View.GONE
        }
        stage.addView(video, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
        stage.addView(clock, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
        stage.addView(messageView, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
        stage.addView(black, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
        root.addView(stage, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT, android.view.Gravity.CENTER))
        setContentView(root)

        controller.player.setVideoTextureView(video)
        controller.attach(this)
        PlayerService.start(this)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handleProvisioning(intent)
    }

    /** Serveradres meegeven bij het starten: adb shell am start -n nl.dialoop.speler/.PlayerActivity --es server https://... */
    private fun handleProvisioning(intent: Intent?) {
        val url = intent?.getStringExtra("server")?.trim()
        if (!url.isNullOrEmpty() && url != controller.store.serverUrl) controller.setServerUrl(url)
    }

    override fun onStart() {
        super.onStart()
        controller.visibleUi = this
    }

    override fun onStop() {
        if (controller.visibleUi === this) controller.visibleUi = null
        super.onStop()
    }

    override fun onResume() {
        super.onResume()
        hideSystemBars()
        Kiosk.enterIfOwner(this)
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) hideSystemBars()
    }

    override fun onDestroy() {
        controller.detach(this)
        controller.player.clearVideoTextureView(video)
        web?.destroy()
        web = null
        screenWake?.takeIf { it.isHeld }?.release()
        super.onDestroy()
    }

    @Suppress("DEPRECATION")
    private fun hideSystemBars() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            window.insetsController?.let {
                it.hide(WindowInsets.Type.systemBars())
                it.systemBarsBehavior = WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            }
        } else {
            window.decorView.systemUiVisibility = (View.SYSTEM_UI_FLAG_FULLSCREEN or View.SYSTEM_UI_FLAG_HIDE_NAVIGATION or
                View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY or View.SYSTEM_UI_FLAG_LAYOUT_STABLE or
                View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN or View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION)
        }
    }

    // ---------- Naar de instellingen ----------

    private fun openSettings() {
        startActivity(Intent(this, SettingsActivity::class.java))
    }

    private fun isOk(keyCode: Int) =
        keyCode == KeyEvent.KEYCODE_DPAD_CENTER || keyCode == KeyEvent.KEYCODE_ENTER || keyCode == KeyEvent.KEYCODE_NUMPAD_ENTER

    override fun onKeyDown(keyCode: Int, event: KeyEvent): Boolean {
        if (keyCode == KeyEvent.KEYCODE_MENU || keyCode == KeyEvent.KEYCODE_SETTINGS) {
            openSettings()
            return true
        }
        if (isOk(keyCode)) {
            if (messageView.visibility == View.VISIBLE) {
                openSettings()
            } else {
                event.startTracking()
            }
            return true
        }
        return super.onKeyDown(keyCode, event)
    }

    override fun onKeyLongPress(keyCode: Int, event: KeyEvent): Boolean {
        if (isOk(keyCode)) {
            openSettings()
            return true
        }
        return super.onKeyLongPress(keyCode, event)
    }

    @SuppressLint("GestureBackNavigation")
    @Deprecated("Terugknop doet niets: de speler blijft op het scherm")
    override fun onBackPressed() {
        // Bewust leeg: met de terugknop verdwijnt de speler niet van de tv.
    }

    override fun dispatchTouchEvent(ev: MotionEvent): Boolean {
        when (ev.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                if (messageView.visibility == View.VISIBLE) {
                    openSettings()
                } else {
                    stage.postDelayed(openSettingsLater, 3_000)
                }
            }
            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> stage.removeCallbacks(openSettingsLater)
        }
        // Aanraken gaat niet naar de webpagina: niemand moet per ongeluk de dia kunnen bedienen.
        return true
    }

    // ---------- PlayerUi ----------

    override fun showMessage(text: String, code: String) {
        messageView.set(text, code)
        messageView.visibility = View.VISIBLE
    }

    override fun clearMessage() {
        messageView.visibility = View.GONE
    }

    override fun configureClock(enabled: Boolean, position: String, footerShas: Set<String>, screen: String, timezone: String, hiddenShas: Set<String>) {
        clock.configure(enabled, position, footerShas, screen, timezone, hiddenShas)
    }

    override fun setRotation(rotation: String) {
        val wanted = Kiosk.orientation(rotation)
        if (requestedOrientation != wanted) requestedOrientation = wanted
    }

    override fun setCurrentClip(sha: String?) {
        clock.setCurrent(sha)
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun webView(): WebView = web ?: WebView(this).also { w ->
        w.setBackgroundColor(Color.BLACK)
        w.visibility = View.INVISIBLE
        w.isFocusable = false
        w.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            mediaPlaybackRequiresUserGesture = false
            useWideViewPort = false
            loadWithOverviewMode = false
            builtInZoomControls = false
            displayZoomControls = false
        }
        w.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = false
        }
        w.webChromeClient = object : WebChromeClient() {
            override fun onProgressChanged(view: WebView, newProgress: Int) {
                // Pas tonen als de pagina er staat; tot dan blijft de momentopname zichtbaar.
                if (newProgress >= 100 && webUrl != null) view.visibility = View.VISIBLE
            }
        }
        // Boven de video, onder klok en meldingen.
        stage.addView(w, 1, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
        web = w
    }

    override fun showWeb(page: WebPage?) {
        if (page == null) {
            if (webUrl != null) {
                webUrl = null
                web?.let {
                    it.visibility = View.INVISIBLE
                    it.loadUrl("about:blank")
                }
            }
            return
        }
        if (page.url == webUrl && page.zoom == webZoom) return
        val w = webView()
        webUrl = page.url
        webZoom = page.zoom
        w.visibility = View.INVISIBLE
        // De pagina krijgt een venster van 1920x1080 CSS-pixels (gedeeld door zoom), net als op de Pi.
        val width = stage.width.takeIf { it > 0 } ?: resources.displayMetrics.widthPixels
        w.setInitialScale((100.0 * width / 1920.0 * page.zoom).roundToInt().coerceAtLeast(1))
        w.loadUrl(page.url)
    }

    override fun setTvOn(on: Boolean) {
        black.visibility = if (on) View.GONE else View.VISIBLE
        val lp = window.attributes
        if (on) {
            window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            lp.screenBrightness = WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE
            wakeScreen()
        } else {
            // Buiten het schema: zwart, zo donker mogelijk, en het scherm mag uit (een Android TV gaat dan in standby).
            window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            lp.screenBrightness = WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_OFF
        }
        window.attributes = lp
    }

    @Suppress("DEPRECATION")
    private fun wakeScreen() {
        val pm = getSystemService(POWER_SERVICE) as PowerManager
        if (pm.isInteractive) return
        val lock = screenWake ?: pm.newWakeLock(
            PowerManager.SCREEN_BRIGHT_WAKE_LOCK or PowerManager.ACQUIRE_CAUSES_WAKEUP or PowerManager.ON_AFTER_RELEASE,
            "dialoop:scherm-aan",
        ).also { screenWake = it }
        lock.acquire(10_000)
    }

    override fun screenshot(): Bitmap? {
        if (stage.width == 0 || stage.height == 0) return null
        val bmp = Bitmap.createBitmap(stage.width, stage.height, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bmp)
        canvas.drawColor(Color.BLACK)
        for (i in 0 until stage.childCount) {
            val child = stage.getChildAt(i)
            if (child.visibility != View.VISIBLE) continue
            if (child is TextureView) {
                // Een TextureView tekent niet mee op een gewoon canvas; zijn beeld apart ophalen.
                child.getBitmap(stage.width, stage.height)?.let { canvas.drawBitmap(it, 0f, 0f, null) }
            } else {
                canvas.save()
                canvas.translate(child.left.toFloat(), child.top.toFloat())
                child.draw(canvas)
                canvas.restore()
            }
        }
        return bmp
    }

    override fun restart() {
        controller.detach(this)
        controller.player.clearVideoTextureView(video)
        recreate()
    }
}
