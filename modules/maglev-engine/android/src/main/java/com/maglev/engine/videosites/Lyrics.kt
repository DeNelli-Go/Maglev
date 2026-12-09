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
 * Only for music ([isMusic]): a talk, a vlog or a lecture with subtitles is not a song, and its title is not sent
 * anywhere. Best effort: anything that goes wrong is "no lyrics". Blocking network: call it on an IO thread. Nothing
 * here logs a title or an artist.
 */
object Lyrics {
    /** How Maglev names itself to LRCLIB, as its docs ask: the app and where it lives. */
    const val USER_AGENT = "Maglev (https://github.com/Kaos599/Maglev)"
    private const val API = "https://lrclib.net/api/get"
    private const val TIMEOUT_MS = 8000
    /** The whole LRCLIB lookup, every query included, ends by this; what hasn't answered by then is no lyrics. */
    const val LOOKUP_DEADLINE_MS = 10_000L
    /** A record carries the lyrics twice plus a YAML copy; more than this is not a lyrics record. */
    private const val MAX_RESPONSE = 1024 * 1024

    /** The tag writers leave out longer lyrics (64 KB in Rust), so longer ones are dropped here already. */
    const val MAX_BYTES = 64 * 1024

    /** Fewer lines than this is a caption track with a few notes on it, not a song's words. */
    private const val MIN_LINES = 4

    /**
     * Sites whose pages are songs, so a save from them is music even when the read names no track, artist or album.
     * JioSaavn as in constants/videoHosts.json, YouTube Music as in SignInSites, SoundCloud and the other music stores
     * yt-dlp reads. A host matches itself and its subdomains.
     */
    private val MUSIC_HOSTS = listOf(
        "music.youtube.com", "jiosaavn.com", "saavn.com", "soundcloud.com", "bandcamp.com", "audiomack.com",
        "mixcloud.com", "deezer.com", "music.apple.com", "tidal.com", "music.amazon.com", "napster.com",
    )

    /** True when [url] is a page on a music site ([MUSIC_HOSTS]). */
    internal fun isMusicHost(url: String?): Boolean {
        val host = url?.let { Regex("""^https?://(?:[^/?#@]*@)?([^/?#:]+)""", RegexOption.IGNORE_CASE).find(it.trim()) }
            ?.groupValues?.get(1)?.lowercase()?.trimEnd('.')?.removePrefix("www.")?.removePrefix("m.") ?: return false
        return MUSIC_HOSTS.any { host == it || host.endsWith(".$it") }
    }

    /**
     * Whether a save is a song: the read named its track, artist or album (yt-dlp's `track`, `artist`/`artists`,
     * `album`; an uploader alone is not an artist), or the page is on a music site. Anything else gets no lyrics work at
     * all: no subtitles fetched, no LRCLIB request, nothing written.
     */
    fun isMusic(track: String?, artist: String?, album: String?, pageUrl: String?): Boolean =
        !track.isNullOrBlank() || !artist.isNullOrBlank() || !album.isNullOrBlank() || isMusicHost(pageUrl)

    /** What to ask for. [durationSec] is whole seconds, null when unknown. */
    data class Query(val track: String, val artist: String, val album: String?, val durationSec: Int?)

    /** Lyrics found: LRC with a timestamp on each line when [synced], else plain lines. */
    data class Found(val text: String, val synced: Boolean)

    /**
     * The questions to ask LRCLIB, best first, at most two, the last one without an album. The read's own song name and song artist ([track],
     * [songArtist]) come first when it has both. Then the title with [artist] (the song artist, else the uploader, which
     * loses a " - Topic" or "VEVO" ending), and a title like "Artist - Song (Official Video)" split into artist and song,
     * which is how most music videos are named.
     */
    fun queriesOf(title: String, artist: String, album: String, durationSec: Double?, track: String = "", songArtist: String = ""): List<Query> {
        val secs = durationSec?.takeIf { it >= 1 && it <= 3600 }?.roundToInt()
        val out = ArrayList<Query>(2)
        fun add(q: Query) {
            if (out.size < 2 && out.none { it.track.equals(q.track, true) && it.artist.equals(q.artist, true) }) out += q
        }
        val albumOrNull = album.trim().ifEmpty { null }
        val ownSong = track.trim()
        val ownArtist = songArtist.trim()
        if (ownSong.isNotEmpty() && ownArtist.isNotEmpty()) add(Query(ownSong, ownArtist, albumOrNull, secs))
        val song = cleanTitle(title)
        val who = cleanArtist(artist)
        if (song.isNotEmpty() && who.isNotEmpty()) add(Query(song, who, albumOrNull, secs))
        val dash = title.indexOf(" - ")
        if (dash > 0) {
            val left = cleanArtist(title.substring(0, dash))
            val right = cleanTitle(title.substring(dash + 3))
            if (left.isNotEmpty() && right.isNotEmpty()) add(Query(right, left, null, secs))
        }
        // LRCLIB misses a record whose album is named differently from the site's, so the last try names no album; the
        // duration stays, as it keeps a live take or a remix from matching.
        val last = out.lastOrNull()
        if (last?.album != null) {
            if (out.size == 2) out[1] = last.copy(album = null) else out += last.copy(album = null)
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

    /**
     * Asks LRCLIB each query in turn; the first record with words wins. An instrumental record ends the search. The
     * whole lookup ends by [LOOKUP_DEADLINE_MS]: each request gets only the time left, and one still reading then is
     * dropped.
     */
    fun lookup(queries: List<Query>, isCancelled: () -> Boolean = { false }, now: () -> Long = System::currentTimeMillis): Found? {
        val deadline = now() + LOOKUP_DEADLINE_MS
        for (q in queries) {
            if (isCancelled()) return null
            if (deadline - now() < MIN_REQUEST_MS) return null
            val body = get(urlOf(q), deadline, now) ?: continue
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

    /** Less time than this left is not worth a request. */
    private const val MIN_REQUEST_MS = 500L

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

    /** The body of a 200 answer by [deadline], or null for anything else (404 is "no record"). */
    private fun get(link: String, deadline: Long, now: () -> Long): String? = try {
        val left = (deadline - now()).coerceIn(1L, TIMEOUT_MS.toLong()).toInt()
        val conn = URL(link).openConnection() as HttpURLConnection
        conn.connectTimeout = left
        conn.readTimeout = left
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
                        if (out.size() > MAX_RESPONSE || now() > deadline) return@use
                    }
                }
                if (out.size() > MAX_RESPONSE || now() > deadline) null else out.toString("UTF-8")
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
    /** One whole-line cue in a single pair of brackets ("(applause)", "[Music]"); "(Ooh) hold on (hold on)" is words. */
    private val ONLY_BRACKETED = Regex("""^(\([^()]*\)|\[[^\[\]]*\])$""")
    private val ENTITY = Regex("""&(#[0-9]{1,7}|#[xX][0-9a-fA-F]{1,6}|[a-zA-Z]{2,8});""")
    private val NAMED = mapOf(
        "amp" to "&", "lt" to "<", "gt" to ">", "quot" to "\"", "apos" to "'", "nbsp" to " ",
        "hellip" to "…", "mdash" to "—", "ndash" to "–", "lsquo" to "‘", "rsquo" to "’", "ldquo" to "“", "rdquo" to "”",
    )

    /**
     * HTML character references in a caption line as text: numeric ones (`&#39;`, `&#x2019;`) and the common named ones.
     * An unknown name or a code point that isn't a character stays as it was.
     */
    internal fun decodeEntities(s: String): String = ENTITY.replace(s) { m ->
        val e = m.groupValues[1]
        when {
            e.startsWith("#x") || e.startsWith("#X") -> codePointText(e.substring(2).toIntOrNull(16)) ?: m.value
            e.startsWith("#") -> codePointText(e.substring(1).toIntOrNull()) ?: m.value
            else -> NAMED[e] ?: m.value
        }
    }

    private fun codePointText(cp: Int?): String? =
        if (cp == null || cp == 0 || cp > 0x10FFFF || cp in 0xD800..0xDFFF) null else String(Character.toChars(cp))

    private val LRC_STAMP = Regex("""^(\s*\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?])+""")
    /** LRC's own header keys only: a section line such as "[Chorus: Drake]" is part of the words. */
    private val LRC_META = Regex("""^\s*\[(?:ar|ti|al|au|by|re|ve|length|offset|#):[^\]]*]\s*$""", RegexOption.IGNORE_CASE)

    /**
     * The words of LRC as plain lines, for the tags inside the file: many players show an unsynced lyrics tag as it is,
     * timestamps included. Timestamps and LRC's own header lines (`[ar:…]`, `[length:…]`) go; plain text is returned
     * unchanged.
     */
    fun plainOf(lyrics: String): String =
        lyrics.replace("\r\n", "\n").split('\n')
            .filterNot { LRC_META.matches(it) }
            .map { LRC_STAMP.replace(it, "").trim() }
            .joinToString("\n")
            .trim()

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
                .map { decodeEntities(TAGS.replace(it, "")).replace(MUSIC_MARKS, "").replace(Char(0xA0), ' ').trim() }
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
