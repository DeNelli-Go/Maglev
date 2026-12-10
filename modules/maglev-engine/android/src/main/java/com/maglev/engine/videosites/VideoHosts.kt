package com.maglev.engine.videosites

import android.content.Context
import android.util.Log
import org.json.JSONObject

/**
 * The video sites Maglev reads, and which paths on them are one video. The list is `constants/videoHosts.json`, the
 * same file TypeScript imports; `plugins/withShareIntents.js` copies it into the APK's assets at prebuild, so the two
 * can't drift. A link on a known host whose path doesn't match (a channel, a profile, a feed) is not a video page and
 * takes the server check like any other link, so a shared channel never turns into Download for its newest video.
 */
object VideoHosts {
    /**
     * [music]: a music site, whose links open on Audio. [list]: the path of its album and playlist pages, which open Choose videos.
     * [query]: a pattern on the query string that also marks one video's page (VK opens a video over a feed as `?z=video-1_2`).
     */
    data class Host(val host: String, val name: String, val path: Regex, val music: Boolean = false, val list: Regex? = null, val query: Regex? = null)

    private const val ASSET = "videoHosts.json"
    private const val TAG = "MaglevVideoHosts"

    @Volatile private var cached: List<Host>? = null

    /** The list, longest host name first so `clips.twitch.tv` wins over `twitch.tv`. Empty when the asset can't be read. */
    fun all(context: Context): List<Host> {
        cached?.let { return it }
        val list = try {
            context.assets.open(ASSET).use { parse(it.readBytes().toString(Charsets.UTF_8)) }
        } catch (t: Throwable) {
            Log.w(TAG, "couldn't read $ASSET: ${t.javaClass.simpleName}")
            emptyList()
        }
        // An empty result means the asset couldn't be read (or held nothing): don't remember it, so the next call tries again.
        if (list.isNotEmpty()) cached = list
        return list
    }

    /** Parses the JSON file. A host whose path pattern is bad is skipped, never guessed; a bad `list` pattern only drops that field. */
    internal fun parse(text: String): List<Host> {
        val arr = JSONObject(text).optJSONArray("hosts") ?: return emptyList()
        val out = ArrayList<Host>()
        for (i in 0 until arr.length()) {
            val o = arr.optJSONObject(i) ?: continue
            val host = o.optString("host", "").lowercase()
            val path = o.optString("path", "")
            if (host.isEmpty() || path.isEmpty()) continue
            val re = try { Regex(path) } catch (e: Exception) { continue }
            val listText = o.optString("list", "")
            val list = if (listText.isEmpty()) null else try { Regex(listText) } catch (e: Exception) { null }
            val queryText = o.optString("query", "")
            val query = if (queryText.isEmpty()) null else try { Regex(queryText) } catch (e: Exception) { null }
            out += Host(host, o.optString("name", host), re, o.optBoolean("music", false), list, query)
        }
        return out.sortedByDescending { it.host.length }
    }

    /** The host part of an http(s) link, lowercased, without a user, port or trailing dot. Null for anything else. */
    fun hostOf(url: String?): String? {
        val m = Regex("^https?://(?:[^/?#@]*@)?(\\[[^\\]]+\\]|[^/?#:]+)", RegexOption.IGNORE_CASE).find(url?.trim() ?: return null) ?: return null
        return m.groupValues[1].lowercase().trimEnd('.').ifEmpty { null }
    }

    /** The path of an http(s) link, without the query or fragment. "/" when it has none. */
    fun pathOf(url: String): String {
        val m = Regex("^https?://[^/?#]+(/[^?#]*)?", RegexOption.IGNORE_CASE).find(url.trim())
        return m?.groupValues?.getOrNull(1)?.ifEmpty { null } ?: "/"
    }

    /** The query of an http(s) link, without the "?" or the fragment. Empty when it has none. */
    fun queryOf(url: String): String = url.trim().substringBefore('#').substringAfter('?', "")

    /**
     * Hosts whose links are posts of photos (and sometimes videos), so a failed read must not say "video". Mirrors
     * `isPostLink` in utils/videoSites.ts (the same sites in constants/videoHosts.json).
     */
    private val POST_HOSTS = listOf(
        "x.com", "twitter.com", "instagram.com", "reddit.com", "tumblr.com", "linkedin.com", "pinterest.com", "pin.it", "bsky.app", "flickr.com",
    )

    /** True for a link to a post site, so an error says "post" and not "video". */
    fun isPostLink(url: String?): Boolean {
        val h = hostOf(url) ?: return false
        return POST_HOSTS.any { h == it || h.endsWith(".$it") }
    }

    /** The known video site [url] is on, whatever its path. */
    fun siteOf(list: List<Host>, url: String?): Host? {
        val h = hostOf(url) ?: return null
        return list.firstOrNull { h == it.host || h.endsWith(".${it.host}") }
    }

    /** Second-level names that sit under a country code ("bbc.co.uk"), so the brand is the label before them. */
    private val SHARED_SECOND_LEVEL = setOf("co", "com", "org", "net", "gov", "edu", "ac")

    /**
     * The name of a site that isn't on the list, for the card. It comes from the page address the read settled on
     * ([webpageUrl]: "https://www.snapchat.com/spotlight/x" is "Snapchat"), else from [url]. When the generic reader found
     * the video ([extractorKey] "Generic"), or the read has not answered, no site-specific reader names it, so the host
     * stands in. Mirrors `siteDisplayName` in utils/videoSites.ts.
     */
    fun displayName(url: String, webpageUrl: String?, extractorKey: String?): String {
        val plain = hostOf(url)?.removePrefix("www.") ?: ""
        if (extractorKey.isNullOrEmpty() || extractorKey.startsWith("Generic", ignoreCase = true)) return plain
        val host = (hostOf(webpageUrl) ?: hostOf(url))?.removePrefix("www.") ?: return plain
        val labels = host.split('.').filter { it.isNotEmpty() }
        if (labels.isEmpty()) return plain
        var i = if (labels.size == 1) 0 else labels.size - 2
        if (labels.size > 2 && labels.last().length == 2 && labels[i] in SHARED_SECOND_LEVEL) i -= 1
        return labels[i].replaceFirstChar { it.uppercase() }
    }

    /** The site when [url] is one video's page on it (its path rule matches), else null. */
    fun videoPage(list: List<Host>, url: String?): Host? {
        val site = siteOf(list, url) ?: return null
        val u = url!!
        if (site.path.containsMatchIn(pathOf(u))) return site
        return if (site.query?.containsMatchIn(queryOf(u)) == true) site else null
    }

    fun videoPage(context: Context, url: String?): Host? = videoPage(all(context), url)

    /** The YouTube video id of a watch, shorts, live or youtu.be link, for the picture the card shows before the read. */
    fun youTubeId(url: String?): String? {
        val u = url?.trim() ?: return null
        val h = hostOf(u) ?: return null
        val id = when {
            h == "youtu.be" -> pathOf(u).trimStart('/').substringBefore('/')
            h == "youtube.com" || h.endsWith(".youtube.com") -> {
                val p = pathOf(u)
                Regex("^/(?:shorts|live)/([\\w-]+)").find(p)?.groupValues?.get(1)
                    ?: if (p.startsWith("/watch")) Regex("[?&]v=([\\w-]+)").find(u)?.groupValues?.get(1) else null
            }
            else -> null
        }
        return id?.takeIf { Regex("^[\\w-]{6,32}$").matches(it) }
    }

    /**
     * A link to a whole YouTube playlist (`/playlist?list=…`, or `/watch?list=…` with no `v=`), not an automatic mix
     * (`RD…`, except YouTube Music's curated `RDCLAK5uy` playlists). Mirrors `isYouTubePlaylistUrl` in `utils/videoPlaylist.ts`.
     */
    fun isYouTubePlaylist(url: String?): Boolean {
        val u = url?.trim() ?: return false
        val h = hostOf(u) ?: return false
        if (h != "youtube.com" && !h.endsWith(".youtube.com")) return false
        val path = pathOf(u)
        val watchWithoutVideo = Regex("^/watch/?$").matches(path) && Regex("[?&]v=[^&#]").find(u) == null
        if (!Regex("^/playlist/?$").matches(path) && !watchWithoutVideo) return false
        val list = Regex("[?&]list=([^&#]+)").find(u)?.groupValues?.get(1) ?: return false
        return list.isNotEmpty() && (!list.startsWith("RD", ignoreCase = true) || list.startsWith("RDCLAK5uy"))
    }

    private val VK_HOSTS = setOf("vk.com", "vk.ru", "vkvideo.ru")
    private val VK_PATH = Regex("^/(video|clip)(-?\\d+_\\d+)(?:_[\\w-]+)?/?$")
    private val VK_Z = Regex("(?:^|&)z=(video|clip)(-?\\d+_\\d+)")

    /**
     * A VK link to one video as the plain page yt-dlp reads: `vk.com/feed?z=video-1_2%2Fpl_cat` (the video opened over a
     * feed, wall or chat) and `vk.com/video-1_2_hash` become `https://vk.com/video-1_2` (`clip…` stays a clip). Any other
     * link comes back as it was. Mirrors `vkVideoLink` in utils/videoSites.ts.
     */
    fun vkVideoLink(url: String): String {
        val h = hostOf(url)?.removePrefix("www.")?.removePrefix("m.") ?: return url
        if (h !in VK_HOSTS) return url
        val m = VK_PATH.find(pathOf(url)) ?: VK_Z.find(queryOf(url)) ?: return url
        val plain = "https://vk.com/" + m.groupValues[1] + m.groupValues[2]
        return plain
    }

    /** True for instagram.com and its subdomains. */
    fun isInstagram(url: String?): Boolean {
        val h = hostOf(url) ?: return false
        return h == "instagram.com" || h.endsWith(".instagram.com")
    }

    /** True for pinterest.com and its subdomains (in.pinterest.com and so on), and its pin.it short links, which yt-dlp follows. */
    fun isPinterest(url: String?): Boolean {
        val h = hostOf(url) ?: return false
        return h == "pinterest.com" || h.endsWith(".pinterest.com") || h == "pin.it"
    }

    private fun isX(url: String): Boolean {
        val h = hostOf(url) ?: return false
        return h == "x.com" || h.endsWith(".x.com") || h == "twitter.com" || h.endsWith(".twitter.com")
    }

    private val IMG_INDEX = Regex("([?&])img_index=([^&#]*)&?")
    /** X's own link to one item of a post: `/status/<id>/photo/N` (or `/video/N`), N counting photos and videos alike. */
    private val X_ITEM = Regex("(/status(?:es)?/\\d+)/(?:photo|video)/(\\d+)/?(?=$|[?#])")

    /**
     * A photo's place in its post (1-based), from Instagram's own `img_index` on the link, or null when the link has none.
     * Each photo of a carousel is saved with the post link plus its place, so it can be read again by place, never by size.
     * Mirrors `photoPosition` in utils/videoSites.ts.
     */
    fun photoPosition(url: String?): Int? {
        val u = url ?: return null
        val v = (if (isX(u)) X_ITEM.find(u.substringBefore('#').substringBefore('?'))?.groupValues?.get(2) else null)
            ?: IMG_INDEX.find(u.substringBefore('#'))?.groupValues?.get(2) ?: return null
        return v.toIntOrNull()?.takeIf { it in 1..99 }
    }

    /** The post link without its `img_index`: what a photo's read is (the read cache then answers every photo of one post). */
    fun postLink(url: String): String {
        val hash = url.indexOf('#')
        val body = if (hash >= 0) url.substring(0, hash) else url
        val tail = if (hash >= 0) url.substring(hash) else ""
        val cut0 = IMG_INDEX.replace(body) { m -> if (m.value.endsWith("&")) m.groupValues[1] else "" }
        val cut = if (isX(url)) X_ITEM.replace(cut0) { m -> m.groupValues[1] } else cut0
        return cut.removeSuffix("?").removeSuffix("&") + tail
    }

    /** The post link of the photo at [position]: `?img_index=N` (or `&img_index=N`). Mirrors `photoLink`. */
    fun photoLink(url: String, position: Int): String {
        val post = postLink(url)
        val hash = post.indexOf('#')
        val body = if (hash >= 0) post.substring(0, hash) else post
        // On X the place is in the path, where yt-dlp reads it too (a video picked this way is read alone).
        if (isX(url)) {
            val q = body.indexOf('?')
            val path = (if (q >= 0) body.substring(0, q) else body).trimEnd('/')
            return "$path/photo/$position" + (if (q >= 0) body.substring(q) else "")
        }
        return body + (if (body.contains('?')) "&" else "?") + "img_index=$position"
    }

    /** True for any link on a music site (JioSaavn, YouTube Music, SoundCloud): the card opens on Audio. Mirrors `isMusicLink`. */
    fun isMusic(list: List<Host>, url: String?): Boolean = siteOf(list, url)?.music == true

    fun isMusic(context: Context, url: String?): Boolean = isMusic(all(context), url)

    /**
     * A music site's album or playlist page (a JioSaavn album, a YouTube Music album, a SoundCloud set). yt-dlp reads each
     * as a list of songs, so it opens Choose videos instead of saving only the first song. Mirrors `isSongListUrl`.
     */
    fun isSongList(list: List<Host>, url: String?): Boolean {
        val re = siteOf(list, url)?.list ?: return false
        return re.containsMatchIn(pathOf(url!!))
    }

    /** A link Choose videos opens: a YouTube playlist or a music site's album or list. Mirrors `isPlaylistUrl`. */
    fun isPlaylist(list: List<Host>, url: String?): Boolean = isYouTubePlaylist(url) || isSongList(list, url)

    fun isPlaylist(context: Context, url: String?): Boolean = isPlaylist(all(context), url)

    /** True for snapchat.com and its subdomains (story.snapchat.com, www.snapchat.com). */
    fun isSnapchat(url: String?): Boolean {
        val h = hostOf(url) ?: return false
        return h == "snapchat.com" || h.endsWith(".snapchat.com")
    }

    private val SNAP_SPOTLIGHT = Regex("^/(?:@[^/]+/)?spotlight/([\\w-]+)")
    private val SNAP_SHORT = Regex("^/t/[\\w-]+")

    /** A `snapchat.com/t/…` share link, which only redirects to the real page. */
    fun isSnapchatShort(url: String?): Boolean = isSnapchat(url) && hostOf(url) != "story.snapchat.com" && SNAP_SHORT.containsMatchIn(pathOf(url!!))

    /**
     * The Spotlight video page yt-dlp's Snapchat reader knows (`snapchat.com/spotlight/<id>`), also from the newer
     * `/@user/spotlight/<id>` form it doesn't match. Null for any other Snapchat page.
     */
    fun snapchatSpotlight(url: String?): String? {
        if (!isSnapchat(url) || hostOf(url) == "story.snapchat.com") return null
        val id = SNAP_SPOTLIGHT.find(pathOf(url!!))?.groupValues?.get(1) ?: return null
        return "https://www.snapchat.com/spotlight/$id"
    }

    /**
     * A Snapchat page that is not a Spotlight video and not a short link: a story, a profile, Discover. No reader can
     * save these, so they get their own plain message instead of a read that fails.
     */
    fun isSnapchatStory(url: String?): Boolean = isSnapchat(url) && !isSnapchatShort(url) && snapchatSpotlight(url) == null
}
