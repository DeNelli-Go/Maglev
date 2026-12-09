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
 * [StreamMuxer.extractAudio], then tagged; that holds the sound twice at once, so it is tried only when both copies fit.
 * The tag writer copies the file in order through a large buffer, so it writes straight into `<name>.mux.tmp` in the
 * save folder (a work file only pays off for the muxer's many small writes). The file under the real name only ever
 * appears whole: the temp file is synced, the name is claimed in one step that fails if anything took it meanwhile, and
 * one rename in the same folder puts the file in place.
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
    private const val NATIVE_FULL = 1
    private const val NATIVE_NOT_PLAIN = 3

    /** The share of the bar reached once the tagged file is written and synced. */
    private const val SYNC_PERMILLE = 990

    private const val COPY_BUFFER = 1 shl 20

    private const val NAME_TAKEN = "A file with that name appeared in the folder. Try again."

    /** What goes into the tags: [cover] is a JPEG already sized for a tag (see [Mp3Converter.prepareCover]), empty for none. */
    class Spec(val title: String, val artist: String, val album: String, val track: Int, val cover: ByteArray, val lyrics: String = "") {
        val isEmpty: Boolean get() = title.isBlank() && artist.isBlank() && album.isBlank() && track <= 0 && cover.isEmpty() && lyrics.isBlank()
    }

    /**
     * How one save went. [moved] says the downloaded part itself was renamed to the output (no room for a copy), so the
     * output holds the only bytes and [com.maglev.engine.MuxRunner] must move it back if the engine can't take it. No path.
     */
    data class Report(val route: String, val tagged: Boolean, val bytes: Long, val moved: Boolean = false)

    private class NotTagged(code: Int) : Exception("tag writer answered $code")

    /** Something took the output's name while the file was written: the job fails rather than replace it. */
    private class NameTaken : Exception(NAME_TAKEN)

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
        if (output.exists()) throw StreamMuxer.MuxException(NAME_TAKEN)
        onProgress(-1)
        if (!spec.isEmpty) {
            val route = try {
                tagged(context, id, source, output, spec, isCancelled, onProgress)
            } catch (c: Mp3Converter.Cancelled) {
                throw c
            } catch (_: NameTaken) {
                throw StreamMuxer.MuxException(NAME_TAKEN)
            } catch (e: StreamMuxer.MuxException) {
                // The copy-out inside [tagged] failed (storage full, say): the untagged save below would run the same
                // copy again, so its real error goes to the person now.
                throw e
            } catch (t: Throwable) {
                // An old engine without the writer, a file it can't read, a full disk: the sound is saved without tags.
                Log.w(TAG, "saved without tags (${t.javaClass.simpleName})")
                null
            }
            if (route != null) {
                onProgress(1000)
                return Report(route, true, output.length())
            }
        }
        if (isCancelled()) throw Mp3Converter.Cancelled()
        val moved = if (asIs) {
            keepAsIs(source, output)
        } else {
            StreamMuxer.extractAudio(context, id, source, output)
            false
        }
        onProgress(1000)
        return Report(if (moved) "moved" else if (asIs) "kept as it came" else "copied out", false, output.length(), moved)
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
        val need = source.length()
        var plain: File? = null
        tmp.delete()
        try {
            // The tagged copy is about as big as its source, plus the cover. Without room for it the tags are left out
            // before the disk is filled to the last byte.
            if (!fitsOnce(folder, need)) throw NotTagged(NATIVE_FULL)
            var r = tag(source, tmp, spec)
            var route = "save folder"
            if (r == NATIVE_NOT_PLAIN) {
                if (isCancelled()) throw Mp3Converter.Cancelled()
                // Not a plain M4A: copy the sound into one in app storage first (no re-encoding), then tag that.
                val dir = workDir(context).also { it.mkdirs() }
                if (!fitsTwice(dir, folder, need)) throw NotTagged(NATIVE_FULL)
                val p = File(dir, StreamMuxer.workName(id).removeSuffix(".mp4") + "-sound.m4a")
                plain = p
                p.delete()
                StreamMuxer.extractAudio(context, id, source, p)
                tmp.delete()
                r = tag(p, tmp, spec)
                route = "app storage, then save folder"
            }
            if (r != 0) throw NotTagged(r)
            if (isCancelled()) throw Mp3Converter.Cancelled()
            onProgress(SYNC_PERMILLE)
            FileOutputStream(tmp, true).use { it.fd.sync() }
            // Claim the name in one step that fails if anything took it meanwhile (createNewFile is exclusive), so the
            // rename below only ever replaces our own empty placeholder. An empty file left by a death here is removed by
            // the next run, which then saves again.
            if (!output.createNewFile()) throw NameTaken()
            if (!tmp.renameTo(output)) {
                output.delete()
                throw NotTagged(-1)
            }
            return route
        } finally {
            plain?.delete()
            // Gone already after the rename; otherwise a half file that must not stay.
            tmp.delete()
        }
    }

    private fun tag(src: File, dest: File, spec: Spec): Int =
        NativeCore.nativeMp4Tag(src.path, dest.path, spec.title, spec.artist, spec.album, spec.track, spec.lyrics, spec.cover, true)

    /**
     * The downloaded file as it came, under its real name: a copy through `<name>.mux.tmp` and a rename, so the part stays
     * until the engine takes the result. When there is no room for a copy the part itself is moved, which needs none, and
     * true is returned: [com.maglev.engine.MuxRunner] then moves it back if the engine can't take the result, so the song
     * is never lost.
     */
    private fun keepAsIs(source: File, output: File): Boolean {
        val tmp = File(output.parentFile, output.name + ".mux.tmp")
        var copied = false
        try {
            tmp.delete()
            FileInputStream(source).use { input ->
                FileOutputStream(tmp).use { out ->
                    input.copyTo(out, COPY_BUFFER)
                    out.flush()
                    out.fd.sync()
                }
            }
            copied = true
        } catch (t: Throwable) {
            Log.w(TAG, "copy failed (${t.javaClass.simpleName}), moving the file instead")
            tmp.delete()
        }
        // As in [tagged]: the rename only ever replaces our own placeholder.
        if (!output.createNewFile()) {
            tmp.delete()
            throw StreamMuxer.MuxException(NAME_TAKEN)
        }
        if (copied) {
            if (tmp.renameTo(output)) return false
            tmp.delete()
        }
        if (source.renameTo(output)) return true
        output.delete()
        throw StreamMuxer.MuxException(StreamMuxer.failedMessage(true))
    }

    private fun workDir(context: Context) = File(context.noBackupFilesDir, WORK_DIR)

    /** True when [folder] has room for one more file of [need] bytes, with the joiner's margin. */
    private fun fitsOnce(folder: File, need: Long): Boolean = try {
        StatFs(folder.path).availableBytes >= need + need / 5 + StreamMuxer.SPACE_MARGIN
    } catch (_: IllegalArgumentException) {
        false
    }

    /** True when a plain copy of [need] bytes fits in [dir] and its tagged copy in [folder] too, both on one disk or not. */
    private fun fitsTwice(dir: File, folder: File, need: Long): Boolean = try {
        val w = StatFs(dir.path)
        val d = StatFs(folder.path)
        StreamMuxer.roomForWork(need, w.availableBytes, w.totalBytes, d.availableBytes, d.totalBytes)
    } catch (_: IllegalArgumentException) {
        false
    }
}
