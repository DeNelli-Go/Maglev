package com.maglev.engine.videosites

import android.content.Context
import android.util.Log
import java.io.File
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/**
 * The JavaScript engine yt-dlp runs to solve YouTube's signature and "n" challenges: QuickJS's `qjs`, which the
 * youtubedl-android library ships as `lib/<abi>/libqjs.so`. Android unpacks it into the app's native library folder,
 * the only app folder it lets an app run programs from, and the library's `YoutubeDL.execute` passes
 * `--js-runtimes quickjs:<that path>` to every yt-dlp run, so Maglev adds no option of its own.
 *
 * What Maglev does here: run the file once to learn whether it works on this phone (a data partition mounted noexec, a
 * missing file or a crash all leave yt-dlp without an engine, and yt-dlp only warns), so a failed YouTube read can say
 * so instead of blaming the age of yt-dlp, and so the faster player-client list is used only when an engine really runs.
 *
 * yt-dlp 2025.11.12 added `--js-runtimes`. yt-dlp finds the engine from its `--help` line ("QuickJS version ..." or
 * "QuickJS-ng version ..."), so the file's name doesn't matter.
 *
 * EJS and engines: https://github.com/yt-dlp/yt-dlp/wiki/EJS
 * The option and the engine check: https://github.com/yt-dlp/yt-dlp/blob/master/yt_dlp/utils/_jsruntime.py
 * Native library folder: https://developer.android.com/reference/android/content/pm/ApplicationInfo#nativeLibraryDir
 */
object JsEngine {
    private const val TAG = "MaglevJsEngine"
    private const val LIB = "libqjs.so"

    /** How long the one check run may take. `qjs --help` prints at once; a hang means it can't be used. */
    private const val PROBE_MS = 3000L

    /** The most of the check run's output kept: the version line is the first one. */
    private const val PROBE_MAX_CHARS = 4096

    /** The first yt-dlp release with `--js-runtimes`. */
    private val FIRST_WITH_OPTION = listOf(2025, 11, 12)

    /** yt-dlp's own version pattern for QuickJS and QuickJS-NG (`QuickJsRuntime._info`). */
    private val VERSION_LINE = Regex("""(?m)^QuickJS(?:-ng)?\s+version\s+\S+""")

    @Volatile
    private var works: Boolean? = null

    private val firstRunLogged = AtomicBoolean(false)

    /** The engine file when it is there and marked runnable, else null. Says nothing about whether it really runs. */
    fun file(context: Context): File? = try {
        val dir = context.applicationInfo.nativeLibraryDir
        if (dir == null) null else File(dir, LIB).takeIf { it.isFile && it.canExecute() }
    } catch (t: Throwable) {
        null
    }

    /**
     * True when the engine runs on this phone: `libqjs.so --help` printed QuickJS's version line within [PROBE_MS]. Run
     * once per process and kept; the file only changes with an app update, which starts a new process. Blocks for up
     * to [PROBE_MS] the first time, so call it off the main thread.
     */
    fun works(context: Context): Boolean {
        works?.let { return it }
        synchronized(this) {
            works?.let { return it }
            val f = file(context)
            val ok = f != null && probe(f)
            if (!ok) Log.w(TAG, if (f == null) "libqjs.so is missing or can't be run" else "libqjs.so --help gave no QuickJS version line")
            works = ok
            return ok
        }
    }

    /** True when yt-dlp of [ytDlpVersion] gets a working engine: it takes `--js-runtimes` and the engine runs. */
    fun used(context: Context, ytDlpVersion: String?): Boolean = knowsOption(ytDlpVersion) && works(context)

    /** True once per process: the caller logs that YouTube read's yt-dlp warnings. */
    fun claimFirstRunLog(): Boolean = firstRunLogged.compareAndSet(false, true)

    private fun probe(f: File): Boolean = try {
        // quickjs's --help exits 1, so only the output counts, as in yt-dlp.
        val p = ProcessBuilder(f.absolutePath, "--help").redirectErrorStream(true).start()
        p.outputStream.close()
        val out = StringBuilder()
        // A reader thread keeps a full pipe from stalling the process past the time limit.
        val reader = Thread {
            try {
                p.inputStream.bufferedReader().use { r ->
                    val buf = CharArray(1024)
                    while (true) {
                        val n = r.read(buf)
                        if (n < 0) break
                        synchronized(out) { if (out.length < PROBE_MAX_CHARS) out.append(buf, 0, minOf(n, PROBE_MAX_CHARS - out.length)) }
                    }
                }
            } catch (_: Exception) {
            }
        }
        reader.isDaemon = true
        reader.start()
        if (!p.waitFor(PROBE_MS, TimeUnit.MILLISECONDS)) {
            p.destroyForcibly()
            false
        } else {
            reader.join(500)
            looksLikeQuickJs(synchronized(out) { out.toString() })
        }
    } catch (t: Throwable) {
        false
    }

    /** True when [help] (`qjs --help` output) holds the version line yt-dlp looks for. */
    internal fun looksLikeQuickJs(help: String?): Boolean = help != null && VERSION_LINE.containsMatchIn(help)

    /**
     * True when yt-dlp [version] (`2025.11.12`, a nightly's `2025.11.12.123456`, or a build with a suffix such as
     * `2025.11.12+dev`) takes `--js-runtimes`. Each of the first three parts is read from its leading digits.
     */
    internal fun knowsOption(version: String?): Boolean {
        val parts = version?.trim()?.split('.') ?: return false
        if (parts.size < 3) return false
        val nums = parts.take(3).map { p -> p.takeWhile { it.isDigit() }.toIntOrNull() ?: return false }
        for (i in 0 until 3) {
            if (nums[i] != FIRST_WITH_OPTION[i]) return nums[i] > FIRST_WITH_OPTION[i]
        }
        return true
    }

    /** One line for the debug log: whether the engine runs, and whether the yt-dlp in use gets it. */
    fun statusLine(context: Context, ytDlpVersion: String?): String {
        val state = when {
            file(context) == null -> "missing"
            works(context) -> "runs"
            else -> "doesn't run"
        }
        val used = state == "runs" && knowsOption(ytDlpVersion)
        return "JavaScript engine for YouTube (QuickJS): $state, ${if (used) "passed to yt-dlp" else "not passed to yt-dlp"}"
    }
}
