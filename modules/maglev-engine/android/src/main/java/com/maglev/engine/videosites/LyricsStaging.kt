package com.maglev.engine.videosites

import android.content.Context
import android.media.MediaScannerConnection
import android.net.Uri
import android.system.Os
import android.util.Log
import androidx.documentfile.provider.DocumentFile
import com.maglev.engine.EngineHost
import com.maglev.engine.NativeCore
import com.maglev.engine.share.QuickSharePrefs
import com.maglev.engine.storage.SafStorageManager
import com.maglev.engine.storage.StorageManager
import com.maglev.engine.subtitles.SubtitleException
import com.maglev.engine.subtitles.SubtitleFiles
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * The song's words for one audio save (MP3, Opus or M4A), when the Lyrics setting is on.
 *
 * Only a song gets lyrics work ([Lyrics.isMusic]): without a track, artist or album from the read, or a music site,
 * nothing is fetched, sent or written. LRCLIB is never asked about a read that used your account, a video the site
 * says is not public, or a clip whose song name or artist is a placeholder or the uploader (`lyricsPrivate`); the
 * site's own subtitles may still be tried, as Save subtitles would. LRCLIB only ever gets the read's own song name, song
 * artist, album and length ([Lyrics.queriesOf]), never a title the person typed.
 *
 * The lookup starts right after the download is added, so it runs while the sound downloads, and its result waits in
 * `files/lyrics-staging/<downloadId>/` (`synced.lrc` or `plain.txt`) from the moment it is found. The site's own
 * subtitles come first, for at most [CAPTIONS_WAIT_MS] once yt-dlp runs; LRCLIB is asked only when they give none or are
 * too slow, or at once when the
 * read has no subtitle track ([lookUp]). The conversion or tag step embeds lyrics already found ([forEmbed]), waiting
 * at most [EMBED_WAIT_MS] for a lookup still running, always as plain text, and leaves a stamp of the file it wrote ([saved]). Lyrics that come after
 * that wait are not lost: once the download is finished they are added to the saved file itself ([retag]: a copy with
 * the tag, renamed over the song) when it is still the file the stamp names and sits in a folder Maglev writes
 * directly, and synced lyrics are written next to it as `<name>.lrc` ([place]), a folder picked with the system
 * picker included. Plain lyrics are only embedded: players read a `.lrc` without timestamps as no lyrics.
 *
 * Lyrics never fail or mark a download: nothing found, a failed lookup, or one that died with the app writes
 * nothing and shows nothing. Turning the setting off stops a lookup still running, before LRCLIB is asked, and keeps
 * nothing it found: the tag step, the lookup's end and [placeOne] each check it. Removing the download deletes its
 * folder ([discard]) and, with its files, the `.lrc` Maglev wrote ([removePlaced]).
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
    /** The size, time and inode of the file the tag step wrote ([saved]): [retag] touches only that file. */
    private const val STAMP = ".stamp"
    /** How many times adding late lyrics failed in a way a later try may fix (storage full, a read or write error). */
    private const val TRIES = ".tries"
    private const val MAX_TRIES = 3
    /** A failed add is tried again on a poll at least this long after the last try. */
    private const val RETRY_AFTER_MS = 30_000L
    /** The copy [retag] writes beside the song, named after the download id so the name stays short: `.<id>.lyrics.tmp`. */
    private const val TEMP_SUFFIX = ".lyrics.tmp"
    private val TEMP_NAME = Regex("""\.[A-Za-z0-9_-]+\.lyrics\.tmp""")

    /** An unclaimed folder (its download is gone from the list or never finished) older than this is swept. */
    private const val SWEEP_AFTER_MS = 7L * 24 * 60 * 60 * 1000

    private val FORMATS = setOf("mp3", "opus", "m4a")

    /** How long the tag step waits for a lookup still running before it writes the file without lyrics. */
    const val EMBED_WAIT_MS = 10_000L

    /**
     * How long the site's subtitles may take, counted from when the yt-dlp call is running, before LRCLIB is asked
     * instead: the second yt-dlp call can take far longer than the tag step's wait, and LRCLIB answers in a second or
     * two. Starting yt-dlp and waiting for its file lock don't count, so a slow start is not taken for a site with no
     * subtitles.
     */
    const val CAPTIONS_WAIT_MS = 6_000L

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
     * album, as YouTube does for official music uploads: a vlog's subtitles are not lyrics. The site's subtitles come
     * first and LRCLIB only on a miss ([lookUp]). `lyrics_private` (a read with your account, a video that is not
     * public, or a placeholder song name or artist) leaves LRCLIB out.
     */
    fun start(context: Context, downloadId: String, opts: Map<String, Any?>) {
        // Only a sound save is a candidate: a video or a file add says nothing here, so the log stays about songs.
        if ((opts["audio_format"] as? String) !in FORMATS || !downloadId.matches(Regex("[A-Za-z0-9_-]+"))) return
        // Each way out below logs one line with the download id and the reason only (no song names), so a save that
        // got no lyrics shows why in logcat.
        fun skip(why: String) { Log.i(TAG, "lyrics $downloadId: no lookup, $why") }
        if (!QuickSharePrefs.lyrics(context)) return skip("the Lyrics setting is off")
        val title = (opts["audio_title"] as? String)?.trim().orEmpty()
        if (title.isEmpty()) return skip("no title")
        val album = (opts["audio_album"] as? String).orEmpty()
        val track = (opts["lyrics_track"] as? String).orEmpty()
        val songArtist = (opts["lyrics_artist"] as? String).orEmpty()
        val lead = (opts["lyrics_lead"] as? String).orEmpty()
        val rawPage = opts["page_url"] as? String
        if (!Lyrics.isMusic(track, songArtist, album, rawPage)) return skip("the read named no song, artist or album and the page is not a music site")
        // Download options sends it in `stats` only; a playlist's add also has it in `video`.
        fun secsIn(key: String) = ((opts[key] as? Map<*, *>)?.get("duration_sec") as? Number)?.toDouble()
        val duration = secsIn("video") ?: secsIn("stats")
        val page = rawPage?.takeIf { it.startsWith("https://", ignoreCase = true) }
        val captions = (opts["lyrics_captions"] as? String)?.takeIf { page != null && it.matches(Regex("[A-Za-z0-9_-]{1,32}")) }
        // Nothing about a signed-in or non-public video goes to a third party, and only what the read gave goes to LRCLIB.
        val queries = if (opts["lyrics_private"] == true) emptyList() else Lyrics.queriesOf(track, songArtist, lead, album, duration)
        if (captions == null && queries.isEmpty()) {
            return skip(when {
                opts["lyrics_private"] == true -> "LRCLIB is not asked (not public, or a placeholder or the poster as the artist) and the site has no subtitle track"
                track.isBlank() -> "the read named no song name, and the site has no subtitle track"
                songArtist.isBlank() -> "the read named no song artist, and the site has no subtitle track"
                else -> "the song name or artist is a placeholder, and the site has no subtitle track"
            })
        }
        Log.i(TAG, "lyrics $downloadId: looking up (subtitles ${if (captions != null) "first" else "none"}, ${queries.size} LRCLIB queries)")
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
                lookUp(context, downloadId, page, captions, queries)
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
                // The Lyrics setting was turned off while it looked: nothing is kept.
                if (!QuickSharePrefs.lyrics(context)) {
                    d.deleteRecursively()
                    return@synchronized
                }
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
     * The site's subtitles in [captions] first, and LRCLIB with [queries] only when they give none or are too slow: a song the site has
     * words for sends nothing to a third party. With no subtitle track LRCLIB is asked at once, so its answer is usually
     * there before the tag step needs it. The first answer is final and is staged at once by [start]: subtitles are
     * always synced, and LRCLIB is the last source. Releases the subtitles' hold that [start] took whenever they are not
     * read.
     */
    private fun lookUp(context: Context, id: String, page: String?, captions: String?, queries: List<Lyrics.Query>): Lyrics.Found? {
        // Removed, or the Lyrics setting turned off: nothing more is fetched, and LRCLIB is not asked.
        val stillWanted = { dir(context, id).isDirectory && QuickSharePrefs.lyrics(context) }
        if (captions != null) {
            val subs = if (page != null && stillWanted()) fromCaptions(context, page, captions, id) else { VideoSites.cancel(holderOf(id)); null }
            if (subs != null) {
                Log.i(TAG, "lyrics $id from subtitles")
                return subs
            }
        }
        if (queries.isEmpty() || !stillWanted()) return null
        return Lyrics.lookup(queries, { !stillWanted() })?.also { Log.i(TAG, "lyrics $id from lrclib") }
    }

    /**
     * The site's own subtitles in [language], as lyrics when they read as a song's words. A call still running
     * [CAPTIONS_WAIT_MS] after its yt-dlp process started is stopped, so LRCLIB's answer can still come within the tag
     * step's wait.
     */
    private fun fromCaptions(context: Context, page: String, language: String, id: String): Lyrics.Found? {
        val work = File(context.cacheDir, "lyrics-captions/$id")
        // Set on this thread only, right before the process starts (and again for a retry with your account, which
        // keeps the first timer).
        var stop: kotlinx.coroutines.Job? = null
        val running: () -> Unit = {
            if (stop == null) {
                stop = EngineHost.ioScope.launch {
                    delay(CAPTIONS_WAIT_MS)
                    if (VideoSites.cancel(holderOf(id))) Log.i(TAG, "captions took too long: asking LRCLIB")
                }
            }
        }
        return try {
            work.deleteRecursively()
            val files = VideoSites.fetchSubtitles(context, page, listOf(language), work, holderOf(id), onRunning = running)
            files.firstNotNullOfOrNull { f -> Lyrics.fromCaptions(f.readText()) }
        } catch (t: Throwable) {
            // The code only: yt-dlp's own text can hold the cookies of a read with your account.
            Log.w(TAG, "captions ended: ${(t as? VideoSites.VideoSitesException)?.code ?: t.javaClass.simpleName}")
            null
        } finally {
            stop?.cancel()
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
        // The Lyrics setting was turned off since the add: no wait, nothing embedded, and the lookup stops.
        if (!QuickSharePrefs.lyrics(context)) {
            discard(context, downloadId)
            return ""
        }
        val latch = synchronized(lock) { ended[downloadId] }
        if (latch != null && waitMs > 0) {
            try { latch.await(waitMs, TimeUnit.MILLISECONDS) } catch (_: InterruptedException) { Thread.currentThread().interrupt() }
        }
        if (!QuickSharePrefs.lyrics(context)) {
            discard(context, downloadId)
            return ""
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

    /**
     * The tag step finished writing [file] for [downloadId]: its size, time and inode are kept beside the staged lyrics,
     * so lyrics that come later are added to this file only ([retag]), never to one the user put in its place. Does
     * nothing when there is no lookup for it.
     */
    fun saved(context: Context, downloadId: String, file: File) {
        synchronized(lock) {
            val d = dir(context, downloadId)
            if (!d.isDirectory) return
            val s = stampOf(file) ?: return
            try { File(d, STAMP).writeText("${s.size} ${s.mtime} ${s.inode}") } catch (_: Throwable) {}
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
            // A failed add of late lyrics waits a while before its next try.
            val tries = File(folder, TRIES)
            if (tries.isFile && System.currentTimeMillis() - tries.lastModified() < RETRY_AFTER_MS) continue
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
        // The Lyrics setting was turned off after the lookup started: nothing more is written, the finished file included.
        if (!QuickSharePrefs.lyrics(context)) {
            discard(context, id)
            return
        }
        val folder = d["folder"] as? String
        val name = d["name"] as? String
        val staged = folder != null && StorageManager.customUri(context) != null && StorageManager.isStagingPath(context, folder)
        val copied = if (staged) copiedUri(id) else null
        // The song's copy into the user's folder isn't there yet: try again on a later poll.
        if (staged && copied == null) return
        // The lock is held only to read the staged files: a slow write into a picked folder must not hold up the
        // lookups, the tag step or a removal.
        val (bytes, late, stamp) = synchronized(lock) {
            val staging = dir(context, id)
            val synced = File(staging, SYNCED)
            val read = if (folder != null && name != null && synced.isFile) try { synced.readBytes() } catch (_: Throwable) { null } else null
            // Lyrics that came after the file was written without them: synced ones as plain lines, else the plain ones.
            val words = if (File(staging, MISSED).isFile) {
                try { (read?.toString(Charsets.UTF_8) ?: File(staging, PLAIN).takeIf { it.isFile }?.readText())?.let { Lyrics.plainOf(it) } } catch (_: Throwable) { null }
            } else null
            Triple(read, words, readStamp(staging))
        }
        // Only a file Maglev wrote straight into its folder: a song copied into a picked folder has no path Maglev can
        // swap atomically, so it keeps the file as it is (its .lrc still comes).
        val tagged = if (!late.isNullOrEmpty() && !staged && folder != null && name != null) retag(context, id, File(folder, name), late, stamp) else Retag.NO
        var written: String? = null
        // The .lrc could not be written for a reason a later try may fix (storage full, a read or write error).
        var lrcAgain = false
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
                lrcAgain = if (code != null) code in LRC_RETRY_CODES else t is java.io.IOException
                if (code == "NAME_TAKEN") Log.i(TAG, "kept the lyrics file already beside the song")
                else Log.w(TAG, "could not write the lyrics file${if (lrcAgain) " yet" else ""}: ${code ?: t.javaClass.simpleName}")
            }
        }
        val dropWritten = synchronized(lock) {
            val removed = removedWhilePlacing.remove(id)
            // Done placing in the same step as recording, so a removal after this finds the record, not a write.
            placing.remove(id)
            // Recorded under this download's id only, so removing another download never reaches this file.
            if (written != null && removed == null) placedPrefs(context).edit().putString(id, written).apply()
            val staging = dir(context, id)
            // A full storage or a read or write error may pass: what failed stays staged for a later poll, a few times.
            val tagAgain = tagged == Retag.RETRY && !late.isNullOrEmpty()
            if (removed != null || !(tagAgain || lrcAgain) || !keepForRetry(staging, if (tagAgain) late else null, lrcAgain)) staging.deleteRecursively()
            removed == true
        }
        // The download was removed with its files while this was written: its .lrc goes too, and the song if the swap
        // put it back.
        if (dropWritten) {
            written?.let { deleteWritten(context, it) }
            if (tagged == Retag.DONE && folder != null && name != null) File(folder, name).delete()
        }
    }

    /**
     * Keeps [staging] for another try, unless it was tried [MAX_TRIES] times: at adding [words] to the finished file when
     * they are given, and at writing the `.lrc` when [keepLrc]. Only what failed stays, so a retry does nothing twice: no
     * [words] means the tag is done or will never be, and the `.lrc` goes unless [keepLrc]. Under [lock].
     */
    private fun keepForRetry(staging: File, words: String?, keepLrc: Boolean): Boolean {
        if (!staging.isDirectory || (words.isNullOrEmpty() && !keepLrc)) return false
        val tries = File(staging, TRIES)
        val n = (try { tries.readText().trim().toInt() } catch (_: Throwable) { 0 }) + 1
        if (n >= MAX_TRIES) return false
        return try {
            if (!words.isNullOrEmpty()) File(staging, PLAIN).writeText(words) else File(staging, MISSED).delete()
            if (!keepLrc) File(staging, SYNCED).delete()
            // Its time is when this try ended: [place] waits [RETRY_AFTER_MS] from it.
            tries.writeText(n.toString())
            true
        } catch (_: Throwable) {
            false
        }
    }

    private enum class Retag { DONE, RETRY, NO }

    /** The lyrics file writer's codes for a failure a later try may fix: storage full, or a write that failed. */
    private val LRC_RETRY_CODES = setOf("NO_SPACE", "CANT_WRITE", "IO")

    /** What makes a file the one Maglev wrote: [saved] records it, [retag] compares it. */
    private data class Stamp(val size: Long, val mtime: Long, val inode: Long)

    private fun stampOf(f: File): Stamp? = try {
        val st = Os.stat(f.path)
        // A directory or a missing file is never the song.
        if (!f.isFile) null else Stamp(st.st_size, f.lastModified(), st.st_ino)
    } catch (_: Throwable) {
        null
    }

    private fun readStamp(staging: File): Stamp? = try {
        val (size, mtime, inode) = File(staging, STAMP).readText().trim().split(' ').map { it.toLong() }
        Stamp(size, mtime, inode)
    } catch (_: Throwable) {
        null
    }

    /**
     * Adds [lyrics] to the finished song at [song] (see `nativeAddLyrics`): a copy with the tag is written beside it as a
     * hidden temp file (`.<id>.lyrics.tmp`), synced, given the song's own time, and renamed over the song, so the song
     * is never half-written and a player that has it open keeps reading the old one. Only when [song] is still the file
     * the tag step wrote ([stamp]: size, time and inode), checked before the copy and again right before the rename: a
     * file the user moved, deleted, replaced or edited meanwhile is left alone and the copy is deleted. [Retag.RETRY]
     * when a later try may work (storage full, a read or write error), [Retag.NO] when it never will or must not.
     */
    private fun retag(context: Context, id: String, song: File, lyrics: String, stamp: Stamp?): Retag {
        // No stamp: the tag step did not finish in a run that kept one, so Maglev can't vouch for the file.
        if (stamp == null || song.extension.lowercase() !in FORMATS || stampOf(song) != stamp) return Retag.NO
        val tmp = File(song.parentFile ?: return Retag.NO, ".$id$TEMP_SUFFIX")
        return try {
            tmp.delete()
            when (val code = NativeCore.nativeAddLyrics(song.path, tmp.path, lyrics)) {
                0 -> {}
                // 1 the storage is full, 2 a read or write failed: worth another try.
                1, 2 -> {
                    Log.w(TAG, "could not add the lyrics to the file yet: $code")
                    return Retag.RETRY
                }
                else -> {
                    Log.w(TAG, "could not add the lyrics to the file: $code")
                    return Retag.NO
                }
            }
            java.io.RandomAccessFile(tmp, "rw").use { it.fd.sync() }
            // The song keeps the time it was saved at: a list sorted by date doesn't move it, and sync tools see no new time.
            tmp.setLastModified(stamp.mtime)
            // Gone, moved or changed during the copy: the copy goes, never back into the song's place.
            if (stampOf(song) != stamp) return Retag.NO
            if (!tmp.renameTo(song)) return Retag.RETRY
            Log.i(TAG, "added late lyrics to the file")
            // Music apps read the tags from the media store, which keeps the old ones until the file is scanned again.
            // Scanned even with gallery hiding on: the store's row would otherwise keep the old size and tags.
            MediaScannerConnection.scanFile(context, arrayOf(song.path), null, null)
            Retag.DONE
        } catch (t: java.io.IOException) {
            Log.w(TAG, "could not add the lyrics to the file yet: ${t.javaClass.simpleName}")
            Retag.RETRY
        } catch (t: Throwable) {
            Log.w(TAG, "could not add the lyrics to the file: ${t.javaClass.simpleName}")
            Retag.NO
        } finally {
            tmp.delete()
        }
    }

    /**
     * Deletes the copies [retag] left in [folders] (`.<id>.lyrics.tmp`) when the app died between writing one and
     * renaming it. Call once per process before any lyrics are placed, so it can't delete one that is being written.
     */
    fun sweepTemp(folders: Collection<File>): Int {
        var n = 0
        for (folder in folders.toSet()) {
            val files = try { folder.listFiles() } catch (_: Throwable) { null } ?: continue
            for (f in files) if (f.isFile && TEMP_NAME.matches(f.name) && f.delete()) n++
        }
        return n
    }

    private fun deleteWritten(context: Context, where: String) {
        try {
            if (where.startsWith("content://")) SafStorageManager.deleteDocument(context, Uri.parse(where)) else File(where).delete()
        } catch (t: Throwable) {
            Log.w(TAG, "could not delete a lyrics file: ${t.javaClass.simpleName}")
        }
    }
}
