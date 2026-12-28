package nl.dialoop.speler

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZonedDateTime

class ScheduleTest {
    private val zone = ZoneId.of("Europe/Amsterdam")

    // 2026-12-14 is een maandag.
    private fun at(day: Int, h: Int, m: Int = 0) = ZonedDateTime.of(2026, 12, 13 + day, h, m, 0, 0, zone)

    @Test
    fun geenSchemaIsAltijdAan() {
        assertTrue(tvShouldBeOn(null, at(1, 3)))
    }

    @Test
    fun gewoneDag() {
        val s = TvSchedule("07:00", "21:30", setOf(1, 2, 3, 4, 5))
        assertFalse(tvShouldBeOn(s, at(1, 6, 59)))
        assertTrue(tvShouldBeOn(s, at(1, 7)))
        assertTrue(tvShouldBeOn(s, at(1, 21, 29)))
        assertFalse(tvShouldBeOn(s, at(1, 21, 30)))
        assertFalse(tvShouldBeOn(s, at(6, 12))) // zaterdag
    }

    @Test
    fun overMiddernachtHoortBijDeBegindag() {
        val s = TvSchedule("18:00", "02:00", setOf(5)) // alleen vrijdag
        assertTrue(tvShouldBeOn(s, at(5, 23)))
        assertTrue(tvShouldBeOn(s, at(6, 1, 59))) // zaterdagnacht, hoort bij vrijdag
        assertFalse(tvShouldBeOn(s, at(6, 2)))
        assertFalse(tvShouldBeOn(s, at(5, 1))) // vrijdagnacht hoort bij donderdag
    }
}

class ClockSpecTest {
    @Test
    fun inDeBalkMiddenOnderin() {
        val s = clockSpec("footer", "liggend", inBar = true)
        assertEquals(960f, s.x)
        assertEquals(1020f, s.y)
        assertFalse(s.outline)
    }

    @Test
    fun zonderBalkRechtsonder() {
        val s = clockSpec("footer", "liggend", inBar = false)
        assertEquals(1880f, s.x)
        assertEquals(1048f, s.y)
        assertEquals(1, s.hAlign)
        assertEquals(1, s.vAlign)
        assertTrue(s.outline)
    }

    @Test
    fun kleinSchermAnderhalfKeerZoGroot() {
        val bar = clockSpec("footer", "klein", inBar = true)
        assertEquals(960f, bar.x)
        assertEquals(990f, bar.y)
        assertEquals(84f, bar.size)
        val corner = clockSpec("bottom-right", "klein", inBar = true)
        assertEquals(1860f, corner.x)
        assertEquals(1080f - 48f - 180f, corner.y)
        assertEquals(96f, corner.size)
        assertEquals(60f, clockSpec("top-left", "klein", inBar = false).x)
    }

    @Test
    fun hoekOnderinStaatBovenDeBalk() {
        assertEquals(1048f - 120f, clockSpec("bottom-left", "liggend", inBar = true).y)
        assertEquals(1048f, clockSpec("bottom-left", "liggend", inBar = false).y)
        // Bovenin verandert niets door de balk.
        assertEquals(32f, clockSpec("top-right", "liggend", inBar = true).y)
    }

    @Test
    fun staandRechtsomDraaitMee() {
        // Punt (x, y) op de staande dia wordt (y, 1080 - x); tekst 90 graden linksom.
        val s = clockSpec("footer", "staand-rechtsom", inBar = true)
        assertEquals(1860f, s.x)
        assertEquals(125f, s.y)
        assertEquals(-90f, s.rotation)
    }

    @Test
    fun staandLinksomDraaitMee() {
        // Punt (x, y) wordt (1920 - y, x); tekst 90 graden rechtsom.
        val s = clockSpec("top-left", "staand-linksom", inBar = false)
        assertEquals(1920f - 64f, s.x)
        assertEquals(125f, s.y)
        assertEquals(90f, s.rotation)
    }
}

class ApkInfoTest {
    private val sha = "ab".repeat(32)

    @Test
    fun vergelijktDeVersiecode() {
        val info = ApkInfo.parse("""{"version":"dev.57","versionCode":57,"size":10,"sha256":"$sha","url":"/apk"}""")
        assertEquals(ApkInfo("dev.57", 57, sha, "/apk"), info)
        assertTrue(info.isNewerThan(56, "dev.56"))
        assertFalse(info.isNewerThan(57, "dev.57"))
        // Een oudere server biedt geen "update" naar een oudere app aan.
        assertFalse(info.isNewerThan(58, "dev.58"))
    }

    @Test
    fun zonderVersiecodeTeltDeNaam() {
        val info = ApkInfo.parse("""{"version":"0.6.0","versionCode":null,"size":10,"sha256":"$sha","url":"/apk"}""")
        assertNull(info.versionCode)
        assertTrue(info.isNewerThan(56, "0.5.0"))
        assertFalse(info.isNewerThan(56, "0.6.0"))
    }
}

class ManifestTest {
    @Test
    fun leestEenGekoppeldManifest() {
        val m = Manifest.parse(
            """
            {"state":"active","name":"Tv ingang","timezone":"Europe/Amsterdam","version":"v1","urgent":false,
             "clips":[{"id":"a","sha256":"aa","durationMs":10000,"url":"/api/player/clips/aa.mp4","footer":true,"clock":false},
                      {"id":"b","sha256":"bb","durationMs":20000,"url":"/api/player/clips/bb.mp4","footer":false,
                       "web":{"url":"https://example.org/","zoom":1.25}}],
             "clock":{"enabled":true,"position":"footer"},
             "schedule":{"on":"07:00","off":"21:30","days":[1,2,3]},
             "screen":"staand-rechtsom","rotation":"omgekeerd","command":{"id":"c1","type":"screenshot"},"agent":{}}
            """.trimIndent(),
        )
        assertTrue(m.active)
        assertEquals(2, m.clips.size)
        assertNull(m.clips[0].web)
        // Klok uit op deze dia; ontbreekt "clock", dan aan.
        assertFalse(m.clips[0].clock)
        assertTrue(m.clips[1].clock)
        assertEquals(WebPage("https://example.org/", 1.25), m.clips[1].web)
        assertTrue(m.clockEnabled)
        assertEquals("footer", m.clockPosition)
        assertEquals(setOf(1, 2, 3), m.schedule?.days)
        assertEquals("staand-rechtsom", m.screen)
        assertEquals("omgekeerd", m.rotation)
        assertEquals(Command("c1", "screenshot"), m.command)
    }

    @Test
    fun leestEenWachtendManifest() {
        val m = Manifest.parse("""{"state":"pending","pairingCode":"ABC234","agent":{}}""")
        assertFalse(m.active)
        assertEquals("ABC234", m.pairingCode)
        assertEquals("auto", m.rotation)
        assertTrue(m.clips.isEmpty())
        assertNull(m.schedule)
        assertNull(m.command)
    }
}

/** Dezelfde gevallen als de tests van de server en de Pi. */
class PlanTest {
    private val data by lazy {
        val name = "player/tests/planning-gevallen.json"
        val root = generateSequence(File("").absoluteFile) { it.parentFile }.first { File(it, name).exists() }
        JSONObject(File(root, name).readText())
    }
    private val plan by lazy { Manifest.parsePlan(data.getJSONObject("plan")) }

    @Test
    fun zelfdeKeuzeAlsServerEnPi() {
        val zone = ZoneId.of(data.getString("timezone"))
        val cases = data.getJSONArray("gevallen")
        for (i in 0 until cases.length()) {
            val c = cases.getJSONObject(i)
            val present = c.optJSONArray("binnen")?.let { a -> (0 until a.length()).map { a.getString(it) } }
            val got = resolvePlan(plan, Instant.parse(c.getString("nu")).atZone(zone)) { present == null || it.sha256 in present }
            val clips = c.getJSONArray("clips").let { a -> (0 until a.length()).map { a.getString(it) } }
            assertEquals(c.getString("naam"), Triple(c.getString("playlist"), clips, c.getBoolean("urgent")), Triple(got.playlist?.id, got.clips.map { it.sha256 }, got.urgent))
        }
    }

    @Test
    fun manifestNeemtKlokEnSchermstandVanDePresentatieOver() {
        val raw = JSONObject().put("state", "active").put("plan", data.getJSONObject("plan")).toString()
        val m = Manifest.parse(raw)
        val diner = m.at(Instant.parse("2026-12-23T17:00:00Z").atZone(ZoneId.of("Europe/Amsterdam")))
        assertEquals(listOf("dinerkaart"), diner.clips.map { it.sha256 })
        assertEquals("staand-linksom", diner.screen)
        assertFalse(diner.clockEnabled)
        // Bewaren: alles uit het plan, ook wat nu niet speelt.
        assertEquals(setOf("welkom", "ochtend", "kerst", "nacht", "alarm", "lunchkaart", "dinerkaart", "quiz"), m.allClips.map { it.sha256 }.toSet())
    }

    @Test
    fun oudereServerZonderPlan() {
        val m = Manifest.parse("""{"state":"active","clips":[{"id":"a","sha256":"aa","url":"x"}]}""")
        assertNull(m.plan)
        assertEquals(m, m.at(ZonedDateTime.now()))
        assertEquals(1, m.allClips.size)
    }
}

class PlayLogTest {
    private val day = LocalDate.of(2026, 12, 23)
    private val file = File.createTempFile("plays", ".json").apply { delete() }
    private fun clip(id: String) = Clip(id, "a", 5_000, "", false, null)

    @Test
    fun meldtHetTotaalVanDeDagEnOnthoudtWatErNogBijKomt() {
        val log = PlayLog(file)
        log.count(clip("s1"), day)
        val sent = log.pending()
        assertEquals("""[1,5000]""", sent.getJSONObject(0).let { "[${it.getInt("plays")},${it.getLong("ms")}]" })
        log.count(clip("s1"), day)
        log.reported(sent, day)
        val again = log.pending().getJSONObject(0)
        assertEquals("2026-12-23", again.getString("day"))
        assertEquals("s1", again.getString("slideId"))
        assertEquals(2, again.getInt("plays"))
        log.reported(log.pending(), day)
        assertEquals(0, log.pending().length())
    }

    @Test
    fun overleeftEenHerstartEnRuimtOudeDagenOp() {
        val log = PlayLog(file)
        log.count(clip("s1"), day)
        log.write(log.snapshot()!!)
        assertNull(log.snapshot())
        val restarted = PlayLog(file)
        restarted.count(clip("s1"), day)
        assertEquals(2, restarted.pending().getJSONObject(0).getInt("plays"))
        restarted.reported(restarted.pending(), day.plusDays(10))
        assertEquals("{}", restarted.snapshot())
        restarted.clear()
        assertFalse(file.exists())
    }
}

class WifiTest {
    @Test
    fun beveiligingUitDeGegevensVanAndroid() {
        assertEquals(WifiSecurity.PASSWORD, wifiSecurity("[WPA2-PSK-CCMP][ESS]"))
        assertEquals(WifiSecurity.PASSWORD, wifiSecurity("[WPA2-PSK+SAE-CCMP][ESS]"))
        assertEquals(WifiSecurity.OPEN, wifiSecurity("[ESS]"))
        assertEquals(WifiSecurity.UNSUPPORTED, wifiSecurity("[WPA2-EAP-CCMP][ESS]"))
        assertEquals(WifiSecurity.UNSUPPORTED, wifiSecurity("[RSN-SAE-CCMP][ESS]"))
        assertEquals(WifiSecurity.UNSUPPORTED, wifiSecurity("[WEP][ESS]"))
    }

    @Test
    fun elkNetwerkEenKeerSterksteBovenaan() {
        val found = listOf(
            WifiNetwork("Bad", -70, WifiSecurity.PASSWORD),
            WifiNetwork("", -30, WifiSecurity.PASSWORD),
            WifiNetwork("Gast", -50, WifiSecurity.OPEN),
            WifiNetwork("Bad", -40, WifiSecurity.PASSWORD),
        )
        assertEquals(listOf("Bad" to -40, "Gast" to -50), nearbyNetworks(found).map { it.ssid to it.level })
    }

    @Test
    fun naamEnWachtwoordControleren() {
        assertNull(wifiInputError("Gast", ""))
        assertNull(wifiInputError("Bad", "12345678"))
        assertTrue(wifiInputError(" ", "12345678") != null)
        assertTrue(wifiInputError("Bad", "1234567") != null)
        assertTrue(wifiInputError("é".repeat(17), "") != null)
    }
}

class PinLockTest {
    @Test
    fun naVijfFoutePogingenEenMinuutDicht() {
        val lock = PinLock()
        repeat(PinLock.MAX_FAILURES - 1) { assertFalse(lock.check("4827", "0000", 1_000)) }
        assertEquals(0, lock.blockedFor(1_000))
        assertFalse(lock.check("4827", "0000", 1_000))
        assertEquals(PinLock.BLOCK_MS, lock.blockedFor(1_000))
        // Ook de goede pincode gaat er dan even niet in.
        assertFalse(lock.check("4827", "4827", 2_000))
        assertTrue(lock.check("4827", "4827", 1_000 + PinLock.BLOCK_MS))
    }

    @Test
    fun goedePincodeZetDeTellerTerug() {
        val lock = PinLock()
        repeat(PinLock.MAX_FAILURES - 1) { lock.check("4827", "0000", 0) }
        assertTrue(lock.check("4827", "4827", 0))
        assertFalse(lock.check("4827", "0000", 0))
        assertEquals(0, lock.blockedFor(0))
    }
}

class ManifestPinTest {
    @Test
    fun pincodeUitHetManifest() {
        assertEquals("0427", Manifest.parse("""{"state":"active","settingsPin":"0427"}""").settingsPin)
        assertNull(Manifest.parse("""{"state":"active"}""").settingsPin)
    }
}
