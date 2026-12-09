package com.maglev.engine.videosites

import android.content.Context
import android.net.Uri
import android.util.Log
import androidx.documentfile.provider.DocumentFile
import com.maglev.engine.EngineHost
import com.maglev.engine.share.QuickSharePrefs
import com.maglev.engine.storage.SafStorageManager
import com.maglev.engine.storage.StorageManager
import com.maglev.engine.subtitles.SubtitleException
import com.maglev.engine.subtitles.SubtitleFiles
import kotlinx.coroutines.launch
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * The song's words for one audio save (MP3, Opus or M4A), when the Lyrics setting is on.
 *
 * Only a song gets lyrics work ([Lyrics.isMusic]): without a track, artist or album from the read, or a music site,
 * nothing is fetched, sent or written. LRCLIB is never asked about a read that used your account or a video the site
 * says is not public (`lyricsPrivate`); the site's own subtitles may still be tried, as Save subtitles would.
 *
 * The lookup starts right after the download is added, so it runs while the sound downloads, and its result waits in
 * `files/lyrics-staging/<downloadId>/` (`synced.lrc` or `plain.txt`). The conversion or tag step embeds lyrics
 * already found ([forEmbed]), waiting at most [EMBED_WAIT_MS] for a lookup still running and embedding none after
 * that, always as plain text. When the download is finished synced lyrics are written next to it as `<name>.lrc`
 * ([place]), a folder picked with the system picker included, even when they came too late to embed. Plain lyrics are
 * only embedded: players read a `.lrc` without timestamps as no lyrics.
 *
 * Lyrics never fail or mark a download: nothing found, a failed lookup, or one that died with the app writes
 * nothing and shows nothing. Removing the download deletes its folder ([discard]) and, with its files, the `.lrc`
 * Maglev wrote ([removePlaced]).
 *
 * One lock ([lock]) guards a folder, as in [SubtitleStaging]: [start] makes it and marks it fetching, the lookup's end
 * writes the result or removes the folder, [place] writes the file next to a finished download, and [discard] removes
 * the folder (a late lookup then finds it gone and stops).
 */
object LyricsStaging {
    private const val TAG = "LyricsStaging"
    private const val FETCHING = ".fetching"
    private const val SYNCED = "synced.lrc"
    private const val PLAIN = "plain.txt"

    /** An unclaimed folder (its download is gone from the list or never finished) older than this is swept. */
    private const val SWEEP_AFTER_MS = 7L * 24 * 60 * 60 * 1000

    private val FORMATS = setOf("mp3", "opus", "m4a")

    /** How long the tag step waits for a lookup still running before it writes the file without lyrics. */
    const val EMBED_WAIT_MS = 10_000L

    private val lock = Any()
    /** Download ids whose lookup is running in this process. Guarded by [lock]. */
    private val fetching = HashSet<String>()
    /** Opened when the lookup of a download id ends (or it is discarded), for [forEmbed]'s wait. Guarded by [lock]. */
    private val ended = HashMap<String, CountDownLatch>()
    /** Download ids being written out right now. Guarded by [lock]. */
    private val placing = HashSet<String>()
    /**
     * Download ids removed while their `.lrc` was being written, with whether their files went too: [placeOne] then
     * deletes or keeps what it just wrote instead of recording it. Guarded by [lock].
     */
    private val removedWhilePlacing = HashMap<String, Boolean>()

    private fun root(context: Context) = File(context.filesDir, "lyrics-staging")
    private fun dir(context: Context, id: String) = File(root(context), id)
    private fun holderOf(id: String) = "lyrics-$id"

    /**
     * Starts the lookup for the download [downloadId] just added with [opts] (the add's options, snake_case), and
     * returns at once. Does nothing when the Lyrics setting is off, the add is not an MP3, Opus or M4A save, it has no
     * title, or it is not a song ([Lyrics.isMusic] on `lyrics_track`, `lyrics_artist`, `audio_album` and `page_url`).
     * With the read's own track and song artist LRCLIB is asked first and the site's subtitles are the fallback;
     * otherwise the subtitles come first. `lyrics_private` (a read with your account, or a video that is not public)
     * leaves LRCLIB out.
     */
    fun start(context: Context, downloadId: String, opts: Map<String, Any?>) {
        if (!QuickSharePrefs.lyrics(context)) return
        if ((opts["audio_format"] as? String) !in FORMATS || !downloadId.matches(Regex("[A-Za-z0-9_-]+"))) return
        val title = (opts["audio_title"] as? String)?.trim().orEmpty()
        if (title.isEmpty()) return
        val artist = (opts["audio_artist"] as? String).orEmpty()
        val album = (opts["audio_album"] as? String).orEmpty()
        val track = (opts["lyrics_track"] as? String).orEmpty()
        val songArtist = (opts["lyrics_artist"] as? String).orEmpty()
        val rawPage = opts["page_url"] as? String
        if (!Lyrics.isMusic(track, songArtist, album, rawPage)) return
        // Download options sends it in `stats` only; a playlist's add also has it in `video`.
        fun secsIn(key: String) = ((opts[key] as? Map<*, *>)?.get("duration_sec") as? Number)?.toDouble()
        val duration = secsIn("video") ?: secsIn("stats")
        val page = rawPage?.takeIf { it.startsWith("https://", ignoreCase = true) }
        val captions = (opts["lyrics_captions"] as? String)?.takeIf { page != null && it.matches(Regex("[A-Za-z0-9_-]{1,32}")) }
        // Nothing about a signed-in or non-public video goes to a third party.
        val queries = if (opts["lyrics_private"] == true) emptyList() else Lyrics.queriesOf(title, artist, album, duration, track, songArtist)
        if (captions == null && queries.isEmpty()) return
        val lrclibFirst = track.isNotBlank() && songArtist.isNotBlank() && queries.isNotEmpty()
        synchronized(lock) {
            val d = dir(context, downloadId)
            d.mkdirs()
            File(d, FETCHING).writeText("")
            fetching += downloadId
            ended[downloadId] = CountDownLatch(1)
            if (captions != null) VideoSites.reserve(holderOf(downloadId))
        }
        EngineHost.ioScope.launch {
            val found = try {
                val stillWanted = { dir(context, downloadId).isDirectory }
                val subs = { if (captions != null && page != null && stillWanted()) fromCaptions(context, page, captions, downloadId) else null }
                val lrclib = { if (queries.isNotEmpty() && stillWanted()) Lyrics.lookup(queries, { !stillWanted() }) else null }
                if (lrclibFirst) {
                    val hit = lrclib()
                    // Not trying the subtitles any more: let go of the hold start() took for them.
                    if (hit != null && captions != null) VideoSites.cancel(holderOf(downloadId))
                    hit ?: subs()
                } else {
                    subs() ?: lrclib()
                }
            } catch (t: Throwable) {
                Log.w(TAG, "lookup ended: ${t.javaClass.simpleName}")
                null
            }
            synchronized(lock) {
                fetching -= downloadId
                ended.remove(downloadId)?.countDown()
                val d = dir(context, downloadId)
                // Discarded meanwhile (the download was removed): leave nothing behind.
                if (!d.isDirectory) return@synchronized
                try {
                    if (found != null) File(d, if (found.synced) SYNCED else PLAIN).writeText(found.text)
                    File(d, FETCHING).delete()
                    if (found == null) d.deleteRecursively()
                } catch (t: Throwable) {
                    Log.w(TAG, "could not keep the lyrics: ${t.javaClass.simpleName}")
                    d.deleteRecursively()
                }
            }
            Log.i(TAG, "lyrics $downloadId: ${when { found == null -> "none"; found.synced -> "synced"; else -> "plain" }}")
        }
    }

    /** The site's own subtitles in [language], as lyrics when they read as a song's words. */
    private fun fromCaptions(context: Context, page: String, language: String, id: String): Lyrics.Found? {
        val work = File(context.cacheDir, "lyrics-captions/$id")
        return try {
            work.deleteRecursively()
            val files = VideoSites.fetchSubtitles(context, page, listOf(language), work, holderOf(id))
            files.firstNotNullOfOrNull { f -> Lyrics.fromCaptions(f.readText()) }
        } catch (t: Throwable) {
            // The code only: yt-dlp's own text can hold the cookies of a read with your account.
            Log.w(TAG, "captions ended: ${(t as? VideoSites.VideoSitesException)?.code ?: t.javaClass.simpleName}")
            null
        } finally {
            work.deleteRecursively()
        }
    }

    /**
     * The lyrics to write into the file, as plain text ([Lyrics.plainOf]: an unsynced tag shows timestamps as they are
     * in many players), or "" when the lookup found none. A lookup still running in this process is waited for, at most
     * [waitMs] ([EMBED_WAIT_MS]); after that the file is written without lyrics and the `.lrc` still comes. Blocks: call
     * it on the conversion's own IO thread.
     */
    fun forEmbed(context: Context, downloadId: String, waitMs: Long = EMBED_WAIT_MS): String {
        val latch = synchronized(lock) { ended[downloadId] }
        if (latch != null && waitMs > 0) {
            try { latch.await(waitMs, TimeUnit.MILLISECONDS) } catch (_: InterruptedException) { Thread.currentThread().interrupt() }
        }
        return synchronized(lock) {
            val d = dir(context, downloadId)
            if (File(d, FETCHING).exists()) return@synchronized ""
            val f = File(d, SYNCED).takeIf { it.isFile } ?: File(d, PLAIN).takeIf { it.isFile } ?: return@synchronized ""
            try { Lyrics.plainOf(f.readText()) } catch (_: Throwable) { "" }
        }
    }

    /** The download was removed: stop its lookup and delete what it found. */
    fun discard(context: Context, downloadId: String) {
        synchronized(lock) {
            VideoSites.cancel(holderOf(downloadId))
            dir(context, downloadId).deleteRecursively()
            // A tag step waiting on this lookup goes on at once.
            ended.remove(downloadId)?.countDown()
        }
    }

    private fun placedPrefs(context: Context) = context.getSharedPreferences("lyrics-placed", Context.MODE_PRIVATE)

    /**
     * Delete files on a song also removes the `.lrc` Maglev wrote next to it, and only that one (the path or document
     * URI [placeOne] recorded). A `.lrc` the user made, or another song's, is never touched. The record goes either way.
     */
    fun removePlaced(context: Context, downloadId: String, deleteFiles: Boolean) {
        val prefs = placedPrefs(context)
        val where = synchronized(lock) {
            // Its .lrc is being written right now: placeOne finishes the removal once the file is there.
            if (downloadId in placing) removedWhilePlacing[downloadId] = deleteFiles
            val w = prefs.getString(downloadId, null)
            if (w != null) prefs.edit().remove(downloadId).apply()
            w
        }
        if (!deleteFiles || where == null) return
        deleteWritten(context, where)
    }

    /**
     * Called on every poll with the download list. For each finished download with synced lyrics waiting, writes them
     * next to it on the IO scope. [copiedUri] gives the document a finished download's copy into the user's folder
     * created, or null while it waits.
     */
    fun place(context: Context, downloads: List<Map<String, Any?>>, copiedUri: (String) -> String?) {
        val ids = root(context).list() ?: return
        if (ids.isEmpty()) return
        val byId = HashMap<String, Map<String, Any?>>()
        for (d in downloads) (d["id"] as? String)?.let { byId[it] = d }
        for (id in ids) {
            val d = byId[id]
            val folder = dir(context, id)
            if (d == null || d["state"] != "finished") {
                // Its download is gone, or not finished yet: kept a week in case it is retried, then swept.
                if (System.currentTimeMillis() - folder.lastModified() > SWEEP_AFTER_MS) synchronized(lock) { if (id !in fetching) folder.deleteRecursively() }
                continue
            }
            val go = synchronized(lock) {
                if (File(folder, FETCHING).exists()) {
                    // Still looking: a later poll writes it. A marker with no lookup running died with the app.
                    if (id !in fetching) folder.deleteRecursively()
                    return@synchronized false
                }
                placing.add(id)
            }
            if (!go) continue
            EngineHost.ioScope.launch {
                try {
                    placeOne(context, d, id, copiedUri)
                } finally {
                    synchronized(lock) {
                        placing.remove(id)
                        removedWhilePlacing.remove(id)
                    }
                }
            }
        }
    }

    private fun placeOne(context: Context, d: Map<String, Any?>, id: String, copiedUri: (String) -> String?) {
        val folder = d["folder"] as? String
        val name = d["name"] as? String
        val staged = folder != null && StorageManager.customUri(context) != null && StorageManager.isStagingPath(context, folder)
        val copied = if (staged) copiedUri(id) else null
        // The song's copy into the user's folder isn't there yet: try again on a later poll.
        if (staged && copied == null) return
        // The lock is held only to read the staged file: a slow write into a picked folder must not hold up the
        // lookups, the tag step or a removal.
        val bytes = synchronized(lock) {
            val synced = File(dir(context, id), SYNCED)
            if (folder != null && name != null && synced.isFile) try { synced.readBytes() } catch (_: Throwable) { null } else null
        }
        var written: String? = null
        if (bytes != null && folder != null && name != null) {
            val song = copied ?: File(folder, name).absolutePath
            val finalName = if (copied != null) DocumentFile.fromSingleUri(context, Uri.parse(copied))?.name ?: name else name
            val lrc = finalName.substringBeforeLast('.', finalName) + ".lrc"
            try {
                // A .lrc already there is the user's own, or from a player: it is kept.
                written = SubtitleFiles.save(context, song, lrc, bytes, replace = false)
            } catch (t: Throwable) {
                Log.w(TAG, "could not write the lyrics file: ${(t as? SubtitleException)?.code ?: t.javaClass.simpleName}")
            }
        }
        val dropWritten = synchronized(lock) {
            val removed = removedWhilePlacing.remove(id)
            // Done placing in the same step as recording, so a removal after this finds the record, not a write.
            placing.remove(id)
            // Recorded under this download's id only, so removing another download never reaches this file.
            if (written != null && removed == null) placedPrefs(context).edit().putString(id, written).apply()
            dir(context, id).deleteRecursively()
            removed == true
        }
        // The download was removed with its files while this was written: its .lrc goes too.
        if (dropWritten) written?.let { deleteWritten(context, it) }
    }

    private fun deleteWritten(context: Context, where: String) {
        try {
            if (where.startsWith("content://")) SafStorageManager.deleteDocument(context, Uri.parse(where)) else File(where).delete()
        } catch (t: Throwable) {
            Log.w(TAG, "could not delete a lyrics file: ${t.javaClass.simpleName}")
        }
    }
}
