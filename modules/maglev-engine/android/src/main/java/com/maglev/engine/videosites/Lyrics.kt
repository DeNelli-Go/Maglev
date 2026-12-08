package com.maglev.engine.videosites

import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.util.Locale
import kotlin.math.roundToInt

/**
 * Finds a song's words for an audio save: the site's own subtitles turned into LRC ([fromCaptions]), or LRCLIB
 * ([lookup], https://lrclib.net/docs: `GET /api/get` takes `track_name` and `artist_name`, and `album_name` and
 * `duration` in seconds when known; a record is only given when its duration is within 2 seconds; 404 when there is
 * none; the client names itself in the User-Agent). Free, no key.
 *
 * Best effort: anything that goes wrong is "no lyrics". Blocking network: call it on an IO thread. Nothing here logs
 * a title or an artist.
 */
object Lyrics {
    /** How Maglev names itself to LRCLIB, as its docs ask: the app and where it lives. */
    const val USER_AGENT = "Maglev (https://github.com/Kaos599/Maglev)"
    private const val API = "https://lrclib.net/api/get"
    private const val TIMEOUT_MS = 8000
    /** A record carries the lyrics twice plus a YAML copy; more than this is not a lyrics record. */
    private const val MAX_RESPONSE = 1024 * 1024

    /** The tag writers leave out longer lyrics (64 KB in Rust), so longer ones are dropped here already. */
    const val MAX_BYTES = 64 * 1024

    /** Fewer lines than this is a caption track with a few notes on it, not a song's words. */
    private const val MIN_LINES = 4

    /** What to ask for. [durationSec] is whole seconds, null when unknown. */
    data class Query(val track: String, val artist: String, val album: String?, val durationSec: Int?)

    /** Lyrics found: LRC with a timestamp on each line when [synced], else plain lines. */
    data class Found(val text: String, val synced: Boolean)

    /**
     * The questions to ask LRCLIB, best first, at most two. A song artist from the site is taken as it is; an uploader
     * loses a " - Topic" or "VEVO" ending. A title like "Artist - Song (Official Video)" gives a second try with the
     * artist and song from the title, which is how most music videos are named.
     */
    fun queriesOf(title: String, artist: String, album: String, durationSec: Double?): List<Query> {
        val secs = durationSec?.takeIf { it >= 1 && it <= 3600 }?.roundToInt()
        val out = ArrayList<Query>(2)
        val song = cleanTitle(title)
        val who = cleanArtist(artist)
        if (song.isNotEmpty() && who.isNotEmpty()) out += Query(song, who, album.trim().ifEmpty { null }, secs)
        val dash = title.indexOf(" - ")
        if (dash > 0) {
            val left = cleanArtist(title.substring(0, dash))
            val right = cleanTitle(title.substring(dash + 3))
            if (left.isNotEmpty() && right.isNotEmpty()) {
                val q = Query(right, left, null, secs)
                if (out.none { it.track.equals(q.track, true) && it.artist.equals(q.artist, true) }) out += q
            }
        }
        return out
    }

    /** "Song (Official Video) [4K] | Label" → "Song": bracketed parts and anything after a bar are dropped. */
    internal fun cleanTitle(s: String): String =
        s.substringBefore(" | ")
            .replace(Regex("""\s*[(\[【][^)\]】]*[)\]】]"""), "")
            .replace(Regex("""\s+"""), " ")
            .trim()

    /** "Band - Topic" or "BandVEVO" → "Band". */
    internal fun cleanArtist(s: String): String =
        s.trim()
            .removeSuffix(" - Topic")
            .replace(Regex("""\s*VEVO$"""), "")
            .trim()

    /** Asks LRCLIB each query in turn; the first record with words wins. An instrumental record ends the search. */
    fun lookup(queries: List<Query>, isCancelled: () -> Boolean = { false }): Found? {
        for (q in queries) {
            if (isCancelled()) return null
            val body = get(urlOf(q)) ?: continue
            val r = parse(body)
            if (r === INSTRUMENTAL) return null
            if (r != null) return r
        }
        return null
    }

    internal fun urlOf(q: Query): String {
        fun enc(s: String) = URLEncoder.encode(s, "UTF-8")
        val b = StringBuilder(API).append("?track_name=").append(enc(q.track)).append("&artist_name=").append(enc(q.artist))
        q.album?.let { b.append("&album_name=").append(enc(it)) }
        q.durationSec?.let { b.append("&duration=").append(it) }
        return b.toString()
    }

    private val INSTRUMENTAL = Found("", false)

    /** One LRCLIB record: its synced lyrics, else its plain ones. Null when it has neither or can't be read. */
    internal fun parse(body: String): Found? {
        val o = try { JSONObject(body) } catch (_: Exception) { return null }
        if (o.optBoolean("instrumental", false)) return INSTRUMENTAL
        fun text(key: String) = if (o.isNull(key)) null else o.optString(key, "").trim().takeIf { it.isNotEmpty() && it.toByteArray().size <= MAX_BYTES }
        text("syncedLyrics")?.let { return Found(it, true) }
        text("plainLyrics")?.let { return Found(it, false) }
        return null
    }

    /** The body of a 200 answer, or null for anything else (404 is "no record"). */
    private fun get(link: String): String? = try {
        val conn = URL(link).openConnection() as HttpURLConnection
        conn.connectTimeout = TIMEOUT_MS
        conn.readTimeout = TIMEOUT_MS
        conn.instanceFollowRedirects = false
        conn.setRequestProperty("User-Agent", USER_AGENT)
        conn.setRequestProperty("Accept", "application/json")
        try {
            if (conn.responseCode != 200) {
                null
            } else {
                val out = ByteArrayOutputStream()
                conn.inputStream.use { s ->
                    val buf = ByteArray(16 * 1024)
                    while (true) {
                        val n = s.read(buf)
                        if (n < 0) break
                        out.write(buf, 0, n)
                        if (out.size() > MAX_RESPONSE) return@use
                    }
                }
                if (out.size() > MAX_RESPONSE) null else out.toString("UTF-8")
            }
        } finally {
            conn.disconnect()
        }
    } catch (_: Throwable) {
        null
    }

    private val CUE_TIME = Regex("""^\s*((?:\d+:)?\d{1,2}:\d{2}[.,]\d{1,3})\s*-->""")
    private val TAGS = Regex("""<[^>]*>""")
    private val MUSIC_MARKS = Regex("""[♪♫♬♩]""")
    private val ONLY_BRACKETED = Regex("""^[(\[].*[)\]]$""")

    /**
     * A WebVTT or SRT subtitle file as synced LRC, or null when it doesn't read as a song's words: fewer than
     * [MIN_LINES] lines once music marks ("♪", "[Music]", "(applause)") and repeats are dropped.
     */
    fun fromCaptions(text: String): Found? {
        val lines = ArrayList<String>()
        val blocks = text.replace("\r\n", "\n").replace('\r', '\n').split(Regex("""\n\s*\n"""))
        var last: String? = null
        for (block in blocks) {
            val rows = block.split('\n')
            val at = rows.indexOfFirst { CUE_TIME.containsMatchIn(it) }
            if (at < 0) continue
            val ms = millisOf(CUE_TIME.find(rows[at])!!.groupValues[1]) ?: continue
            val words = rows.drop(at + 1)
                .map { TAGS.replace(it, "").replace(MUSIC_MARKS, "").replace("&amp;", "&").replace("&nbsp;", " ").trim() }
                .filter { it.isNotEmpty() && !ONLY_BRACKETED.matches(it) }
                .joinToString(" ")
                .replace(Regex("""\s+"""), " ")
                .trim()
            if (words.isEmpty() || words == last) continue
            last = words
            lines += "[" + stamp(ms) + "]" + words
        }
        if (lines.size < MIN_LINES) return null
        val lrc = lines.joinToString("\n")
        return if (lrc.toByteArray().size <= MAX_BYTES) Found(lrc, true) else null
    }

    /** "01:02:03.456", "02:03.456" or "02:03,456" as milliseconds. */
    internal fun millisOf(t: String): Long? {
        val parts = t.replace(',', '.').split(':')
        return try {
            val secs = parts.last().toDouble()
            val mins = parts[parts.size - 2].toLong()
            val hours = if (parts.size == 3) parts[0].toLong() else 0L
            ((hours * 3600 + mins * 60) * 1000 + (secs * 1000).roundToInt())
        } catch (_: Exception) {
            null
        }
    }

    /** LRC's "mm:ss.xx"; minutes go past 59 for a long track, as LRC readers expect. */
    internal fun stamp(ms: Long): String {
        val cs = ms / 10
        return String.format(Locale.ROOT, "%02d:%02d.%02d", cs / 6000, (cs / 100) % 60, cs % 100)
    }
}
