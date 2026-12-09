package com.maglev.engine.videosites

import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.util.Locale
import kotlin.math.abs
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

    /**
     * What to ask for. [durationSec] is whole seconds, null when unknown. [nearSec], when set, is the read's own length: a
     * record whose `duration` is more than [MAX_OFF_SEC] from it is not this song (a query without a length has no
     * other check).
     */
    data class Query(val track: String, val artist: String, val album: String?, val durationSec: Int?, val nearSec: Int? = null)

    /** How far a record's length may be from the read's when the query sent none. */
    const val MAX_OFF_SEC = 3.0

    /** Lyrics found: LRC with a timestamp on each line when [synced], else plain lines. */
    data class Found(val text: String, val synced: Boolean)

    /**
     * A short-video site's name for a clip's own sound ("original sound - name", "som original"): the whole name is the
     * placeholder, optionally followed by " - " and the poster's handle. A song that only starts with these words
     * ("Original Sound of the Night") is a real name.
     */
    private val PLACEHOLDER = Regex(
        """^\s*(?:original\s+(?:sound|audio)|sonido\s+original|som\s+original|son\s+original|suono\s+originale|audio\s+original|originalton)(?:\s*[-–—]\s*\S.*)?\s*$""",
        RegexOption.IGNORE_CASE,
    )

    /** True when [name] is a placeholder a short-video site gives a clip's own sound, not a song name or an artist. */
    fun isPlaceholder(name: String?): Boolean = name != null && PLACEHOLDER.matches(name)

    /**
     * Where a featured performer starts in one artist text ("A feat. B", "A ft. B", "A (featuring B)"). Commas and "&" are
     * not cut: they are part of names such as "Tyler, The Creator" or "Simon & Garfunkel". A real list comes from
     * yt-dlp's `artists` ([VideoSiteInfo.leadArtistOf]).
     */
    private val FEATURING = Regex("""\s*[(\[]?\s*\b(?:feat\.?|ft\.|featuring)\s+""", RegexOption.IGNORE_CASE)

    /** The lead performer of one artist text: what comes before "feat.", "ft." or "featuring", else the whole text. */
    fun leadOf(artist: String): String = artist.split(FEATURING).firstOrNull { it.isNotBlank() }?.trim() ?: artist.trim()

    /**
     * The questions to ask LRCLIB, best first, at most three: the read's own song name and song artist ([track],
     * [songArtist], never the uploader) with its album when it names one; then the lead performer ([lead], the first of
     * yt-dlp's `artists`; [songArtist] cut at "feat." when blank) without the album; then that again without the length,
     * kept only when the record's length is within [MAX_OFF_SEC] of the read's. Only what the site's read gave: a title
     * the person typed or edited is never sent, and without both a song name and a song artist, or with a placeholder for
     * either ([isPlaceholder]), LRCLIB is not asked at all.
     */
    fun queriesOf(track: String, songArtist: String, lead: String, album: String, durationSec: Double?): List<Query> {
        val secs = durationSec?.takeIf { it >= 1 && it <= 3600 }?.roundToInt()
        val song = track.trim()
        val who = songArtist.trim()
        if (song.isEmpty() || who.isEmpty() || isPlaceholder(song) || isPlaceholder(who)) return emptyList()
        val first = lead.trim().ifEmpty { leadOf(who) }
        // LRCLIB files a song under its lead artist and one album, so a list of performers or an album named differently
        // from the site's misses; the length stays on that try, as it keeps a live take or a remix from matching. The last
        // try sends no length, for a site whose length is a little off LRCLIB's 2 seconds (an intro), and takes the
        // answer only within 3 seconds of the read's length, so a live take or a long video cut is still not matched.
        // Without a length the last two are the same question, asked once.
        return linkedSetOf(
            Query(song, who, album.trim().ifEmpty { null }, secs),
            Query(song, first, null, secs),
            Query(song, first, null, null, secs),
        ).toList()
    }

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
            val r = parse(body, q.nearSec)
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

    /**
     * One LRCLIB record: its synced lyrics, else its plain ones. Null when it has neither, can't be read, or [nearSec] is
     * set and its `duration` is missing or more than [MAX_OFF_SEC] from it.
     */
    internal fun parse(body: String, nearSec: Int? = null): Found? {
        val o = try { JSONObject(body) } catch (_: Exception) { return null }
        if (nearSec != null) {
            val d = o.optDouble("duration", Double.NaN)
            if (d.isNaN() || abs(d - nearSec) > MAX_OFF_SEC) return null
        }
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
