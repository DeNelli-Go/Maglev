package com.maglev.engine

import com.maglev.engine.storage.StreamMuxer
import java.io.File

/**
 * How the extracted sound is converted (`audio_convert` in the download's snapshot). [format] is `mp3` (decoded and
 * encoded again), `opus` (the Opus packets rewrapped into an Ogg Opus file as they are) or `m4a` (the AAC sound kept
 * and tagged). [kbps] is for MP3 only: 0 means variable bit rate, otherwise a constant one; it is 0 for the others.
 * [coverPath] is a picture file in app storage, empty for none. [album], [track] and [asIs] are M4A's: [asIs] says the
 * downloaded file is the sound itself, so it is kept as it came when the tags can't be written.
 */
internal data class AudioConvert(
    val format: String,
    val kbps: Int,
    val title: String,
    val artist: String,
    val coverPath: String,
    val album: String = "",
    val track: Int = 0,
    val asIs: Boolean = false,
) {
    companion object {
        /** Reads the snapshot's `audio_convert` map. Null when the download keeps the site's sound as it is. */
        fun from(raw: Any?): AudioConvert? {
            val m = raw as? Map<*, *> ?: return null
            val format = m["format"] as? String
            if (format != "mp3" && format != "opus" && format != "m4a") return null
            return AudioConvert(
                format = format,
                kbps = (m["kbps"] as? Number)?.toInt() ?: 0,
                title = m["title"] as? String ?: "",
                artist = m["artist"] as? String ?: "",
                coverPath = m["cover_path"] as? String ?: "",
                album = m["album"] as? String ?: "",
                track = (m["track"] as? Number)?.toInt() ?: 0,
                asIs = m["as_is"] == true,
            )
        }
    }
}

/**
 * One download that waits for its video+audio parts to be joined, its audio track extracted, or (with [remux]) its one
 * downloaded MPEG-TS stream rewrapped into the mp4 [output]. A failed rewrap is not an error: Rust keeps the `.ts`.
 */
internal data class MuxJob(
    val id: String,
    val folder: String,
    val name: String,
    val extractAudio: Boolean = false,
    val convert: AudioConvert? = null,
    val remux: Boolean = false,
) {
    val video: File get() = File(folder, "$name.video.part")
    val audio: File get() = File(folder, "$name.audio.part")
    val source: File get() = File(folder, "$name.part")
    val output: File get() = File(folder, name)
}

/**
 * Which waiting downloads still need a join started. A download is handed out once per wait: the id is remembered
 * until the download leaves `verifying` (the join finished, failed, or was removed) or [release] is called.
 * Pure: no Android, no I/O. Guarded by itself; callers may use it from several threads.
 */
internal class MuxTracker {
    private val started = HashSet<String>()

    /** The downloads in [downloads] that are waiting for a join and have not been handed out yet. */
    fun claim(downloads: List<Map<String, Any?>>): List<MuxJob> {
        val jobs = ArrayList<MuxJob>()
        synchronized(started) {
            val waiting = HashSet<String>()
            for (d in downloads) {
                val id = d["id"] as? String ?: continue
                if (d["state"] == "verifying" && d["mux_needed"] == true) {
                    waiting.add(id)
                    if (started.add(id)) {
                        val folder = d["folder"] as? String
                        val name = d["name"] as? String
                        val extractAudio = d["extract_audio"] == true
                        val convert = AudioConvert.from(d["audio_convert"])
                        val remux = !extractAudio && d["remux_to_mp4"] == true
                        if (folder != null && name != null) jobs.add(MuxJob(id, folder, name, extractAudio, convert, remux))
                    }
                }
            }
            started.retainAll(waiting)
        }
        return jobs
    }

    /**
     * True while [id] is still waiting for its join or conversion. The poll drops an id when its download is removed or
     * leaves `verifying`, so a long conversion reads this to learn that nobody wants its result any more.
     */
    fun isWaiting(id: String): Boolean = synchronized(started) { id in started }

    /** Lets the next poll hand [id] out again (Rust could not be told, so the join must be reported again). */
    fun release(id: String) {
        synchronized(started) { started.remove(id) }
    }
}

/** What [MuxRunner.run] did. */
internal enum class MuxOutcome {
    /** The join is in place (done now, or found done) and Rust was told. */
    JOINED,

    /** The join failed and Rust was told (`MUX_FAILED`, Retry joins again; a failed rewrap finishes as the `.ts`). */
    FAILED_REPORTED,

    /** Rust could not be told. Nothing is left behind except the parts; the next poll tries again. */
    NOT_REPORTED,
}

internal object MuxRunner {
    /**
     * Joins one download's parts, then reports the result through [finish] (`nativeFinishMux`: id, ok, message; it
     * returns true when Rust accepted the report). [mux] is [StreamMuxer.mux] in production. Blocking.
     *
     * - A part that is missing fails at once with a plain message, without starting the muxer.
     * - An output that already exists means an earlier run finished the join (the muxer renames its temp file only
     *   when it has stopped cleanly) and the app died before Rust was told. The output is reported as joined instead
     *   of failing with "already exists" on every retry. Rust makes the name unique before the download starts, so
     *   the file is ours. An empty file is not a join: it is removed and the join runs again.
     * - If Rust cannot be told, a file this run created is removed so no orphan stays behind. When [convert] answered
     *   true it moved the downloaded part itself into place (an M4A kept as it came, with no room for a copy), so the
     *   output holds the only bytes: it is moved back to the part instead, so the next poll starts over from the
     *   download, and kept when even that fails. When the download was removed meanwhile ([stillWanted] false) the moved
     *   output is deleted instead, since nobody owns the part any more.
     */
    fun run(
        job: MuxJob,
        mux: (File, File, File) -> Unit,
        finish: (id: String, ok: Boolean, message: String) -> Boolean,
        extract: (File, File) -> Unit = { _, _ -> throw StreamMuxer.MuxException("Audio extraction isn't configured") },
        convert: (File, File, AudioConvert) -> Boolean = { _, _, _ -> throw StreamMuxer.MuxException("Audio conversion isn't configured") },
        remux: (File, File) -> Unit = { _, _ -> throw StreamMuxer.MuxException("The MP4 rewrap isn't configured") },
        stillWanted: () -> Boolean = { true },
    ): MuxOutcome {
        val out = job.output
        var ok = false
        var message: String? = null
        var createdNow = false
        var moved = false
        try {
            if (out.isFile && out.length() > 0) {
                ok = true
            } else if (job.remux) {
                if (!job.source.isFile) {
                    message = "A downloaded part is missing"
                } else {
                    if (out.exists()) out.delete()
                    remux(job.source, out)
                    ok = true
                    createdNow = true
                }
            } else if (job.extractAudio) {
                if (!job.source.isFile) {
                    message = "A downloaded part is missing"
                } else {
                    if (out.exists()) out.delete()
                    if (job.convert != null) moved = convert(job.source, out, job.convert) else extract(job.source, out)
                    ok = true
                    createdNow = true
                }
            } else if (!job.video.isFile || !job.audio.isFile) {
                message = "A downloaded part is missing"
            } else {
                if (out.exists()) out.delete()
                mux(job.video, job.audio, out)
                ok = true
                createdNow = true
            }
        } catch (e: StreamMuxer.MuxException) {
            message = e.message
        } catch (_: Throwable) {
            // Anything the platform threw: plain words for the person, the detail was logged where it happened.
            message = when (job.convert?.format) {
                "mp3" -> com.maglev.engine.storage.Mp3Route.FAILED
                "opus" -> com.maglev.engine.storage.OpusRoute.FAILED
                else -> StreamMuxer.failedMessage(job.extractAudio)
            }
        }
        val told = finish(job.id, ok, message ?: "")
        if (told) return if (ok) MuxOutcome.JOINED else MuxOutcome.FAILED_REPORTED
        if (ok && createdNow) {
            try {
                // A rename is one step, so after a process death mid-move the bytes are under one name or the other.
                // Only while the download still waits: once it was removed Rust deleted its part, and a part renamed back
                // would be an orphan nobody owns.
                if (moved && stillWanted()) {
                    if (!out.renameTo(job.source)) return MuxOutcome.NOT_REPORTED
                } else {
                    out.delete()
                }
            } catch (_: Throwable) {
                // nothing more to do; the next poll joins again over it
            }
        }
        return MuxOutcome.NOT_REPORTED
    }
}
