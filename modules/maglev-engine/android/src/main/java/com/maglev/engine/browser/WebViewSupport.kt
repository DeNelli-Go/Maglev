package com.maglev.engine.browser

import android.app.ActivityManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.util.Log
import android.webkit.CookieManager
import android.webkit.WebSettings
import android.webkit.WebView
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * Whether this phone has a WebView Maglev can use, and safe ways to reach the WebView's cookie jar and user agent.
 *
 * A phone can have no working WebView at all: on Android 7 to 9, Chrome provides it, and with Chrome and Android System
 * WebView both turned off (or broken) there is no provider. Then `CookieManager.getInstance()`,
 * `WebSettings.getDefaultUserAgent`, `WebStorage` and `new WebView` throw (`MissingWebViewPackageException`,
 * an `AndroidRuntimeException`). Downloads, torrents and video links need none of them, so every WebView call outside
 * the browser view goes through here and gets "" or nothing instead of a throw, and the screens hide what needs one.
 *
 * A load failure (any throw while the WebView or its cookie jar is first made) is remembered, so no later call tries the
 * broken provider again; [recheck] asks again each time Maglev comes back to the front, so turning Chrome or Android
 * System WebView back on brings the browser back without closing Maglev. "Android names no provider" is never
 * remembered: nothing was loaded, so it is asked again every time.
 *
 * One failure can't be undone without a new process: a class whose static setup threw (`ExceptionInInitializerError`,
 * then `NoClassDefFoundError` on every later use) stays broken for the life of the process. androidx.webkit's
 * `WebViewFeature` and `ProfileStore` load the WebView in such a setup, so calling them while Android names no
 * provider breaks them for good, and a later WebView then can't be set up even after the person turns the provider
 * back on. So nothing touches androidx.webkit before [loaded] says the WebView itself loaded, and a broken class seen
 * anyway is kept in [needsRestart]: [recheck] then stays false and the screens offer to restart Maglev.
 */
object WebViewSupport {
    private const val TAG = "MaglevWebView"

    /**
     * A user agent for requests made without a WebView: Chrome on Android in its reduced form (the Android version and
     * model fixed, as Chrome itself sends them). Used only when the WebView can't tell its own.
     */
    const val FALLBACK_USER_AGENT =
        "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Mobile Safari/537.36"

    /** How long [loaded] waits below API 26 for the main thread to settle the probe (a slow cold start takes seconds). */
    private const val LEGACY_WAIT_MS = 30_000L

    private const val CHROME = "com.android.chrome"
    private const val WEBVIEW = "com.google.android.webview"
    private const val AOSP_WEBVIEW = "com.android.webview"

    /** null until known; true once the WebView loaded; false once it failed to load in this process. */
    @Volatile private var known: Boolean? = null

    /** True once a WebView class was seen broken for the life of this process (see the class comment). Never cleared. */
    @Volatile private var broken = false

    /** True when the WebView already loaded in this process. Asks nothing. */
    fun loadedNow(): Boolean = known == true && !broken

    /** True when only a new process can bring the browser back: [recheck] can't, whatever the person turns on. */
    fun needsRestart(): Boolean = broken

    /**
     * Notes [t] if it shows a WebView class broken for this process: an `ExceptionInInitializerError` or
     * `NoClassDefFoundError` from android.webkit or androidx.webkit code. Then the answer is false for good.
     * Returns whether it did.
     */
    fun noteBroken(t: Throwable): Boolean {
        if (!isBrokenClass(t)) return false
        if (!broken) Log.w(TAG, "a WebView class is broken until Maglev restarts: ${t.javaClass.simpleName}")
        broken = true
        known = false
        return true
    }

    internal fun isBrokenClass(t: Throwable): Boolean {
        var e: Throwable? = t
        var depth = 0
        var classError = false
        var webkit = false
        while (e != null && depth < 8) {
            if (e is ExceptionInInitializerError || e is NoClassDefFoundError) classError = true
            // A class whose static setup failed, as a runtime words it when the error type was lost on the way.
            val m = e.message
            if (m != null && (m.contains("<clinit> failed") || m.contains("Could not initialize class"))) classError = true
            if (e.message?.contains("webkit", ignoreCase = true) == true) webkit = true
            if (e.stackTrace.any { it.className.startsWith("androidx.webkit.") || it.className.startsWith("android.webkit.") }) webkit = true
            e = e.cause
            depth++
        }
        return classError && webkit
    }

    /**
     * True only once the WebView itself loaded in this process (a `CookieManager` was made). The guard for every
     * androidx.webkit call outside a browser view that already has its WebView: those calls load the WebView inside a
     * class's static setup, where a failure is permanent. Unknown on the main thread is settled with [probe]. Off it,
     * on API 26+ (where Android names the provider, so the WebView is only touched once one is named) [probe] runs on
     * the calling thread. Below API 26 nothing says whether a provider exists, so the probe is posted to the main thread
     * and waited for up to [LEGACY_WAIT_MS]; only a main thread that stays stuck that long answers false, and that
     * answer is never remembered. Never touches the WebView while Android names no provider.
     */
    fun loaded(): Boolean {
        known?.let { return it && !broken }
        if (!hasProvider()) return false
        if (Looper.myLooper() == Looper.getMainLooper() || Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) return probe() && !broken
        val done = CountDownLatch(1)
        Handler(Looper.getMainLooper()).post {
            try {
                probe()
            } catch (_: Throwable) {
            }
            done.countDown()
        }
        try {
            done.await(LEGACY_WAIT_MS, TimeUnit.MILLISECONDS)
        } catch (_: InterruptedException) {
            Thread.currentThread().interrupt()
        }
        return known == true && !broken
    }

    /**
     * True when the WebView can be used. On the main thread, an unknown answer is settled at once with [probe]. Off it,
     * only Android's provider name is checked (a first `CookieManager` call off the main thread can wait on it), and
     * the answer stays open until [probe] runs (posted to the main thread when the module starts, and again at the
     * engine's start). Below API 26 that open answer is true, so the browser view guards its own WebView too.
     */
    fun available(c: Context?): Boolean {
        if (broken) return false
        known?.let { return it }
        // Not kept: the person may turn the WebView's app on and come back.
        if (!hasProvider()) return false
        return if (Looper.myLooper() == Looper.getMainLooper()) probe() else true
    }

    /**
     * Below API 26 with no answer yet: Android can't be asked without loading the WebView, so a background run that
     * would load the filter engine waits until the browser (or the start probe) settles it.
     */
    fun unprobedLegacy(): Boolean = known == null && Build.VERSION.SDK_INT < Build.VERSION_CODES.O

    /**
     * What restarting Maglev would do for the browser: `none` (no restart needed), `ready` (a WebView class is broken for
     * this process and no transfer runs, wait for a rule, or video job runs, so the process can go now) or `busy`
     * (broken, but real work runs; the screens ask the person to pause it first). The service staying up for a paused
     * download's notification is not work: that hold alone never blocks a restart.
     */
    fun restartState(c: Context): String = when {
        !broken -> "none"
        com.maglev.engine.EngineHost.hasRealWork(c) -> "busy"
        else -> "ready"
    }

    /**
     * Main thread. Starts Maglev's launcher screen in a fresh task and ends this process, so the next one loads the
     * WebView from scratch. Refused (false) unless [restartState] is `ready`: with nothing running, ending the process
     * loses nothing that a normal process death wouldn't keep (see handbook/architecture.md). The foreground service
     * (up only to keep a paused download's notification) is stopped first, so its notification doesn't outlive the
     * process. Returns only on refusal.
     */
    fun restartApp(c: Context, activity: android.app.Activity?): Boolean {
        if (restartState(c) != "ready") return false
        val launch = c.packageManager.getLaunchIntentForPackage(c.packageName)?.component ?: return false
        com.maglev.engine.EngineHost.stopService()
        val intent = Intent.makeRestartActivityTask(launch)
        (activity ?: c).startActivity(intent)
        activity?.finishAffinity()
        Runtime.getRuntime().exit(0)
        return true
    }

    /** False once Maglev knows there is no working WebView, or while Android names no provider. Never loads it. */
    fun usable(): Boolean = !broken && (known ?: hasProvider())

    /**
     * Main thread. Creates `CookieManager` once (so a later read on a worker thread never needs the main thread to start
     * the WebView) and records whether that worked. A missing provider is answered but not recorded. Any throw from
     * `CookieManager.getInstance()` is a load failure: a broken provider fails there with no `WebViewFactory` frame
     * on the stack, the same as it does when a WebView is made.
     */
    fun probe(): Boolean {
        known?.let { return it }
        if (!hasProvider()) return false
        return try {
            CookieManager.getInstance()
            known = true
            true
        } catch (t: Throwable) {
            Log.w(TAG, "WebView didn't load: ${t.javaClass.simpleName}")
            noteBroken(t)
            known = false
            false
        }
    }

    /**
     * Main thread, when the app comes back to the front. Asks again even after a remembered load failure: the person may
     * have turned the WebView's app back on without closing Maglev, and a fresh `CookieManager.getInstance()` then
     * works. The answer changes once, at the end, so a thread that reads it meanwhile never sees "unknown". A try that
     * still fails leaves the failure in place. A WebView class broken for this process ([needsRestart]) keeps the answer
     * false: the cookie jar may load again, but a browser view still couldn't be set up. Never throws.
     */
    fun recheck(): Boolean {
        if (broken) return false
        if (known == true) return true
        if (!hasProvider()) return false
        return try {
            CookieManager.getInstance()
            known = true
            true
        } catch (t: Throwable) {
            Log.w(TAG, "WebView still doesn't load: ${t.javaClass.simpleName}")
            noteBroken(t)
            known = false
            false
        }
    }

    /**
     * The browser view couldn't make its WebView. The screens show "The browser can't open" until [recheck] (when Maglev
     * comes back to the front) finds the WebView working again.
     */
    fun markFailed(t: Throwable) {
        Log.w(TAG, "the browser couldn't make a WebView: ${t.javaClass.simpleName}")
        noteBroken(t)
        known = false
    }

    /**
     * True when [t], thrown while a WebView is being made, says the WebView can't load at all: a native library that
     * wouldn't link (`UnsatisfiedLinkError`), a missing resource (`Resources.NotFoundException`), Android's own loader
     * (`AndroidRuntimeException`, [isLoadFailure]). Anything else (an `OutOfMemoryError`, say) fails only that one view
     * and is not kept for the phone.
     */
    fun isConstructorLoadFailure(t: Throwable): Boolean {
        var e: Throwable? = t
        var depth = 0
        while (e != null && depth < 8) {
            if (e is UnsatisfiedLinkError || e is android.content.res.Resources.NotFoundException || e is android.util.AndroidRuntimeException) return true
            e = e.cause
            depth++
        }
        return isLoadFailure(t)
    }

    /**
     * True when [t] is Android failing to load the WebView itself: `WebViewFactory` throws
     * `MissingWebViewPackageException` (no provider) or wraps what went wrong in an `AndroidRuntimeException` while it
     * loads the provider, so its frames are on the stack. Any other throw (a cookie call that failed once, say) says
     * nothing about the WebView as a whole and is not kept. Making the WebView or its cookie jar does not use this: any
     * throw there is a failure.
     */
    fun isLoadFailure(t: Throwable): Boolean {
        var e: Throwable? = t
        var depth = 0
        while (e != null && depth < 8) {
            if (e.javaClass.name.endsWith("MissingWebViewPackageException")) return true
            if (e.stackTrace.any { it.className == "android.webkit.WebViewFactory" }) return true
            e = e.cause
            depth++
        }
        return false
    }

    /**
     * Android's chosen WebView provider is named (API 26+, `WebView.getCurrentWebViewPackage`, which loads nothing).
     * Below API 26 there is no public way to ask without loading it, so only [probe] decides there.
     */
    private fun hasProvider(): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return true
        return try {
            val pkg = WebView.getCurrentWebViewPackage() ?: return false
            pkg.applicationInfo?.enabled != false
        } catch (_: Throwable) {
            false
        }
    }

    /** The WebView's cookie jar, or null without a working WebView. */
    fun cookieManager(): CookieManager? {
        if (known == false || (known == null && !hasProvider())) return null
        return try {
            CookieManager.getInstance().also { known = true }
        } catch (t: Throwable) {
            // Like [probe]: any throw here is the provider failing to load.
            noteBroken(t)
            known = false
            null
        }
    }

    /** The jar's cookies for [url] ("a=1; b=2"), or "" when there are none or no WebView. */
    fun cookies(url: String): String = try {
        cookieManager()?.getCookie(url) ?: ""
    } catch (_: Throwable) {
        ""
    }

    /** The WebView's own user agent, or [FALLBACK_USER_AGENT] when it can't be read. */
    fun userAgent(c: Context): String {
        if (known == false || (known == null && !hasProvider())) return FALLBACK_USER_AGENT
        return try {
            WebSettings.getDefaultUserAgent(c).ifEmpty { FALLBACK_USER_AGENT }
        } catch (t: Throwable) {
            if (!noteBroken(t) && isLoadFailure(t)) known = false
            FALLBACK_USER_AGENT
        }
    }

    /**
     * True on a phone where loading the browser's filter engine at every start costs too much memory: Android calls it
     * a low-RAM device, or it has under 2.25 GB: a 2 GB phone. Phones sold as 3 GB report about 2.7 to 2.9 GB and load
     * it at start. There the engine loads when the browser first opens.
     */
    fun lowMemory(c: Context): Boolean = try {
        val am = c.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
        val info = ActivityManager.MemoryInfo()
        am.getMemoryInfo(info)
        am.isLowRamDevice || info.totalMem < 9L * 256 * 1024 * 1024
    } catch (_: Throwable) {
        false
    }

    /**
     * Opens the system page of the app that provides the WebView, so the person can turn it on: Chrome first on Android 7
     * to 9 (it is the provider there), Android System WebView first from Android 10. A phone with neither installed gets
     * the list of apps. Returns false only when no settings page opened.
     */
    fun openSettings(c: Context): Boolean {
        val order = if (Build.VERSION.SDK_INT <= Build.VERSION_CODES.P) listOf(CHROME, WEBVIEW, AOSP_WEBVIEW) else listOf(WEBVIEW, CHROME, AOSP_WEBVIEW)
        val pkg = order.firstOrNull { installed(c, it) }
        val intents = listOfNotNull(
            pkg?.let { Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", it, null)) },
            Intent(Settings.ACTION_MANAGE_APPLICATIONS_SETTINGS),
            Intent(Settings.ACTION_SETTINGS),
        )
        for (intent in intents) {
            try {
                c.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                return true
            } catch (_: Throwable) {
            }
        }
        return false
    }

    /** Installed, turned off or not: a disabled app is still listed with these flags. */
    private fun installed(c: Context, pkg: String): Boolean = try {
        @Suppress("DEPRECATION")
        c.packageManager.getPackageInfo(pkg, PackageManager.MATCH_DISABLED_COMPONENTS or PackageManager.MATCH_DISABLED_UNTIL_USED_COMPONENTS)
        true
    } catch (_: Throwable) {
        false
    }
}
