package com.maglev.engine.share

import java.net.URLDecoder
import java.net.URLEncoder

/**
 * Which links are Google Drive, MediaFire or OneDrive share links, a copy of the engine's rule
 * (native/maglev-core/src/http_dl/share_link.rs, `recognise` and `file_id_query`). The card needs the answer before it
 * asks the engine anything, and from Kotlin alone. All three copies (this one, the app's utils/linkRecognised.ts and
 * the engine's) are tested against one list, native/maglev-core/src/http_dl/fixtures/share/recognise.txt, so a change
 * to one that the others miss fails a test.
 */
object ShareHosts {
    enum class Kind { FILE, FOLDER, NOT_A_FILE }

    private class Parts(val host: String, val path: String, val segs: List<String>, val rawQuery: String?) {
        val first: String get() = segs.firstOrNull() ?: ""

        /** The first value of query field [name], decoded as a form (`+` is a space). */
        fun query(name: String): String? {
            val q = rawQuery ?: return null
            for (pair in q.split('&')) {
                val k = decode(pair.substringBefore('='))
                if (k == name) return decode(if (pair.contains('=')) pair.substringAfter('=') else "")
            }
            return null
        }
    }

    private val URL = Regex("^(https?)://([^/?#]*)([^?#]*)(?:\\?([^#]*))?", RegexOption.IGNORE_CASE)

    private fun parse(url: String): Parts? {
        val m = URL.find(url.trim()) ?: return null
        val host = m.groupValues[2].substringAfterLast('@').replace(Regex(":\\d*$"), "").lowercase().trimEnd('.')
        if (host.isEmpty()) return null
        val path = m.groupValues[3]
        val query = if (m.groups[4] != null) m.groupValues[4] else null
        return Parts(host, path, path.split('/').filter { it.isNotEmpty() }, query)
    }

    private fun decode(s: String): String = try {
        URLDecoder.decode(s, "UTF-8")
    } catch (e: IllegalArgumentException) {
        s
    }

    private fun driveIdOk(id: String) = id.length >= 10 && id.all { it in 'a'..'z' || it in 'A'..'Z' || it in '0'..'9' || it == '-' || it == '_' }

    private fun keyOk(k: String) = k.length >= 6 && k.all { it in 'a'..'z' || it in 'A'..'Z' || it in '0'..'9' }

    /** The Drive file id of a Drive link, or null. */
    private fun driveId(p: Parts): String? {
        if (p.first == "file") {
            val at = p.segs.indexOf("d")
            return if (at >= 0) p.segs.getOrNull(at + 1)?.takeIf(::driveIdOk) else null
        }
        if (p.first == "open" || p.first == "uc" || p.first == "download") return p.query("id")?.takeIf(::driveIdOk)
        return null
    }

    /** What the engine takes [url] for, or null when it is not a share link. */
    fun recognise(url: String): Kind? {
        val p = parse(url) ?: return null
        val first = p.first
        return when (p.host) {
            "drive.google.com", "docs.google.com", "drive.usercontent.google.com" -> {
                if ("folders" in p.segs || first == "folderview" || first == "embeddedfolderview") return Kind.FOLDER
                val exported = "export" in p.segs || "gviz" in p.segs || (p.segs.lastOrNull() == "pub" && p.query("output") != null)
                if (p.host == "docs.google.com" && !exported && first in GOOGLE_APPS) return Kind.NOT_A_FILE
                if (driveId(p) != null) Kind.FILE else null
            }
            "mediafire.com", "www.mediafire.com" -> {
                if (first == "folder") return Kind.FOLDER
                val page = when (first) {
                    "file", "file_premium", "download", "view" -> p.segs.getOrNull(1)?.let(::keyOk) == true
                    "" -> p.rawQuery?.let { keyOk(it.substringBefore('&')) } == true
                    else -> false
                }
                if (page) Kind.FILE else null
            }
            "1drv.ms" -> when {
                first == "f" -> Kind.FOLDER
                p.segs.size >= 2 -> Kind.FILE
                else -> null
            }
            "onedrive.live.com" -> {
                if (first == ":f:" || p.query("id")?.equals("root", ignoreCase = true) == true) return Kind.FOLDER
                val shared = first.startsWith(':') || first == "download" || first == "redir" || first == "embed" || p.query("resid") != null
                if (shared) Kind.FILE else null
            }
            else -> when {
                !p.host.endsWith(".sharepoint.com") -> null
                !(first.length == 3 && first.startsWith(':') && first.endsWith(':')) -> null
                first == ":f:" -> Kind.FOLDER
                else -> Kind.FILE
            }
        }
    }

    /** True for a share link (a file, a folder or a Google Docs file): the engine reads it, never the read for video. */
    fun isShareLink(url: String): Boolean = recognise(url) != null

    /**
     * The part of a share link's query that names its file (`id=` on Drive, MediaFire's `?KEY`, `resid=` on OneDrive)
     * when the path doesn't, as the engine keeps it in the downloads list's address. Null for any other link.
     */
    fun fileIdQuery(url: String): String? {
        if (recognise(url) != Kind.FILE) return null
        val p = parse(url) ?: return null
        val (name, value) = when (p.host) {
            "mediafire.com", "www.mediafire.com" -> {
                val key = p.rawQuery?.substringBefore('&') ?: return null
                return if (p.path.trim('/').isEmpty() && key.isNotEmpty()) key else null
            }
            "1drv.ms", "onedrive.live.com" -> "resid" to (p.query("resid") ?: return null)
            "drive.google.com", "docs.google.com", "drive.usercontent.google.com" -> "id" to (driveId(p) ?: return null)
            else -> "resid" to (p.query("resid") ?: return null)
        }
        if (p.path.contains(value)) return null
        return name + "=" + URLEncoder.encode(value, "UTF-8")
    }

    private val GOOGLE_APPS = setOf("document", "spreadsheets", "presentation", "forms")
}
