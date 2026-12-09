package com.maglev.engine.videosites

import java.text.ParsePosition
import java.text.SimpleDateFormat
import java.util.Locale
import java.util.TimeZone

/**
 * The cookies yt-dlp set while it read a page, kept per read and per media link, in memory only, so Maglev's
 * downloader can fetch that link the way yt-dlp would.
 *
 * Some sites only hand a media file to the session that read the page. TikTok signs each video link for the
 * `tt_chain_token` cookie its page set (the link even says `tk=tt_chain_token`), so the same link fetched without
 * that cookie gets 403. yt-dlp lists the cookies that apply to each format in the format's `cookies` field, already
 * scoped to that link's host. [VideoSites.trim] drops the field from what the app sees; this keeps it here instead,
 * and `EngineHost.addDownload` and `EngineHost.refreshDownloadUrl` hand it to Rust as per-host `Cookies` for a link
 * from a read (`fromRead`). Nothing is written to disk and nothing reaches JavaScript. After Android closes Maglev the
 * cookies are gone, and the download waits for a fresh read of its page, which brings new ones.
 *
 * One entry per read, not per link: a read lists dozens of links (every quality, its playlist), so a cap on links
 * would let one long read push out the cookies of a video read a minute earlier and not yet added. A playlist queue
 * reads its videos ahead of their adds, so the cap is on reads and well above a queue's run of reads.
 */
object ReadCookies {
    /** Longer than any read's links live (a TikTok link expires within hours), short enough to forget old sessions. */
    private const val TTL_MS = 6L * 60 * 60 * 1000
    /** Reads kept. A playlist queue's videos are read one by one before they are added; 64 covers a long run. */
    private const val MAX_READS = 64

    /** One `Cookie` header value for every host inside [host] (a host or a domain without its leading dot). */
    data class HostCookie(val host: String, val cookie: String)

    private class Entry(val links: Map<String, List<HostCookie>>, val at: Long)

    private var nextRead = 0L
    private val byRead = object : LinkedHashMap<Long, Entry>(16, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<Long, Entry>?): Boolean = size > MAX_READS
    }

    /**
     * Keeps the cookies one read gave, by link (each kept format's `url` and `manifest_url` to its `cookies` field).
     * Returns true when any link had cookies Maglev can send: such a read must not be served from a cache, since the
     * cookies live here and only here.
     */
    fun noteRead(fields: Map<String, String>, nowMs: Long = System.currentTimeMillis()): Boolean {
        val links = HashMap<String, List<HostCookie>>()
        for ((link, field) in fields) {
            if (field.isBlank()) continue
            val cookies = parse(field, link, nowMs / 1000)
            if (cookies.isNotEmpty()) links[link] = cookies
        }
        if (links.isEmpty()) return false
        synchronized(byRead) { byRead[nextRead++] = Entry(links, nowMs) }
        return true
    }

    /** The cookies noted for [link] by the newest read that listed it, or none (never read, too old, or Android closed Maglev since). */
    fun forLink(link: String, nowMs: Long = System.currentTimeMillis()): List<HostCookie> {
        synchronized(byRead) {
            byRead.entries.removeAll { nowMs - it.value.at > TTL_MS }
            // The newest read wins (its key is the highest): a read again of the same page brings the session's fresh cookies.
            val key = byRead.entries.filter { it.value.links.containsKey(link) }.maxOfOrNull { it.key } ?: return emptyList()
            // The lookup (`get`) marks the read as used, so a full map drops a read nobody asked for first.
            return byRead[key]?.links?.get(link) ?: emptyList()
        }
    }

    /** Forgets everything (tests). */
    internal fun clear() = synchronized(byRead) { byRead.clear() }

    /**
     * Adds the cookies noted for the download's links ([url], and both links of a joined pair in `parts`) to
     * `headers.Cookies` of the snake_case options going to Rust, for a link from a read only (`from_read`): a link
     * pasted or found in the browser never gets a read's cookies, even when a read once listed the same link. They go
     * first: Rust takes the longest matching host, and the first entry on a tie, and the link was signed for the
     * session that read it, not for the browser's.
     */
    fun addTo(opts: MutableMap<String, Any?>, url: String, nowMs: Long = System.currentTimeMillis()) {
        if (opts["from_read"] != true) return
        val links = ArrayList<String>()
        links += url
        (opts["parts"] as? Map<*, *>)?.let { parts ->
            for (side in listOf("video", "audio")) ((parts[side] as? Map<*, *>)?.get("url") as? String)?.let { links += it }
        }
        val ours = LinkedHashMap<String, String>()
        // Two links on one host (a joined pair) may carry different cookies: both go, the first link's value winning a name both have.
        // Rust keys `Cookies` by host, not by link, so one header serves both links; a site that signs each link for its
        // own value of one cookie name would need per-link cookies in the engine, which no site Maglev reads needs today.
        for (l in links) for (c in forLink(l, nowMs)) ours[c.host] = ours[c.host]?.let { joinCookies(it, c.cookie) } ?: c.cookie
        if (ours.isEmpty()) return
        val headers = LinkedHashMap<String, Any?>()
        (opts["headers"] as? Map<*, *>)?.forEach { (k, v) -> headers[k.toString()] = v }
        val merged = ArrayList<Any?>()
        for ((host, cookie) in ours) merged += linkedMapOf("host" to host, "cookie" to cookie)
        // The caller's own (the browser's sign-in) stay, after ours.
        val oldKey = headers.keys.firstOrNull { it.equals("Cookies", ignoreCase = true) }
        (oldKey?.let { headers.remove(it) } as? List<*>)?.let { merged.addAll(it) }
        headers["Cookies"] = merged
        opts["headers"] = headers
    }

    /** One `Cookie` header of [a]'s cookies, then those of [b] whose names [a] lacks. Values never hold `;` (`validValue`). */
    private fun joinCookies(a: String, b: String): String {
        val names = a.split("; ").map { it.substringBefore('=') }.toSet()
        val extra = b.split("; ").filter { it.isNotEmpty() && it.substringBefore('=') !in names }
        return if (extra.isEmpty()) a else (listOf(a) + extra).joinToString("; ")
    }

    /**
     * The attributes yt-dlp writes after each cookie (`YoutubeDL._calc_headers`: Domain, Path, Secure, Expires and
     * Version, spelled so), plus Max-Age. Each is read once per cookie and only in that spelling: any other
     * `name=value` is a cookie of that name (a cookie called `path`, or a second `Path` after its cookie's own), and so
     * is the first pair whatever its name: a site may call a cookie `SameSite` or `Comment`.
     */
    private val ATTRS = setOf("Domain", "Path", "Expires", "Max-Age", "Version")

    private class Parsed(val name: String, val value: String) {
        /** The cookie's domain without its leading dot, or null for the link's host. */
        var domain: String? = null
        /** True when the domain had a leading dot: the cookie goes to every host inside it, not one host only. */
        var wide = false
        var secure = false
        /** Unix seconds, or null for a cookie that lives as long as the session. */
        var expires: Long? = null
        var maxAge: Long? = null
        /** The attributes read for this cookie so far; a repeat starts a new cookie. */
        val attrs = HashSet<String>()
    }

    /**
     * yt-dlp's field is `name=value; Domain=.site; Path=/; Secure; Expires=<unix seconds>; name2=…`: each cookie is
     * followed by its own attributes. Gives one entry for [link]'s host with every cookie that applies to it. A cookie
     * whose Domain has a leading dot (Python's cookie jar keeps one for a cookie set for a whole site) also goes in an
     * entry for that domain, with the other cookies of that domain and its parents, so a redirect to a sibling host on
     * the same site still sends it the way a browser would; a cookie for one host never leaves that host. A cookie
     * whose domain doesn't cover the link's host, an expired one, and a Secure one on a plain http link are left out.
     */
    internal fun parse(field: String, link: String, nowSec: Long): List<HostCookie> {
        val host = hostOf(link) ?: return emptyList()
        val https = link.trim().startsWith("https://", ignoreCase = true)
        val all = ArrayList<Parsed>()
        for (raw in field.split(';')) {
            val part = raw.trim()
            if (part.isEmpty()) continue
            val eq = part.indexOf('=')
            val key = (if (eq < 0) part else part.substring(0, eq)).trim()
            val lower = key.lowercase()
            val cur = all.lastOrNull()
            if (eq < 0) {
                // A flag. Only Secure means anything here; HttpOnly and the like change nothing for a download.
                if (lower == "secure") cur?.secure = true
                continue
            }
            val v = part.substring(eq + 1).trim()
            if (cur != null && key in ATTRS && cur.attrs.add(key)) {
                when (key) {
                    "Domain" -> {
                        cur.wide = v.startsWith('.')
                        cur.domain = v.trimStart('.').lowercase().trimEnd('.').ifEmpty { null }
                    }
                    "Expires" -> cur.expires = expiresOf(v)
                    "Max-Age" -> cur.maxAge = v.toLongOrNull()
                }
                continue
            }
            if (key.isEmpty()) continue
            all += Parsed(key, unquote(v))
        }
        val ok = all.filter { c ->
            val d = c.domain ?: host
            // Max-Age wins over Expires (RFC 6265 5.3); zero or less means the site removed the cookie.
            val until = c.maxAge?.let { if (it <= 0) Long.MIN_VALUE else nowSec + it } ?: c.expires
            validName(c.name) && validValue(c.value) && (if (c.wide) inDomain(host, d) else host == d) &&
                (until == null || until > nowSec) && (!c.secure || https)
        }
        if (ok.isEmpty()) return emptyList()
        fun header(list: List<Parsed>): String {
            // A later cookie of the same name replaces an earlier one, as a jar would.
            val byName = LinkedHashMap<String, String>()
            for (c in list) byName[c.name] = c.value
            return byName.entries.joinToString("; ") { "${it.key}=${it.value}" }
        }
        val out = ArrayList<HostCookie>()
        out += HostCookie(host, header(ok))
        // Only a site-wide cookie needs an entry of its own: Rust sends an entry to the hosts inside it, and a host's own
        // entry already reaches the link.
        val domains = ok.filter { it.wide }.mapNotNull { it.domain }.filter { it != host }.distinct()
        for (d in domains) {
            val forD = ok.filter { c -> c.wide && c.domain != null && inDomain(d, c.domain!!) }
            if (forD.isNotEmpty()) out += HostCookie(d, header(forD))
        }
        return out
    }

    /**
     * An `Expires` value: unix seconds (what yt-dlp writes), or a cookie date as a server sends it (RFC 1123, the
     * older RFC 850 and asctime forms, and the dashed form browsers accept). Null when it can't be read: the cookie is
     * then kept for the session, as a jar does with a date it doesn't understand.
     */
    internal fun expiresOf(v: String): Long? {
        val s = v.trim().removeSurrounding("\"")
        s.toLongOrNull()?.let { return it }
        s.toDoubleOrNull()?.let { return it.toLong() }
        for (p in DATE_PATTERNS) {
            val f = SimpleDateFormat(p, Locale.US).apply {
                timeZone = TimeZone.getTimeZone("GMT")
                isLenient = false
            }
            val pos = ParsePosition(0)
            val d = f.parse(s, pos) ?: continue
            if (pos.index == s.length) return d.time / 1000
        }
        return null
    }

    private val DATE_PATTERNS = listOf(
        "EEE, dd MMM yyyy HH:mm:ss zzz",
        "EEE, dd-MMM-yyyy HH:mm:ss zzz",
        "EEEE, dd-MMM-yy HH:mm:ss zzz",
        "EEE, dd-MMM-yy HH:mm:ss zzz",
        "EEE MMM d HH:mm:ss yyyy",
    )

    /** Python's cookie quoting: `"…"` with `\"`, `\\` and `\ooo` (octal) escapes inside. */
    internal fun unquote(v: String): String {
        if (v.length < 2 || !v.startsWith('"') || !v.endsWith('"')) return v
        val s = v.substring(1, v.length - 1)
        val sb = StringBuilder(s.length)
        var i = 0
        while (i < s.length) {
            val ch = s[i]
            if (ch == '\\' && i + 1 < s.length) {
                val oct = if (i + 3 < s.length) s.substring(i + 1, i + 4) else ""
                if (oct.length == 3 && oct.all { it in '0'..'7' }) {
                    sb.append(oct.toInt(8).toChar())
                    i += 4
                } else {
                    sb.append(s[i + 1])
                    i += 2
                }
                continue
            }
            sb.append(ch)
            i++
        }
        return sb.toString()
    }

    private fun validName(n: String) = n.isNotEmpty() && n.all { it.code in 0x21..0x7e && it != '=' && it != ';' && it != ',' }
    private fun validValue(v: String) = v.all { it.code in 0x20..0x7e && it != ';' }

    private fun inDomain(host: String, domain: String): Boolean {
        val d = domain.lowercase()
        return host == d || host.endsWith(".$d")
    }

    // A media link may hold characters java.net.URI refuses (a raw `|`), so the host is read with a pattern.
    private val HOST = Regex("^[A-Za-z][A-Za-z0-9+.-]*://(?:[^/?#@]*@)?([^/?#:]+)")

    private fun hostOf(link: String): String? =
        HOST.find(link.trim())?.groupValues?.get(1)?.lowercase()?.trimEnd('.')?.ifEmpty { null }
}
