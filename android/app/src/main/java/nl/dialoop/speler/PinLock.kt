package nl.dialoop.speler

import android.content.Context
import android.graphics.Color
import android.graphics.Typeface
import android.os.SystemClock
import android.view.Gravity
import android.view.KeyEvent
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView

/** Controleert de pincode en houdt na te veel foute pogingen de invoer een tijdje tegen. Tijden in ms. */
class PinLock {
    private var failures = 0
    private var blockedUntil = 0L

    fun blockedFor(now: Long): Long = (blockedUntil - now).coerceAtLeast(0)

    fun check(pin: String, input: String, now: Long): Boolean {
        if (blockedFor(now) > 0) return false
        if (input == pin) {
            failures = 0
            return true
        }
        failures++
        if (failures >= MAX_FAILURES) {
            failures = 0
            blockedUntil = now + BLOCK_MS
        }
        return false
    }

    companion object {
        const val MAX_FAILURES = 5
        const val BLOCK_MS = 60_000L
    }
}

/**
 * Scherm met cijfertoetsen voor de pincode. Werkt met touch, met de pijltjes en OK van een afstandsbediening
 * en met cijfertoetsen, zodat er geen schermtoetsenbord nodig is.
 */
class PinView(
    context: Context,
    private val lock: PinLock,
    /** De pincode van dit moment; null als er geen meer is (speler ontkoppeld). */
    private val pin: () -> String?,
    private val onUnlock: () -> Unit,
    private val onCancel: () -> Unit,
) : LinearLayout(context) {
    private var input = ""
    private val dots = label("", 36f)
    private val note = label("", 16f).apply { setTextColor(Color.parseColor("#FFC9A3")) }
    private val density = resources.displayMetrics.density
    private val countdown = object : Runnable {
        override fun run() {
            val left = lock.blockedFor(SystemClock.elapsedRealtime())
            if (left > 0) {
                note.text = "Te vaak een verkeerde pincode. Probeer het over ${(left + 999) / 1000} seconden opnieuw."
                postDelayed(this, 1_000)
            } else {
                note.text = ""
            }
        }
    }

    init {
        // Altijd liggend: uitleg links, toetsen rechts. Zo past het ook op een klein scherm.
        orientation = HORIZONTAL
        gravity = Gravity.CENTER
        val pad = (16 * density).toInt()
        setPadding(pad, pad, pad, pad)

        val left = LinearLayout(context).apply {
            orientation = VERTICAL
            setPadding(0, 0, pad, 0)
        }
        left.addView(label("Pincode", 26f).apply { typeface = Typeface.DEFAULT_BOLD })
        left.addView(label("Je vindt de pincode in de beheeromgeving van Dialoop, bij Spelers.", 16f))
        left.addView(dots)
        left.addView(note)
        left.addView(button("Terug naar de speler") { onCancel() }, LayoutParams(WRAP_CONTENT, WRAP_CONTENT))
        addView(left, LayoutParams(0, WRAP_CONTENT, 1f))

        val keys = LinearLayout(context).apply { orientation = VERTICAL }
        val size = LayoutParams((72 * density).toInt(), (56 * density).toInt())
        for (row in listOf("123", "456", "789", " 0<")) {
            val line = LinearLayout(context).apply { isBaselineAligned = false }
            for (c in row) {
                line.addView(
                    when (c) {
                        ' ' -> TextView(context)
                        '<' -> button("⌫") { erase() }.apply { contentDescription = "Wissen" }
                        else -> button(c.toString()) { type(c) }.apply {
                            textSize = 22f
                            if (c == '5') post { requestFocus() }
                        }
                    },
                    LayoutParams(size),
                )
            }
            keys.addView(line)
        }
        addView(keys, LayoutParams(WRAP_CONTENT, WRAP_CONTENT))
        show()
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        countdown.run()
    }

    override fun onDetachedFromWindow() {
        removeCallbacks(countdown)
        super.onDetachedFromWindow()
    }

    /** Cijfertoetsen van een afstandsbediening of toetsenbord. */
    fun handleKey(keyCode: Int): Boolean {
        when (keyCode) {
            in KeyEvent.KEYCODE_0..KeyEvent.KEYCODE_9 -> type('0' + (keyCode - KeyEvent.KEYCODE_0))
            in KeyEvent.KEYCODE_NUMPAD_0..KeyEvent.KEYCODE_NUMPAD_9 -> type('0' + (keyCode - KeyEvent.KEYCODE_NUMPAD_0))
            KeyEvent.KEYCODE_DEL -> erase()
            else -> return false
        }
        return true
    }

    private fun type(digit: Char) {
        val wanted = pin() ?: return onUnlock()
        val now = SystemClock.elapsedRealtime()
        if (lock.blockedFor(now) > 0) return
        note.text = ""
        input += digit
        if (input.length >= wanted.length) {
            val ok = lock.check(wanted, input, now)
            input = ""
            if (ok) return onUnlock()
            note.text = "Verkeerde pincode"
            if (lock.blockedFor(now) > 0) {
                removeCallbacks(countdown)
                countdown.run()
            }
        }
        show()
    }

    private fun erase() {
        input = input.dropLast(1)
        show()
    }

    private fun show() {
        val length = pin()?.length ?: 4
        dots.text = "●".repeat(input.length) + "○".repeat((length - input.length).coerceAtLeast(0))
    }

    private fun label(value: String, size: Float) = TextView(context).apply {
        text = value
        textSize = size
        setTextColor(Color.WHITE)
        setPadding(0, 8, 0, 8)
    }

    private fun button(label: String, onClick: () -> Unit) = Button(context).apply {
        text = label
        isAllCaps = false
        setOnClickListener { onClick() }
    }
}
