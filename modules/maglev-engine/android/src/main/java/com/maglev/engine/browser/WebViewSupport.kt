package com.maglev.engine.browser

import android.app.ActivityManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Looper
import android.provider.Settings
import android.util.Log
import android.webkit.CookieManager
import android.webkit.WebSettings
import android.webkit.WebView

/**
 * Whether this phone has a WebView Maglev can use, and safe ways to reach the WebView's cookie jar and user agent.
 *
 * A phone can have no working WebView at all: on Android 7 to 9, Chrome provides it, and with Chrome and Android System
 * WebView both turned off (or broken) there is no provider. Then `CookieManager.getInstance()`,
 * `WebSettings.getDefaultUserAgent`, `WebStorage` and `new WebView` throw (`MissingWebViewPackageException`,
 * an `AndroidRuntimeException`). Downloads, torrents and video links need none of them, so every WebView call outside
 * the browser view goes through here and gets "" or nothing instead of a throw, and the screens hide what needs one.
 *
 * The answer is kept for the whole process: Android keeps a failed WebView load for the process too, so turning Chrome
 * back on takes effect when Maglev opens again.
 */
object WebViewSupport {
    private const val TAG = "MaglevWebView"

    /**
     * A user agent for requests made without a WebView: Chrome on Android in its reduced form (the Android version and
     * model fixed, as Chrome itself sends them). Used only when the WebView can't tell its own.
     */
    const val FALLBACK_USER_AGENT =
        "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Mobile Safari/537.36"

    private const val CHROME = "com.android.chrome"
    private const val WEBVIEW = "com.google.android.webview"
    private const val AOSP_WEBVIEW = "com.android.webview"

    /** null until known; false once a WebView call failed or Android names no provider. */
    @Volatile private var known: Boolean? = null

    /**
     * True when the WebView can be used. On the main thread, an unknown answer is settled at once with [probe]. Off it,
     * only Android's provider name is checked (a first `CookieManager` call off the main thread can wait on it), and
     * the answer stays open until [probe] runs at the engine's start.
     */
    fun available(c: Context?): Boolean {
        known?.let { return it }
        if (!hasProvider()) {
            known = false
            Log.w(TAG, "no WebView provider: the browser is off for this run")
            return false
        }
        return if (Looper.myLooper() == Looper.getMainLooper()) probe() else true
    }

    /** False only once Maglev knows there is no working WebView. Never loads it. */
    fun usable(): Boolean = known != false

    /**
     * Main thread. Creates `CookieManager` once (so a later read on a worker thread never needs the main thread to start
     * the WebView) and records whether that worked.
     */
    fun probe(): Boolean {
        known?.let { return it }
        val ok = hasProvider() && try {
            CookieManager.getInstance()
            true
        } catch (t: Throwable) {
            Log.w(TAG, "WebView didn't load: ${t.javaClass.simpleName}")
            false
        }
        known = ok
        return ok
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
        if (known == false) return null
        return try {
            CookieManager.getInstance()
        } catch (t: Throwable) {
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
        if (known == false) return FALLBACK_USER_AGENT
        return try {
            WebSettings.getDefaultUserAgent(c).ifEmpty { FALLBACK_USER_AGENT }
        } catch (_: Throwable) {
            known = false
            FALLBACK_USER_AGENT
        }
    }

    /**
     * True on a phone where loading the browser's filter engine at every start costs too much memory: Android calls it
     * a low-RAM device, or it has under 3 GB. There the engine loads when the browser first opens.
     */
    fun lowMemory(c: Context): Boolean = try {
        val am = c.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
        val info = ActivityManager.MemoryInfo()
        am.getMemoryInfo(info)
        am.isLowRamDevice || info.totalMem < 3L * 1024 * 1024 * 1024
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
