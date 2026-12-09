package com.maglev.engine.videosites

import android.content.Context
import android.media.MediaScannerConnection
import android.net.Uri
import android.util.Log
import androidx.documentfile.provider.DocumentFile
import com.maglev.engine.EngineHost
import com.maglev.engine.NativeCore
import com.maglev.engine.share.QuickSharePrefs
import com.maglev.engine.storage.GalleryHide
import com.maglev.engine.storage.SafStorageManager
import com.maglev.engine.storage.StorageManager
import com.maglev.engine.subtitles.SubtitleException
import com.maglev.engine.subtitles.SubtitleFiles
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.launch
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/**
 * The song's words for one audio save (MP3, Opus or M4A), when the Lyrics setting is on.
 *
 * Only a song gets lyrics work ([Lyrics.isMusic]): without a track, artist or album from the read, or a music site,
 * nothing is fetched, sent or written. LRCLIB is never asked about a read that used your account or a video the site
 * says is not public (`lyricsPrivate`); the site's own subtitles may still be tried, as Save subtitles would.
 *
 * The lookup starts right after the download is added, so it runs while the sound downloads, and its result waits in
 * `files/lyrics-staging/<downloadId>/` (`synced.lrc` or `plain.txt`). The site's own subtitles and LRCLIB are
 * asked at the same time, and the first synced lyrics either gives win ([lookUpBoth]). The conversion or tag step
 * embeds lyrics already found ([forEmbed]), waiting at most [EMBED_WAIT_MS] for a lookup still running, always as plain
 * text. Lyrics that come after that wait are not lost: once the download is finished they are added to the saved file
 * itself ([retag]: a copy with the tag, renamed over the song) when the file is in a folder Maglev writes directly, and
 * synced lyrics are written next to it as `<name>.lrc` ([place]), a folder picked with the system picker included.
 * Plain lyrics are only embedded: players read a `.lrc` without timestamps as no lyrics.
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
    /** The tag step wrote the file without lyrics because the lookup was still running: lyrics that come later are added to the finished file. */
    private const val MISSED = ".missed"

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
     * A plain video page (youtube.com, not music.youtube.com) is a song only when the read names its track, artist or
     * album, as YouTube does for official music uploads: a vlog's subtitles are not lyrics. The site's subtitles and
     * LRCLIB are asked at the same time ([lookUpBoth]). `lyrics_private` (a read with your account, or a video that is
     * not public) leaves LRCLIB out.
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
                lookUpBoth(context, downloadId, page, captions, queries)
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

    /**
     * Asks the site's subtitles in [captions] (when given) and LRCLIB with [queries] (when any) at the same time. The
     * first synced lyrics either gives win and the other is stopped; plain lyrics are kept only when neither has synced
     * ones. Each source runs as its own job, not a child of this one: a request that is no longer needed must not hold
     * up the result. Releases the subtitles' hold that [start] took whenever they are not read.
     */
    private suspend fun lookUpBoth(context: Context, id: String, page: String?, captions: String?, queries: List<Lyrics.Query>): Lyrics.Found? {
        val settled = AtomicBoolean(false)
        val stillWanted = { !settled.get() && dir(context, id).isDirectory }
        val captionsPending = AtomicBoolean(captions != null)
        val sources = ArrayList<Pair<String, () -> Lyrics.Found?>>(2)
        if (captions != null) sources += "subtitles" to {
            try {
                if (page != null && stillWanted()) fromCaptions(context, page, captions, id) else { VideoSites.cancel(holderOf(id)); null }
            } finally {
                captionsPending.set(false)
            }
        }
        if (queries.isNotEmpty()) sources += "lrclib" to { if (stillWanted()) Lyrics.lookup(queries, { !stillWanted() }) else null }
        if (sources.isEmpty()) return null
        val answers = Channel<Pair<String, Lyrics.Found?>>(Channel.UNLIMITED)
        for ((name, ask) in sources) {
            EngineHost.ioScope.launch {
                val r = try { ask() } catch (t: Throwable) { Log.w(TAG, "$name ended: ${t.javaClass.simpleName}"); null }
                answers.trySend(name to r)
            }
        }
        var best: Lyrics.Found? = null
        var from = ""
        repeat(sources.size) {
            val (name, r) = answers.receive()
            val held = best
            if (r != null && (held == null || (r.synced && !held.synced))) { best = r; from = name }
            if (best?.synced == true) {
                settled.set(true)
                // The subtitles are no longer needed: stop their read, or let go of the hold before it starts.
                if (captionsPending.get()) VideoSites.cancel(holderOf(id))
                Log.i(TAG, "lyrics $id from $from")
                return best
            }
        }
        if (best != null) Log.i(TAG, "lyrics $id from $from")
        return best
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
     * [waitMs] ([EMBED_WAIT_MS]); after that the file is written without lyrics, marked so the lyrics are added to the
     * finished file when they come ([place]), and the `.lrc` still comes. Blocks: call it on the conversion's own IO
     * thread.
     */
    fun forEmbed(context: Context, downloadId: String, waitMs: Long = EMBED_WAIT_MS): String {
        val latch = synchronized(lock) { ended[downloadId] }
        if (latch != null && waitMs > 0) {
            try { latch.await(waitMs, TimeUnit.MILLISECONDS) } catch (_: InterruptedException) { Thread.currentThread().interrupt() }
        }
        return synchronized(lock) {
            val d = dir(context, downloadId)
            if (File(d, FETCHING).exists()) {
                // Still looking: this file goes out without them, and gets them once it is finished.
                try { File(d, MISSED).createNewFile() } catch (_: Throwable) {}
                return@synchronized ""
            }
            val f = File(d, SYNCED).takeIf { it.isFile } ?: File(d, PLAIN).takeIf { it.isFile } ?: return@synchronized ""
            val words = try { Lyrics.plainOf(f.readText()) } catch (_: Throwable) { "" }
            // A conversion run again (after a restart) that embeds them needs no adding afterwards.
            if (words.isNotEmpty()) File(d, MISSED).delete()
            words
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
        // The lock is held only to read the staged files: a slow write into a picked folder must not hold up the
        // lookups, the tag step or a removal.
        val (bytes, late) = synchronized(lock) {
            val staging = dir(context, id)
            val synced = File(staging, SYNCED)
            val read = if (folder != null && name != null && synced.isFile) try { synced.readBytes() } catch (_: Throwable) { null } else null
            // Lyrics that came after the file was written without them: synced ones as plain lines, else the plain ones.
            val words = if (File(staging, MISSED).isFile) {
                try { (read?.toString(Charsets.UTF_8) ?: File(staging, PLAIN).takeIf { it.isFile }?.readText())?.let { Lyrics.plainOf(it) } } catch (_: Throwable) { null }
            } else null
            read to words
        }
        // Only a file Maglev wrote straight into its folder: a song copied into a picked folder has no path Maglev can
        // swap atomically, so it keeps the file as it is (its .lrc still comes).
        val retagged = if (!late.isNullOrEmpty() && !staged && folder != null && name != null) retag(context, File(folder, name), late) else null
        var written: String? = null
        if (bytes != null && folder != null && name != null) {
            val song = copied ?: File(folder, name).absolutePath
            val finalName = if (copied != null) DocumentFile.fromSingleUri(context, Uri.parse(copied))?.name ?: name else name
            // Named after the saved file itself, so players that match by name find it beside that file.
            val lrc = finalName.substringBeforeLast('.', finalName) + ".lrc"
            try {
                // A .lrc already there is the user's own, from a player, or another save of the same song under the same
                // name (an .m4a and an .mp3 of one song): it is kept, and players show it for this file too.
                written = SubtitleFiles.save(context, song, lrc, bytes, replace = false)
            } catch (t: Throwable) {
                val code = (t as? SubtitleException)?.code
                if (code == "NAME_TAKEN") Log.i(TAG, "kept the lyrics file already beside the song")
                else Log.w(TAG, "could not write the lyrics file: ${code ?: t.javaClass.simpleName}")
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
        // The download was removed with its files while this was written: its .lrc goes too, and the song if the swap
        // put it back.
        if (dropWritten) {
            written?.let { deleteWritten(context, it) }
            retagged?.delete()
        }
    }

    /**
     * Adds [lyrics] to the finished song at [song] (see `nativeAddLyrics`): a copy with the tag is written beside it as a
     * hidden temp file, synced, and renamed over the song, so the song is never half-written and a player that has it
     * open keeps reading the old one. Only when the song is the file Maglev saved and nothing changed it meanwhile: same
     * size and time before and after the copy, so a file the user moved, replaced or is editing is left alone. Returns
     * the song when it was swapped, null when it was left as it was. Any failure keeps the song as it is.
     */
    private fun retag(context: Context, song: File, lyrics: String): File? {
        if (!song.isFile || song.extension.lowercase() !in FORMATS) return null
        val size = song.length()
        val time = song.lastModified()
        val tmp = File(song.parentFile ?: return null, ".${song.name}.lyrics.tmp")
        return try {
            tmp.delete()
            val code = NativeCore.nativeAddLyrics(song.path, tmp.path, lyrics)
            if (code != 0) {
                Log.w(TAG, "could not add the lyrics to the file: $code")
                return null
            }
            java.io.RandomAccessFile(tmp, "rw").use { it.fd.sync() }
            if (!song.isFile || song.length() != size || song.lastModified() != time) return null
            if (!tmp.renameTo(song)) return null
            Log.i(TAG, "added late lyrics to the file")
            // Music apps read the tags from the media store, which keeps the old ones until the file is scanned again.
            if (!GalleryHide.hidden(context)) MediaScannerConnection.scanFile(context, arrayOf(song.path), null, null)
            song
        } catch (t: Throwable) {
            Log.w(TAG, "could not add the lyrics to the file: ${t.javaClass.simpleName}")
            null
        } finally {
            tmp.delete()
        }
    }

    private fun deleteWritten(context: Context, where: String) {
        try {
            if (where.startsWith("content://")) SafStorageManager.deleteDocument(context, Uri.parse(where)) else File(where).delete()
        } catch (t: Throwable) {
            Log.w(TAG, "could not delete a lyrics file: ${t.javaClass.simpleName}")
        }
    }
}
