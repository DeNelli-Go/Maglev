package com.maglev.engine.videosites

import android.net.Uri
import android.os.SystemClock
import android.util.Log
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

/**
 * The title and channel of one YouTube video, before the full read finishes. YouTube publishes a small oEmbed page for
 * every public video (`/oembed?url=<watch link>&format=json`) that answers `title`, `author_name` and
 * `thumbnail_url` in a fraction of a second, without the JavaScript check a full read has to solve. A screen shows
 * these while the read runs; the qualities still come only from the read.
 *
 * Never throws. A private or removed video (400, 401, 403, 404), a timeout or any odd answer is null, and the screen
 * behaves as if there were no peek. Answers, and videos YouTube says it won't describe, are kept in memory by video id
 * for the session; a timeout or a dropped connection is not, so the next share asks again.
 */
object YouTubePeek {
    data class Peek(val title: String, val channel: String?, val thumbnail: String)

    /** Logcat tag shared with the read's timing line, so one filter shows both. */
    const val TIMING_TAG = "MaglevVideo"
    private const val TIMEOUT_MS = 3_000
    private const val MAX_BYTES = 64 * 1024
    private const val MAX_KEPT = 64
    private const val HOST = "youtube.com"

    /** A miss is kept too, so a private video isn't asked about again on every share. */
    private object Miss

    private val kept = object : LinkedHashMap<String, Any>(16, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, Any>?): Boolean = size > MAX_KEPT
    }

    /** The peek for [url], or null. Blocks for up to about 3 s per step (connect, then read): call it off the main thread. */
    fun peek(url: String?): Peek? {
        val id = VideoHosts.youTubeId(url) ?: return null
        synchronized(kept) { kept[id] }?.let { return it as? Peek }
        val started = SystemClock.elapsedRealtime()
        val got = try { fetch(id) } catch (t: Throwable) { null }
        val p = got as? Peek
        Log.i(TIMING_TAG, "peek $HOST ${SystemClock.elapsedRealtime() - started} ms " + if (p != null) "found" else "none")
        if (got != null) synchronized(kept) { kept[id] = got }
        return p
    }

    /** A [Peek], [Miss] when YouTube refused to describe the video, or null for anything that may work next time. */
    private fun fetch(id: String): Any? {
        val watch = "https://www.youtube.com/watch?v=$id"
        val c = URL("https://www.youtube.com/oembed?format=json&url=" + Uri.encode(watch)).openConnection() as HttpURLConnection
        c.connectTimeout = TIMEOUT_MS
        c.readTimeout = TIMEOUT_MS
        c.instanceFollowRedirects = false
        c.useCaches = false
        // No cookies: Maglev installs no CookieHandler, so this asks as nobody and never touches an account.
        c.setRequestProperty("User-Agent", "Maglev")
        c.setRequestProperty("Accept", "application/json")
        try {
            val code = c.responseCode
            if (code == 400 || code == 401 || code == 403 || code == 404) return Miss
            if (code != 200) return null
            val bytes = c.inputStream.use { s ->
                val out = java.io.ByteArrayOutputStream()
                val buf = ByteArray(8192)
                while (true) {
                    val n = s.read(buf)
                    if (n < 0) break
                    out.write(buf, 0, n)
                    if (out.size() > MAX_BYTES) return null
                }
                out.toByteArray()
            }
            return parse(id, String(bytes, Charsets.UTF_8)) ?: Miss
        } finally {
            c.disconnect()
        }
    }

    /** The peek in an oEmbed answer, or null when it has no title. */
    internal fun parse(id: String, body: String): Peek? {
        val o = JSONObject(body)
        val title = o.optString("title").trim().take(300)
        if (title.isEmpty()) return null
        val channel = o.optString("author_name").trim().take(200).ifEmpty { null }
        val thumb = o.optString("thumbnail_url").trim()
        val thumbHost = Uri.parse(thumb).host?.lowercase()
        val okThumb = thumb.startsWith("https://", ignoreCase = true) && thumbHost != null &&
            (thumbHost == "ytimg.com" || thumbHost.endsWith(".ytimg.com"))
        return Peek(title, channel, if (okThumb) thumb else "https://i.ytimg.com/vi/$id/hqdefault.jpg")
    }
}
