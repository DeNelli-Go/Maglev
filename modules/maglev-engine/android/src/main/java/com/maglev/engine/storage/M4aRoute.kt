package com.maglev.engine.storage

import android.content.Context
import android.os.StatFs
import android.util.Log
import com.maglev.engine.NativeCore
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream

/**
 * Saves AAC sound as an `.m4a` that carries its title, artist, album, track number and cover, without re-encoding.
 *
 * Media3's muxer writes no such tags and Android has no writer for them, so Rust (`nativeMp4Tag`) writes a copy of the
 * file with them. A plain M4A or MP4 is tagged as it came from the site. Anything else (a stream's MPEG-TS or fragmented
 * pieces, a video's sound, a fragmented M4A) is first copied into a plain M4A in app storage by
 * [StreamMuxer.extractAudio], then tagged. The routes follow [OpusRoute]: the file under the real name only ever appears
 * whole, because the work happens in a temp file and one rename in the same folder puts it in place.
 *
 * The tags are never worth a lost download: when they can't be written, for any reason, the sound is saved without them,
 * the way it was saved before tags existed (a plain file kept as it came, a stream's or a video's sound copied out). Only
 * that save itself can fail the download.
 *
 * Blocking: call it on an IO thread. Nothing here logs a path.
 */
internal object M4aRoute {
    private const val TAG = "M4aRoute"
    private const val WORK_DIR = "join"

    /** The replies of `nativeMp4Tag` that are not 0. */
    private const val NATIVE_NOT_PLAIN = 3

    /** The share of the bar reached once the tagged file is written and synced. */
    private const val SYNC_PERMILLE = 990

    private const val COPY_BUFFER = 1 shl 20

    /** What goes into the tags: [cover] is a JPEG already sized for a tag (see [Mp3Converter.prepareCover]), empty for none. */
    class Spec(val title: String, val artist: String, val album: String, val track: Int, val cover: ByteArray) {
        val isEmpty: Boolean get() = title.isBlank() && artist.isBlank() && album.isBlank() && track <= 0 && cover.isEmpty()
    }

    /** How one save went, for the log. No path. */
    data class Report(val route: String, val tagged: Boolean, val bytes: Long)

    private class NotTagged(code: Int) : Exception("tag writer answered $code")

    /**
     * Writes the sound of [source] to [output] (which must not exist), tagged when it can be. [asIs] says [source] is
     * already the sound, so without tags it is kept as it came. The work files for download [id] are gone when this
     * returns. Throws [StreamMuxer.MuxException] with a plain message only when even the untagged save failed, or
     * [Mp3Converter.Cancelled] when [isCancelled] turned true.
     */
    fun convert(
        context: Context,
        id: String,
        source: File,
        output: File,
        spec: Spec,
        asIs: Boolean,
        isCancelled: () -> Boolean,
        onProgress: (Int) -> Unit,
    ): Report {
        if (output.exists()) throw StreamMuxer.MuxException("The output file already exists")
        onProgress(-1)
        if (!spec.isEmpty) {
            val route = try {
                tagged(context, id, source, output, spec, isCancelled, onProgress)
            } catch (c: Mp3Converter.Cancelled) {
                throw c
            } catch (t: Throwable) {
                // An old engine without the writer, a file it can't read, a full disk: the sound is saved without tags.
                Log.w(TAG, "saved without tags (${t.javaClass.simpleName}: ${t.message})")
                null
            }
            if (route != null) {
                onProgress(1000)
                return Report(route, true, output.length())
            }
        }
        if (isCancelled()) throw Mp3Converter.Cancelled()
        if (asIs) keepAsIs(source, output) else StreamMuxer.extractAudio(context, id, source, output)
        onProgress(1000)
        return Report(if (asIs) "kept as it came" else "copied out", false, output.length())
    }

    /** Writes the tagged file to [output] and names the route taken. Throws when it can't, leaving nothing behind. */
    private fun tagged(
        context: Context,
        id: String,
        source: File,
        output: File,
        spec: Spec,
        isCancelled: () -> Boolean,
        onProgress: (Int) -> Unit,
    ): String {
        val folder = output.parentFile ?: throw NotTagged(-1)
        val tmp = File(folder, output.name + ".mux.tmp")
        // The tagged copy is about as big as its source, plus the cover.
        val work = workFile(context, id, folder, source.length() * 2)
        var plain: File? = null
        tmp.delete()
        work?.delete()
        try {
            val dest = work ?: tmp
            var r = tag(source, dest, spec)
            if (r == NATIVE_NOT_PLAIN) {
                if (isCancelled()) throw Mp3Converter.Cancelled()
                // Not a plain M4A: copy the sound into one first (no re-encoding), then tag that.
                val p = File(workDir(context).also { it.mkdirs() }, StreamMuxer.workName(id).removeSuffix(".mp4") + "-sound.m4a")
                plain = p
                p.delete()
                StreamMuxer.extractAudio(context, id, source, p)
                dest.delete()
                r = tag(p, dest, spec)
            }
            if (r != 0) throw NotTagged(r)
            if (isCancelled()) throw Mp3Converter.Cancelled()
            if (work == null) {
                onProgress(SYNC_PERMILLE)
                FileOutputStream(tmp, true).use { it.fd.sync() }
            } else {
                // The copy to shared storage can take a while, so it reports its own share of the bar.
                Mp3Route.copyDurably(work, tmp, isCancelled, onProgress)
            }
            if (!tmp.renameTo(output)) throw NotTagged(-1)
            return if (work == null) "save folder" else "app storage"
        } finally {
            work?.delete()
            plain?.delete()
            // Gone already after the rename; otherwise a half file that must not stay.
            tmp.delete()
        }
    }

    private fun tag(src: File, dest: File, spec: Spec): Int =
        NativeCore.nativeMp4Tag(src.path, dest.path, spec.title, spec.artist, spec.album, spec.track, spec.cover, true)

    /**
     * The downloaded file as it came, under its real name: a copy through `<name>.mux.tmp` and a rename, so the part stays
     * until the engine takes the result. When there is no room for a copy the part itself is moved, which needs none;
     * [com.maglev.engine.MuxRunner] then moves it back if the engine can't take the result, so the song is never lost.
     */
    private fun keepAsIs(source: File, output: File) {
        val tmp = File(output.parentFile, output.name + ".mux.tmp")
        try {
            tmp.delete()
            FileInputStream(source).use { input ->
                FileOutputStream(tmp).use { out ->
                    input.copyTo(out, COPY_BUFFER)
                    out.flush()
                    out.fd.sync()
                }
            }
            if (tmp.renameTo(output)) return
        } catch (t: Throwable) {
            Log.w(TAG, "copy failed (${t.javaClass.simpleName}), moving the file instead")
        } finally {
            tmp.delete()
        }
        if (!source.renameTo(output)) throw StreamMuxer.MuxException(StreamMuxer.failedMessage(true))
    }

    private fun workDir(context: Context) = File(context.noBackupFilesDir, WORK_DIR)

    /** The app-storage work file to use, or null when the file should be written straight into [folder]. */
    private fun workFile(context: Context, id: String, folder: File, need: Long): File? {
        if (Mp3Route.isAppStorage(context, folder)) return null
        val dir = workDir(context)
        dir.mkdirs()
        val fits = try {
            val w = StatFs(dir.path)
            val d = StatFs(folder.path)
            StreamMuxer.roomForWork(need, w.availableBytes, w.totalBytes, d.availableBytes, d.totalBytes)
        } catch (_: IllegalArgumentException) {
            false
        }
        return if (fits) File(dir, StreamMuxer.workName(id).removeSuffix(".mp4") + ".m4a") else null
    }
}
