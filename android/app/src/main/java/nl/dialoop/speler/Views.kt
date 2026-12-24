package nl.dialoop.speler

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Typeface
import android.text.Layout
import android.text.StaticLayout
import android.text.TextPaint
import android.view.View
import android.widget.FrameLayout
import java.time.ZoneId
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter

/** De clips zijn 1920x1080. Alles wat de speler tekent, gebruikt die maten; dit vlak schaalt ze naar het scherm (16:9, gecentreerd). */
class Stage(context: Context) : FrameLayout(context) {
    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        val w = MeasureSpec.getSize(widthMeasureSpec)
        val h = MeasureSpec.getSize(heightMeasureSpec)
        var sw = w
        var sh = w * 9 / 16
        if (sh > h) {
            sh = h
            sw = h * 16 / 9
        }
        super.onMeasure(MeasureSpec.makeMeasureSpec(sw, MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(sh, MeasureSpec.EXACTLY))
    }
}

/**
 * Plek van de klok in het 1920x1080-beeld, zoals player/mpv/clock.lua hem tekent.
 * [rotation] in graden met de klok mee; [hAlign]/[vAlign]: -1 = links/boven, 0 = midden, 1 = rechts/onder.
 */
data class ClockSpec(val x: Float, val y: Float, val rotation: Float, val hAlign: Int, val vAlign: Int, val size: Float, val outline: Boolean)

private val PORTRAIT_CENTER = mapOf(
    "top-left" to (125f to 64f), "top-right" to (955f to 64f),
    "bottom-left" to (125f to 1856f), "bottom-right" to (955f to 1856f),
)

/** Hoogte van de balk onderin (server/src/templates.ts, FOOTER_H); een klok in een hoek onderin staat erboven. */
private const val BAR_H = 120f

/** Klein scherm: zoveel groter staat alles op de dia (server/src/templates.ts, SMALL_WIDTHS). */
private const val SMALL = 1.5f

fun clockSpec(position: String, screen: String, inBar: Boolean): ClockSpec {
    if (screen == "staand-rechtsom" || screen == "staand-linksom") {
        val footer = position == "footer" && inBar
        val (px, cy) = if (footer) 955f to 1860f else PORTRAIT_CENTER[position] ?: PORTRAIT_CENTER.getValue("bottom-right")
        val py = if (!footer && inBar && cy > 960f) cy - BAR_H else cy
        val size = if (footer) 56f else 64f
        // Staande dia (1080x1920) gedraaid in de clip: zie docs/speler-api.md.
        return if (screen == "staand-rechtsom") {
            ClockSpec(py, 1080f - px, -90f, 0, 0, size, !footer)
        } else {
            ClockSpec(1920f - py, px, 90f, 0, 0, size, !footer)
        }
    }
    val k = if (screen == "klein") SMALL else 1f
    if (position == "footer" && inBar) return ClockSpec(960f, 1080f - 60f * k, 0f, 0, 0, 56f * k, false)
    val bottom = 1080f - (32f + (if (inBar) BAR_H else 0f)) * k
    return when (position) {
        "top-left" -> ClockSpec(40f * k, 32f * k, 0f, -1, -1, 64f * k, true)
        "top-right" -> ClockSpec(1920f - 40f * k, 32f * k, 0f, 1, -1, 64f * k, true)
        "bottom-left" -> ClockSpec(40f * k, bottom, 0f, -1, 1, 64f * k, true)
        else -> ClockSpec(1920f - 40f * k, bottom, 0f, 1, 1, 64f * k, true)
    }
}

/**
 * Klok over de video: wit, met een donkere rand in een hoek (onderin boven de balk als de dia die heeft),
 * of zonder rand midden in de blauwe balk. Op dia's in hiddenShas staat hij uit.
 */
class ClockView(context: Context) : View(context) {
    private var on = false
    private var position = "top-right"
    private var footerShas: Set<String> = emptySet()
    private var hiddenShas: Set<String> = emptySet()
    private var screen = "liggend"
    private var zone: ZoneId = ZoneId.of("Europe/Amsterdam")
    private var currentSha: String? = null
    private val fmt = DateTimeFormatter.ofPattern("HH:mm")
    private val fill = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.WHITE
        typeface = Typeface.create("sans-serif", Typeface.BOLD)
    }
    private val stroke = Paint(fill).apply {
        color = Color.BLACK
        style = Paint.Style.STROKE
        strokeWidth = 8f
        strokeJoin = Paint.Join.ROUND
    }
    private val tick = object : Runnable {
        override fun run() {
            invalidate()
            postDelayed(this, 60_000 - System.currentTimeMillis() % 60_000 + 50)
        }
    }

    fun configure(enabled: Boolean, position: String, footerShas: Set<String>, screen: String, timezone: String, hiddenShas: Set<String> = emptySet()) {
        on = enabled
        this.position = position
        this.footerShas = footerShas
        this.hiddenShas = hiddenShas
        this.screen = screen
        zone = runCatching { ZoneId.of(timezone) }.getOrDefault(ZoneId.systemDefault())
        invalidate()
    }

    fun setCurrent(sha: String?) {
        if (sha != currentSha) {
            currentSha = sha
            if (on) invalidate()
        }
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        post(tick)
    }

    override fun onDetachedFromWindow() {
        removeCallbacks(tick)
        super.onDetachedFromWindow()
    }

    override fun onDraw(canvas: Canvas) {
        if (!on || width == 0 || (currentSha != null && currentSha in hiddenShas)) return
        val text = ZonedDateTime.now(zone).format(fmt)
        val spec = clockSpec(position, screen, currentSha != null && currentSha in footerShas)
        fill.textSize = spec.size
        stroke.textSize = spec.size
        val fm = fill.fontMetrics
        val w = fill.measureText(text)
        val h = fm.descent - fm.ascent
        val left = when (spec.hAlign) { -1 -> 0f; 0 -> -w / 2; else -> -w }
        val top = when (spec.vAlign) { -1 -> 0f; 0 -> -h / 2; else -> -h }
        canvas.save()
        canvas.scale(width / 1920f, height / 1080f)
        canvas.translate(spec.x, spec.y)
        canvas.rotate(spec.rotation)
        if (spec.outline) canvas.drawText(text, left, top - fm.ascent, stroke)
        canvas.drawText(text, left, top - fm.ascent, fill)
        canvas.restore()
    }
}

/** Melding over het hele scherm, zoals de koppelcode of "geen verbinding". */
class MessageView(context: Context) : View(context) {
    private var text = ""
    private var code = ""
    private val title = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.parseColor("#96D6F2")
        textSize = 44f
        typeface = Typeface.create("sans-serif", Typeface.BOLD)
        textAlign = Paint.Align.CENTER
    }
    private val codePaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.WHITE
        textSize = 220f
        letterSpacing = 0.12f
        typeface = Typeface.create("monospace", Typeface.BOLD)
        textAlign = Paint.Align.CENTER
    }
    private val body = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.WHITE
        textSize = 40f
        typeface = Typeface.create("sans-serif", Typeface.NORMAL)
    }

    init {
        setBackgroundColor(Color.parseColor("#0B1B2E"))
    }

    fun set(text: String, code: String) {
        this.text = text
        this.code = code
        invalidate()
    }

    override fun onDraw(canvas: Canvas) {
        if (width == 0) return
        canvas.save()
        canvas.scale(width / 1920f, height / 1080f)
        canvas.drawText("Dialoop", 960f, 120f, title)
        val layout = StaticLayout.Builder.obtain(text, 0, text.length, body, 1600)
            .setAlignment(Layout.Alignment.ALIGN_CENTER)
            .setLineSpacing(10f, 1f)
            .build()
        var y = if (code.isNotEmpty()) 260f else (1080f - layout.height) / 2
        if (code.isNotEmpty()) {
            canvas.drawText(code, 960f, y + 200f, codePaint)
            y += 320f
        }
        canvas.translate(160f, y)
        layout.draw(canvas)
        canvas.restore()
    }
}
