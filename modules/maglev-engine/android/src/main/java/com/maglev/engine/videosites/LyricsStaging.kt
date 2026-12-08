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

/**
 * The song's words for one audio save (MP3, Opus or M4A), when the Lyrics setting is on.
 *
 * The lookup starts right after the download is added, so it runs while the sound downloads, and its result waits in
 * `files/lyrics-staging/<downloadId>/` (`synced.lrc` or `plain.txt`). Nothing ever waits for it: the conversion or
 * tag step embeds lyrics already found ([forEmbed]) and embeds none otherwise, and when the download is finished
 * synced lyrics are written next to it as `<name>.lrc` ([place]), a folder picked with the system picker included.
 * Plain lyrics are only embedded: players read a `.lrc` without timestamps as no lyrics.
 *
 * Lyrics never fail, delay or mark a download: nothing found, a failed lookup, or one that died with the app writes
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

    private val lock = Any()
    /** Download ids whose lookup is running in this process. Guarded by [lock]. */
    private val fetching = HashSet<String>()
    /** Download ids being written out right now. Guarded by [lock]. */
    private val placing = HashSet<String>()

    private fun root(context: Context) = File(context.filesDir, "lyrics-staging")
    private fun dir(context: Context, id: String) = File(root(context), id)
    private fun holderOf(id: String) = "lyrics-$id"

    /**
     * Starts the lookup for the download [downloadId] just added with [opts] (the add's options, snake_case), and
     * returns at once. Does nothing when the Lyrics setting is off, the add is not an MP3, Opus or M4A save, or it has
     * no title.
     */
    fun start(context: Context, downloadId: String, opts: Map<String, Any?>) {
        if (!QuickSharePrefs.lyrics(context)) return
        if ((opts["audio_format"] as? String) !in FORMATS || !downloadId.matches(Regex("[A-Za-z0-9_-]+"))) return
        val title = (opts["audio_title"] as? String)?.trim().orEmpty()
        if (title.isEmpty()) return
        val artist = (opts["audio_artist"] as? String).orEmpty()
        val album = (opts["audio_album"] as? String).orEmpty()
        val duration = ((opts["video"] as? Map<*, *>)?.get("duration_sec") as? Number)?.toDouble()
        val page = (opts["page_url"] as? String)?.takeIf { it.startsWith("https://", ignoreCase = true) }
        val captions = (opts["lyrics_captions"] as? String)?.takeIf { page != null && it.matches(Regex("[A-Za-z0-9_-]{1,32}")) }
        val queries = Lyrics.queriesOf(title, artist, album, duration)
        if (captions == null && queries.isEmpty()) return
        synchronized(lock) {
            val d = dir(context, downloadId)
            d.mkdirs()
            File(d, FETCHING).writeText("")
            fetching += downloadId
            if (captions != null) VideoSites.reserve(holderOf(downloadId))
        }
        EngineHost.ioScope.launch {
            val found = try {
                val stillWanted = { dir(context, downloadId).isDirectory }
                (if (captions != null && page != null) fromCaptions(context, page, captions, downloadId) else null)
                    ?: if (stillWanted()) Lyrics.lookup(queries) { !stillWanted() } else null
            } catch (t: Throwable) {
                Log.w(TAG, "lookup ended: ${t.javaClass.simpleName}")
                null
            }
            synchronized(lock) {
                fetching -= downloadId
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
     * The lyrics to write into the file now, or "" when the lookup found none or hasn't answered yet. Never waits:
     * the conversion goes on without them.
     */
    fun forEmbed(context: Context, downloadId: String): String = synchronized(lock) {
        val d = dir(context, downloadId)
        if (File(d, FETCHING).exists()) return@synchronized ""
        val f = File(d, SYNCED).takeIf { it.isFile } ?: File(d, PLAIN).takeIf { it.isFile } ?: return@synchronized ""
        try { f.readText() } catch (_: Throwable) { "" }
    }

    /** The download was removed: stop its lookup and delete what it found. */
    fun discard(context: Context, downloadId: String) {
        synchronized(lock) {
            VideoSites.cancel(holderOf(downloadId))
            dir(context, downloadId).deleteRecursively()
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
            val w = prefs.getString(downloadId, null)
            if (w != null) prefs.edit().remove(downloadId).apply()
            w
        }
        if (!deleteFiles || where == null) return
        try {
            if (where.startsWith("content://")) SafStorageManager.deleteDocument(context, Uri.parse(where)) else File(where).delete()
        } catch (t: Throwable) {
            Log.w(TAG, "could not delete a lyrics file: ${t.javaClass.simpleName}")
        }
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
                    synchronized(lock) { placing.remove(id) }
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
        synchronized(lock) {
            val synced = File(dir(context, id), SYNCED)
            if (folder != null && name != null && synced.isFile) {
                val song = copied ?: File(folder, name).absolutePath
                val finalName = if (copied != null) DocumentFile.fromSingleUri(context, Uri.parse(copied))?.name ?: name else name
                val lrc = finalName.substringBeforeLast('.', finalName) + ".lrc"
                try {
                    // A .lrc already there is the user's own, or from a player: it is kept.
                    val written = SubtitleFiles.save(context, song, lrc, synced.readBytes(), replace = false)
                    placedPrefs(context).edit().putString(id, written).apply()
                } catch (t: Throwable) {
                    Log.w(TAG, "could not write the lyrics file: ${(t as? SubtitleException)?.code ?: t.javaClass.simpleName}")
                }
            }
            dir(context, id).deleteRecursively()
        }
    }
}
