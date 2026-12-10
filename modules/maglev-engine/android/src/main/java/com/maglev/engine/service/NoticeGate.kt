package com.maglev.engine.service

import android.app.ActivityManager
import android.app.NotificationManager
import android.content.Context
import android.os.Build

/**
 * When a notification would only repeat what the screen already shows, and the one-time move to the new channels and
 * id bands. Rules: handbook/designs/message-bar.md.
 */
object NoticeGate {
    /**
     * The app says Transfers is what the person sees: Maglev in front, Transfers focused, the All filter, no name
     * filter and the list at its top. Only then do the adding progress, "Added …" and "N saved" add nothing.
     */
    @Volatile private var transfersOnScreen = false

    /**
     * From the Transfers screen. Opening it is the fix for "Paused after 6 hours" and "Open Maglev to continue", so
     * those go as soon as it shows.
     */
    fun setTransfersOnScreen(c: Context, onScreen: Boolean) {
        transfersOnScreen = onScreen
        if (onScreen) {
            Notifications.cancel(c, Notifications.ID_TIMEOUT)
            Notifications.cancel(c, Notifications.ID_CONTINUE)
        }
    }

    /**
     * True when Transfers is on screen right now, so a confirmation it shows (adding progress, "Added …", "N saved")
     * needs no notification. Never asked for a notice on Needs you: those are always posted, because a row can be
     * filtered out or scrolled away. The process must also be in front: a "true" left behind by a crash or a missed
     * callback never hides a notification.
     */
    fun screenShows(c: Context): Boolean = transfersOnScreen && appInFront(c)

    /**
     * True only when this process has a visible activity. A foreground service alone ranks lower than
     * IMPORTANCE_FOREGROUND, so it counts as "not in front".
     * https://developer.android.com/reference/android/app/ActivityManager#getMyMemoryState(android.app.ActivityManager.RunningAppProcessInfo)
     */
    fun appInFront(@Suppress("UNUSED_PARAMETER") c: Context): Boolean = try {
        val info = ActivityManager.RunningAppProcessInfo()
        ActivityManager.getMyMemoryState(info)
        info.importance <= ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND
    } catch (_: Exception) {
        false
    }

    private const val PREFS = "maglev_notice_rules"
    private const val KEY_MIGRATED = "channels_v2"
    private const val KEY_MOVED_NOTE = "problems_moved_note"
    /** The old Problems channel, folded into Needs you. */
    private const val OLD_PROBLEMS = "maglev_problems"
    /**
     * Where the old hashed ids lived: notes from 5000, feeds from 6000, torrent errors and watches from 7000 (up to
     * 7000 + 0xFFFF), video from 8000 (up to 8000 + 0x3FFF, inside the same span).
     */
    private val OLD_HASHED = 5000..(7000 + 0xFFFF)

    /**
     * True once, for someone who had blocked the old Problems channel: its notices (a video that couldn't be added, a
     * list with problems) now go to Needs you, and Transfers tells them so one time. Reading it clears it.
     */
    fun takeMovedNote(c: Context): Boolean {
        val prefs = c.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        synchronized(this) {
            if (!prefs.getBoolean(KEY_MOVED_NOTE, false)) return false
            prefs.edit().putBoolean(KEY_MOVED_NOTE, false).apply()
            return true
        }
    }

    /**
     * Once per install, after the update: Android keeps a channel's settings per id and lets an app change only its
     * name, so the kept channels simply get new names. The Problems channel is read once and deleted; a block on it is
     * not carried over (it would have no switch left to undo it), it only queues the one-time note above. Notices
     * still showing under the old hashed ids are cancelled, because nothing would clear them now, except a stopped
     * torrent's: its row still shows the error and the notice still opens it.
     */
    fun migrateOnce(c: Context) {
        val prefs = c.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        if (prefs.getBoolean(KEY_MIGRATED, false)) return
        try {
            val nm = c.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                val old = nm.getNotificationChannel(OLD_PROBLEMS)
                if (old != null) {
                    if (old.importance == NotificationManager.IMPORTANCE_NONE) prefs.edit().putBoolean(KEY_MOVED_NOTE, true).apply()
                    nm.deleteNotificationChannel(OLD_PROBLEMS)
                }
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                for (n in nm.activeNotifications) {
                    if (n.id in OLD_HASHED && n.notification.group != Notifications.GROUP_ERRORS) nm.cancel(n.id)
                }
            }
        } catch (_: Exception) {
            // Cosmetic: a notice left in the shade or a channel left in the list is not worth a crash.
        }
        prefs.edit().putBoolean(KEY_MIGRATED, true).apply()
    }
}
