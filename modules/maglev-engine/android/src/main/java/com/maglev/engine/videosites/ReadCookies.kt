package com.maglev.engine.videosites

/**
 * The cookies yt-dlp set while it read a page, kept per media link, in memory only, so Maglev's downloader can fetch
 * that link the way yt-dlp would.
 *
 * Some sites only hand a media file to the session that read the page. TikTok signs each video link for the
 * `tt_chain_token` cookie its page set (the link even says `tk=tt_chain_token`), so the same link fetched without
 * that cookie gets 403. yt-dlp lists the cookies that apply to each format in the format's `cookies` field, already
 * scoped to that link's host. [VideoSites.trim] drops the field from what the app sees; this keeps it here instead,
 * and `EngineHost.addDownload` and `EngineHost.refreshDownloadUrl` hand it to Rust as per-host `Cookies`. Nothing is
 * written to disk and nothing reaches JavaScript. After Android closes Maglev the cookies are gone, and the download
 * waits for a fresh read of its page, which brings new ones.
 */
object ReadCookies {
    /** Longer than any read's links live (a TikTok link expires within hours), short enough to forget old sessions. */
    private const val TTL_MS = 6L * 60 * 60 * 1000
    private const val MAX_LINKS = 256

    /** One `Cookie` header value for every host inside [host] (a host or a domain without its leading dot). */
    data class HostCookie(val host: String, val cookie: String)

    private class Entry(val cookies: List<HostCookie>, val at: Long)

    private val byLink = object : LinkedHashMap<String, Entry>(16, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, Entry>?): Boolean = size > MAX_LINKS
    }

    /** Keeps the cookies yt-dlp gave for [link] (its format's `cookies` field). A field with nothing usable is ignored. */
    fun note(link: String, field: String?, nowMs: Long = System.currentTimeMillis()) {
        if (field.isNullOrBlank()) return
        val cookies = parse(field, link, nowMs / 1000)
        if (cookies.isEmpty()) return
        synchronized(byLink) { byLink[link] = Entry(cookies, nowMs) }
    }

    /** The cookies noted for [link], or none (never read, too old, or Android closed Maglev since). */
    fun forLink(link: String, nowMs: Long = System.currentTimeMillis()): List<HostCookie> {
        synchronized(byLink) {
            val e = byLink[link] ?: return emptyList()
            if (nowMs - e.at > TTL_MS) {
                byLink.remove(link)
                return emptyList()
            }
            return e.cookies
        }
    }

    /** Forgets everything (tests). */
    internal fun clear() = synchronized(byLink) { byLink.clear() }

    /**
     * Adds the cookies noted for the download's links ([url], and both links of a joined pair in `parts`) to
     * `headers.Cookies` of the snake_case options going to Rust. They go first: Rust takes the longest matching host,
     * and the first entry on a tie, and the link was signed for the session that read it, not for the browser's.
     */
    fun addTo(opts: MutableMap<String, Any?>, url: String, nowMs: Long = System.currentTimeMillis()) {
        val links = ArrayList<String>()
        links += url
        (opts["parts"] as? Map<*, *>)?.let { parts ->
            for (side in listOf("video", "audio")) ((parts[side] as? Map<*, *>)?.get("url") as? String)?.let { links += it }
        }
        val ours = LinkedHashMap<String, String>()
        for (l in links) for (c in forLink(l, nowMs)) ours.putIfAbsent(c.host, c.cookie)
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

    private val ATTRS = setOf("domain", "path", "expires", "max-age", "version", "comment", "samesite", "priority", "port")
    private val FLAGS = setOf("secure", "httponly")

    private class Parsed(val name: String, val value: String) {
        var domain: String? = null
        var secure = false
        var expires = 0L
    }

    /**
     * yt-dlp's field is `name=value; Domain=.site; Path=/; Secure; Expires=<unix seconds>; name2=…`: each cookie is
     * followed by its own attributes. Gives one entry for [link]'s host with every cookie that applies to it, and one per
     * cookie domain with the cookies of that domain and its parents, so a redirect to a sibling host on the same site
     * still gets them. A cookie whose domain doesn't cover the link's host, an expired one, and a Secure one on a plain
     * http link are left out.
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
                if (lower == "secure") cur?.secure = true
                continue
            }
            val v = part.substring(eq + 1).trim()
            if (lower in ATTRS && cur != null) {
                when (lower) {
                    "domain" -> cur.domain = v.trimStart('.').lowercase().ifEmpty { null }
                    "expires" -> cur.expires = v.toLongOrNull() ?: 0L
                }
                continue
            }
            if (lower in FLAGS || key.isEmpty()) continue
            all += Parsed(key, unquote(v))
        }
        val ok = all.filter { c ->
            val d = c.domain ?: host
            validName(c.name) && validValue(c.value) && inDomain(host, d) &&
                (c.expires <= 0L || c.expires > nowSec) && (!c.secure || https)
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
        val domains = ok.mapNotNull { it.domain }.filter { it != host }.distinct()
        for (d in domains) {
            val forD = ok.filter { c -> c.domain != null && inDomain(d, c.domain!!) }
            if (forD.isNotEmpty()) out += HostCookie(d, header(forD))
        }
        return out
    }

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
