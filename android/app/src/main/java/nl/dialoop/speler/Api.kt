package nl.dialoop.speler

import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest

class ApiError(val status: Int, message: String) : IOException("$status: $message")

/** Praat met de server volgens docs/speler-api.md. Alle aanroepen blokkeren: gebruik ze buiten de hoofdthread. */
class Api(baseUrl: String, private val capabilities: String) {
    val baseUrl = baseUrl.trimEnd('/')

    private fun open(method: String, path: String, secret: String?, timeoutMs: Int): HttpURLConnection {
        val url = if (path.startsWith("http://") || path.startsWith("https://")) path else baseUrl + path
        val conn = URL(url).openConnection() as HttpURLConnection
        conn.requestMethod = method
        conn.connectTimeout = 15_000
        conn.readTimeout = timeoutMs
        conn.instanceFollowRedirects = true
        conn.setRequestProperty("x-agent-version", AGENT_VERSION)
        // Wat deze speler kan; zonder "web" laat de server webpagina's weg of stuurt alleen een momentopname.
        conn.setRequestProperty("x-player-capabilities", capabilities)
        if (secret != null) conn.setRequestProperty("authorization", "Bearer $secret")
        return conn
    }

    private fun check(conn: HttpURLConnection) {
        val code = conn.responseCode
        if (code !in 200..299) {
            val body = runCatching { conn.errorStream?.bufferedReader()?.readText() }.getOrNull().orEmpty()
            conn.disconnect()
            throw ApiError(code, body.take(200))
        }
    }

    private fun send(conn: HttpURLConnection, body: ByteArray, contentType: String) {
        conn.doOutput = true
        conn.setRequestProperty("content-type", contentType)
        conn.setFixedLengthStreamingMode(body.size)
        conn.outputStream.use { it.write(body) }
    }

    private fun json(method: String, path: String, secret: String?, body: JSONObject?, timeoutMs: Int = 15_000): String {
        val conn = open(method, path, secret, timeoutMs)
        try {
            if (body != null) send(conn, body.toString().toByteArray(), "application/json")
            check(conn)
            return conn.inputStream.bufferedReader().readText()
        } finally {
            conn.disconnect()
        }
    }

    fun register(): JSONObject =
        JSONObject(json("POST", "/api/player/register", null, JSONObject().put("agentVersion", AGENT_VERSION)))

    fun manifest(secret: String): Manifest = Manifest.parse(json("GET", "/api/player/manifest", secret, null))

    fun report(secret: String, status: JSONObject) {
        json("POST", "/api/player/status", secret, status, timeoutMs = 10_000)
    }

    /** Hoe vaak de dia's zijn getoond, als totaal per dag. */
    fun reportPlays(secret: String, plays: JSONArray) {
        json("POST", "/api/player/plays", secret, JSONObject().put("plays", plays))
    }

    fun uploadScreenshot(secret: String, jpeg: ByteArray) {
        val conn = open("POST", "/api/player/screenshot", secret, 30_000)
        try {
            send(conn, jpeg, "image/jpeg")
            check(conn)
        } finally {
            conn.disconnect()
        }
    }

    /** Welke versie van deze app de server aanbiedt; null als er geen APK op de server staat. */
    fun apkInfo(): ApkInfo? = try {
        ApkInfo.parse(json("GET", "/apk/versie", null, null))
    } catch (e: ApiError) {
        if (e.status == 404) null else throw e
    }

    /** Downloadt een clip (of de APK) naar [target] en controleert de SHA-256; bij een verkeerde checksum blijft er niets staan. */
    fun download(path: String, secret: String?, target: File, expectedSha: String) {
        val tmp = File(target.parentFile, target.name + ".part")
        val digest = MessageDigest.getInstance("SHA-256")
        val conn = open("GET", path, secret, 120_000)
        try {
            check(conn)
            conn.inputStream.use { input ->
                tmp.outputStream().use { out ->
                    val buf = ByteArray(1 shl 16)
                    while (true) {
                        val n = input.read(buf)
                        if (n < 0) break
                        digest.update(buf, 0, n)
                        out.write(buf, 0, n)
                    }
                }
            }
        } finally {
            conn.disconnect()
        }
        val sha = digest.digest().joinToString("") { "%02x".format(it) }
        if (sha != expectedSha) {
            tmp.delete()
            throw IOException("checksum klopt niet voor $path")
        }
        if (!tmp.renameTo(target)) {
            tmp.delete()
            throw IOException("kan ${target.name} niet opslaan")
        }
    }

    companion object {
        val AGENT_VERSION = "android-${BuildConfig.VERSION_NAME}"
    }
}
