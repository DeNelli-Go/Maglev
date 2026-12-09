package com.maglev.engine.update

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build

/**
 * MY_PACKAGE_REPLACED after a self-update: posts "Maglev was updated to {version}"
 * only when Maglev itself started the install, and clears the downloaded file. BootReceiver handles the transfer restart.
 *
 * Android ends the app to replace it and never starts it again. When the user tapped Update in the open app, Maglev
 * comes back: below Android 10 it opens itself; from Android 10 on an app with no visible window may not start an
 * activity (https://developer.android.com/guide/components/activities/background-starts), so the notice says "Tap to
 * open Maglev" and opens it.
 */
class UpdateReplacedReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent?) {
        if (intent?.action != Intent.ACTION_MY_PACKAGE_REPLACED) return
        val app = context.applicationContext
        // What the background check found was for the version before this one.
        UpdateSchedule.clearFound(app)
        // Read (and cleared) first: an update Maglev didn't start must never open the app.
        val relaunch = AppUpdater.takeRelaunch(app)
        val version = AppUpdater.installingVersion(app) ?: return
        // Always cleared. When a different version got installed (by hand, say), no "updated to" notice.
        AppUpdater.clearInstalling(app)
        AppUpdater.cleanup(app, null)
        UpdateNotices.clear(app, "available")
        UpdateNotices.clear(app, "ready")
        val installed = try { app.packageManager.getPackageInfo(app.packageName, 0).versionName } catch (e: Exception) { null }
        if (installed == null || installed == version) {
            if (relaunch && Build.VERSION.SDK_INT < Build.VERSION_CODES.Q && openApp(app)) return
            if (relaunch) UpdateNotices.showUpdatedOpen(app, version) else UpdateNotices.show(app, "updated", version)
        }
    }

    /** Starts the launcher screen. False when there is none or Android refused. */
    private fun openApp(app: Context): Boolean {
        val launch = app.packageManager.getLaunchIntentForPackage(app.packageName) ?: return false
        return try {
            app.startActivity(launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            true
        } catch (e: Exception) {
            false
        }
    }
}
