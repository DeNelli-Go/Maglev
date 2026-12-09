package com.maglev.engine.videosites

import android.content.Context
import android.os.StatFs
import android.util.Log
import com.maglev.engine.EngineHost
import com.maglev.engine.NativeCore
import com.maglev.engine.share.QuickSharePrefs
import com.maglev.engine.storage.Mp3Converter
import com.maglev.engine.storage.StreamMuxer
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.util.Locale
import java.util.MissingResourceException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * What a saved video from a video site carries inside its MP4 ("Put subtitles, cover and chapters in the video" in
 * Settings → Video sites, on by default): the title, the channel, the date, the start of the description, the thumbnail
 * as its cover, the chapters, and the subtitles chosen on Download options as soft tracks. Rust writes them
 * (`nativeMp4Embed`, native/maglev-core/src/mp4_tags.rs); Media3's muxer writes none of them.
 *
 * When the download is added, [stage] keeps its tags in `files/embed-staging/<downloadId>/` and fetches the thumbnail
 * there, while the read's links still work. When its video and sound are joined (or its stream rewrapped), [finisher]
 * gives [StreamMuxer] the step that writes a copy with all of it, and the copy replaces the plain join only once it is
 * whole and synced. Nothing here can fail or lose a download: any trouble keeps the plain join, as before this existed,
 * and the subtitles are still written next to the video by [SubtitleStaging]. The folder goes when the download finishes
 * or is removed.
 *
 * Blocking where it says so. Nothing here logs a path, a title or a link.
 */
object VideoEmbed {
    private const val TAG = "VideoEmbed"
    private const val TAGS = "tags.json"
    private const val COVER = "cover.img"

    /** How long the join waits for a subtitle fetch that is still running (it is usually done long before). */
    private const val SUBTITLE_WAIT_MS = 30_000L

    /** How long the join waits for the cover fetch still running (its own timeout is 5 s too); past it, no cover. */
    private const val COVER_WAIT_MS = 5_000L

    /** The cover fetches running in this process, by download id; each opens when its fetch has ended either way. */
    private val coverFetches = ConcurrentHashMap<String, CountDownLatch>()

    /**
     * A folder whose download isn't in the list is kept this long first, a week as SubtitleStaging keeps its own: a
     * fresh add may not be listed yet, and a download missing from one list may come back. This is SubtitleStaging's rule
     * (only unlisted folders, only once a week old), and this sweep also waits until the engine has restored its list,
     * so it needs no state model of its own.
     */
    internal const val SWEEP_AFTER_MS = 7L * 24 * 60 * 60 * 1000

    /** A track name longer than this many characters is cut (a site can send any language code as the name). */
    private const val MAX_NAME = 64

    /** Room kept free besides the copy, so other downloads writing at the same time never run out. */
    private const val SPACE_MARGIN = 64L * 1024 * 1024

    private const val MAX_TEXT = 1024
    private const val MAX_CHAPTERS = 255
    private val SAFE_ID = Regex("[A-Za-z0-9_-]+")
    private val DATE = Regex("\\d{4}-\\d{2}-\\d{2}")

    private fun root(c: Context) = File(c.filesDir, "embed-staging")
    private fun dir(c: Context, id: String) = File(root(c), id)

    /**
     * Keeps what the add's `video_tags` (`title`, `artist`, `date`, `description`, `chapters` of `start_ms` and
     * `title`, `thumbnail`) say for download [id], and starts fetching the thumbnail. Does nothing while the setting is
     * off. Returns at once.
     */
    fun stage(c: Context, id: String, tags: Map<*, *>) {
        if (!QuickSharePrefs.embedInVideo(c) || !id.matches(SAFE_ID)) return
        val json = JSONObject()
        fun text(key: String) = (tags[key] as? String)?.trim()?.let { takeCodePoints(it, MAX_TEXT) }?.takeIf { it.isNotEmpty() }
        text("title")?.let { json.put("title", it) }
        text("artist")?.let { json.put("artist", it) }
        text("date")?.takeIf { DATE.matches(it) }?.let { json.put("date", it) }
        text("description")?.let { json.put("description", it) }
        val chapters = JSONArray()
        for (raw in (tags["chapters"] as? List<*>).orEmpty().take(MAX_CHAPTERS)) {
            val m = raw as? Map<*, *> ?: continue
            val start = (m["start_ms"] as? Number)?.toLong()?.takeIf { it >= 0 } ?: continue
            val title = (m["title"] as? String)?.trim()?.let { takeCodePoints(it, MAX_TEXT) }?.takeIf { it.isNotEmpty() } ?: continue
            chapters.put(JSONObject().put("start_ms", start).put("title", title))
        }
        if (chapters.length() > 0) json.put("chapters", chapters)
        val d = dir(c, id)
        try {
            d.mkdirs()
            File(d, TAGS).writeText(json.toString())
        } catch (t: Throwable) {
            Log.w(TAG, "tags not kept (${t.javaClass.simpleName})")
            return
        }
        val thumbnail = tags["thumbnail"] as? String ?: return
        val done = CountDownLatch(1)
        coverFetches[id] = done
        EngineHost.ioScope.launch {
            try {
                val got = CoverFetch.fetch(c, thumbnail) ?: return@launch
                // Copied under another name and renamed, so a join reading the folder meanwhile never takes half a picture.
                val part = File(d, "$COVER.part")
                try {
                    // Removed meanwhile: the picture has nowhere to go.
                    if (d.isDirectory) {
                        File(got).inputStream().use { i -> FileOutputStream(part).use { o -> i.copyTo(o) } }
                        if (!part.renameTo(File(d, COVER))) part.delete()
                    }
                } catch (t: Throwable) {
                    part.delete()
                    Log.w(TAG, "cover not kept (${t.javaClass.simpleName})")
                } finally {
                    CoverFetch.delete(c, got)
                }
            } finally {
                done.countDown()
                coverFetches.remove(id, done)
            }
        }
    }

    /**
     * The step that puts everything into the finished join of download [id], or null when the setting is off or there is
     * nothing to put in (a stream found in the browser, a download from before this existed). The step itself runs after
     * the join, so a subtitle fetch gets the whole download and join to finish. Blocking.
     */
    fun finisher(c: Context, id: String): StreamMuxer.Finisher? {
        if (!QuickSharePrefs.embedInVideo(c) || !id.matches(SAFE_ID)) return null
        if (!File(dir(c, id), TAGS).isFile && !SubtitleStaging.isStaged(c, id)) return null
        return StreamMuxer.Finisher { from, to -> write(c, id, from, to) }
    }

    /** Writes [to] from [from] with everything staged for [id], whole and synced, or leaves no [to] and returns false. */
    private fun write(c: Context, id: String, from: File, to: File): Boolean {
        try {
            to.delete()
            val d = dir(c, id)
            val spec = try { JSONObject(File(d, TAGS).readText()) } catch (_: Throwable) { JSONObject() }
            // Removing the download deletes both staging folders: the waits below end then, rather than hold the join.
            val stillWanted = { File(d, TAGS).isFile || SubtitleStaging.isStaged(c, id) }
            val subtitles = JSONArray()
            for ((f, code) in SubtitleStaging.filesForEmbed(c, id, SUBTITLE_WAIT_MS, stillWanted)) {
                val (language, name) = language(code)
                subtitles.put(JSONObject().put("path", f.path).put("language", language).put("name", name))
            }
            if (subtitles.length() > 0) spec.put("subtitles", subtitles)
            // A small or quick download can be joined before its picture came. The wait is short: past it, no cover.
            val coverFetch = coverFetches[id]
            if (coverFetch != null && !awaitWhile(coverFetch, COVER_WAIT_MS, stillWanted)) Log.i(TAG, "join $id: cover not ready")
            if (!stillWanted()) {
                Log.i(TAG, "join $id: kept plain, the download was removed")
                return false
            }
            val cover = Mp3Converter.prepareCover(File(d, COVER).takeIf { it.isFile })
            if (spec.length() == 0 && cover.isEmpty()) return false
            val folder = to.parentFile ?: return false
            // The copy is about as big as the join. Without room for it and a margin, the join is kept as it is rather
            // than fill the storage under the downloads still running.
            if (StatFs(folder.path).availableBytes < from.length() + SPACE_MARGIN) {
                Log.i(TAG, "join $id: kept plain, not enough room for a copy")
                return false
            }
            val (r, tracks) = embedAnswer(NativeCore.nativeMp4Embed(from.path, to.path, spec.toString(), cover))
            if (r != 0) {
                Log.w(TAG, "join $id: kept plain, the writer answered $r")
                to.delete()
                return false
            }
            FileOutputStream(to, true).use { it.fd.sync() }
            // The tracks written, out of those sent: a file that can't take a new mdat, or cues all past the video's end,
            // gets fewer (the files are still written next to the video).
            Log.i(TAG, "join $id: tags ${spec.length()}, subtitles $tracks of ${subtitles.length()}, cover ${cover.isNotEmpty()}")
            return true
        } catch (t: Throwable) {
            // An engine without the writer (an old build), a file it can't read, a full disk: the plain join stays.
            Log.w(TAG, "join $id: kept plain (${t.javaClass.simpleName})")
            to.delete()
            return false
        }
    }

    /**
     * [nativeMp4Embed][NativeCore.nativeMp4Embed]'s answer split in two: the result in its low byte (0 done) and, when
     * done, how many subtitle tracks it wrote, from the bits above.
     */
    internal fun embedAnswer(r: Int): Pair<Int, Int> = (r and 0xFF) to (r ushr 8)

    /**
     * Waits up to [waitMs] for [latch], checking [stillWanted] every quarter second. True when the latch opened, false
     * when the time ran out or [stillWanted] turned false first.
     */
    internal fun awaitWhile(latch: CountDownLatch, waitMs: Long, stillWanted: () -> Boolean): Boolean {
        val until = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(waitMs)
        while (stillWanted()) {
            val left = until - System.nanoTime()
            if (left <= 0) break
            if (latch.await(minOf(left, TimeUnit.MILLISECONDS.toNanos(250)), TimeUnit.NANOSECONDS)) return true
        }
        return latch.count == 0L
    }

    /**
     * The ISO 639-2/T code a track names (`eng`; `und` when unknown) and the name players show ("English (United
     * States)"), for yt-dlp's code (`en`, `en-US`, `en-orig`, `pt-BR`).
     */
    internal fun language(code: String): Pair<String, String> {
        // `-orig` is YouTube's own track in the video's first language. Locale would read `orig` as a script and name it
        // "English (Orig)", so it is taken off here and said in words.
        val original = code.endsWith("-orig", ignoreCase = true)
        val plain = if (original) code.dropLast("-orig".length) else code
        val base = plain.substringBefore('-').substringBefore('_').lowercase(Locale.ROOT)
        val iso3 = try { Locale.forLanguageTag(base).isO3Language } catch (_: MissingResourceException) { "" }
        val tag = Locale.forLanguageTag(plain.replace('_', '-'))
        val shown = tag.getDisplayName(Locale.getDefault()).takeIf { it.isNotBlank() && tag.language.isNotEmpty() }
        val name = when {
            shown == null -> code
            original -> "$shown (original)"
            else -> shown
        }
        return (iso3.takeIf { it.length == 3 } ?: "und") to takeCodePoints(name, MAX_NAME)
    }

    /** The download was removed: what was kept for it goes. */
    fun discard(c: Context, id: String) {
        if (id.matches(SAFE_ID)) dir(c, id).deleteRecursively()
    }

    /**
     * Called on every poll: drops the folders of finished downloads, and of downloads gone from the list a while.
     * [restoring] (the engine still restoring its downloads) skips it: the list isn't whole yet.
     */
    fun sweep(c: Context, downloads: List<Map<String, Any?>>, restoring: Boolean) =
        sweepIn(root(c), downloads, System.currentTimeMillis(), restoring)

    /**
     * [sweep] over the staging folder [root] at time [now]: a finished download's folder goes, a listed download that
     * isn't finished keeps its folder (it is joined later), and an unlisted one goes once it is [SWEEP_AFTER_MS] old.
     * Nothing goes while [restoring].
     */
    internal fun sweepIn(root: File, downloads: List<Map<String, Any?>>, now: Long, restoring: Boolean = false) {
        if (restoring) return
        val ids = root.list() ?: return
        if (ids.isEmpty()) return
        val byId = HashMap<String, Map<String, Any?>>()
        for (d in downloads) (d["id"] as? String)?.let { byId[it] = d }
        for (id in ids) {
            val d = byId[id]
            val folder = File(root, id)
            if (d?.get("state") == "finished" || (d == null && now - folder.lastModified() > SWEEP_AFTER_MS)) folder.deleteRecursively()
        }
    }
}

/**
 * The first [max] characters of [s] as people count them (code points), so an emoji or another character outside the
 * basic plane is never cut in half, as `String.take` can. The rest of the text is kept as it is.
 */
internal fun takeCodePoints(s: String, max: Int): String {
    if (s.length <= max) return s
    if (s.codePointCount(0, s.length) <= max) return s
    return s.substring(0, s.offsetByCodePoints(0, max))
}
