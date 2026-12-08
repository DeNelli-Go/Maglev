package com.maglev.engine.videosites

import android.content.Context
import java.io.File

/**
 * The JavaScript engine yt-dlp runs to solve YouTube's signature and "n" challenges: QuickJS-NG's `qjs`, built in CI
 * (scripts/build-quickjs.sh) and packaged as `lib/<abi>/libqjs.so`, which Android unpacks into the app's native
 * library folder, the only app folder it lets an app run programs from. Without an engine yt-dlp still reads YouTube,
 * but can lose formats and get slow links when YouTube changes its challenges, so every read passes it when it is there.
 *
 * yt-dlp 2025.11.12 added `--js-runtimes`; an older copy (the one built into the library can be older) stops on the
 * unknown option, so the option is passed only to a copy that knows it. A missing or unreadable engine, or a copy with no
 * version, means no option: yt-dlp runs as it did before. The solver scripts ship inside the zipimport `yt-dlp` file
 * Maglev runs, so nothing is fetched at run time (`--remote-components` stays off).
 *
 * yt-dlp finds QuickJS-NG from the path's `--help` line ("QuickJS-ng version ..."), so the file's name doesn't matter.
 *
 * EJS and engines: https://github.com/yt-dlp/yt-dlp/wiki/EJS
 * The option and the engine check: https://github.com/yt-dlp/yt-dlp/blob/master/yt_dlp/utils/_jsruntime.py
 * Native library folder: https://developer.android.com/reference/android/content/pm/ApplicationInfo#nativeLibraryDir
 */
object JsEngine {
    private const val LIB = "libqjs.so"

    /** The first yt-dlp release with `--js-runtimes`. */
    private val FIRST_WITH_OPTION = listOf(2025, 11, 12)

    /** The engine file when it is there and can run, else null. */
    fun file(context: Context): File? = try {
        val dir = context.applicationInfo.nativeLibraryDir
        if (dir == null) null else File(dir, LIB).takeIf { it.isFile && it.canExecute() }
    } catch (t: Throwable) {
        null
    }

    /** The `--js-runtimes` value for a yt-dlp of [ytDlpVersion], or null when the option must be left out. */
    fun runtimeOption(context: Context, ytDlpVersion: String?): String? {
        if (!knowsOption(ytDlpVersion)) return null
        return file(context)?.let { "quickjs:${it.absolutePath}" }
    }

    /** True when yt-dlp [version] (`2025.11.12`, or a nightly's `2025.11.12.123456`) takes `--js-runtimes`. */
    internal fun knowsOption(version: String?): Boolean {
        val parts = version?.trim()?.split('.')?.take(3)?.map { it.toIntOrNull() ?: return false } ?: return false
        if (parts.size < 3) return false
        for (i in 0 until 3) {
            if (parts[i] != FIRST_WITH_OPTION[i]) return parts[i] > FIRST_WITH_OPTION[i]
        }
        return true
    }

    /** One line for the debug log: whether the engine is in place, and whether the yt-dlp in use gets it. */
    fun statusLine(context: Context, ytDlpVersion: String?): String {
        val found = file(context) != null
        val used = found && knowsOption(ytDlpVersion)
        return "JavaScript engine for YouTube (QuickJS-NG): ${if (found) "found" else "missing"}, ${if (used) "passed to yt-dlp" else "not passed to yt-dlp"}"
    }
}
