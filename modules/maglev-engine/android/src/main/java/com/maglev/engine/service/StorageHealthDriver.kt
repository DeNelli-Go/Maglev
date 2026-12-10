package com.maglev.engine.service

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.Environment
import android.os.StatFs
import android.util.Log
import androidx.core.content.ContextCompat
import com.maglev.engine.EngineHost
import kotlinx.coroutines.launch
import java.io.File

/**
 * Android side of the storage health decisions and the background error notice.
 * [onTelemetry] runs on every poll. The media receiver is registered only while the service runs.
 * Decisions live in [StorageHealth] and [ErrorNotice].
 */
object StorageHealthDriver {
    private const val TAG = "MaglevStorageHealth"

    @Volatile private var latest: List<HealthTorrent> = emptyList()
    @Volatile private var receiver: BroadcastReceiver? = null
    private val lock = Any()
    private var lastFreePollAt = 0L
    private var lastMountCheckAt = 0L
    private const val MOUNT_CHECK_MS = 10_000L
    private var shownFull = -1
    private var shownGone = -1
    private val seenState = HashMap<String, String?>()

    /** Registers the volume receiver. ACTION_MEDIA_* are broadcast with a `file:` data URI, so the filter needs scheme "file". */
    fun start(context: Context) {
        // A card that came back while no receiver was registered is caught by the next poll's mount check.
        synchronized(lock) { lastMountCheckAt = 0L }
        if (receiver != null) return
        val c = context.applicationContext
        val rcv = object : BroadcastReceiver() {
            override fun onReceive(ctx: Context, intent: Intent) {
                onMedia(ctx, intent.action, intent.data?.path)
            }
        }
        val filter = IntentFilter().apply {
            addAction(Intent.ACTION_MEDIA_UNMOUNTED)
            addAction(Intent.ACTION_MEDIA_EJECT)
            addAction(Intent.ACTION_MEDIA_MOUNTED)
            addDataScheme("file")
        }
        try {
            ContextCompat.registerReceiver(c, rcv, filter, ContextCompat.RECEIVER_NOT_EXPORTED)
            receiver = rcv
        } catch (e: Exception) {
            Log.w(TAG, "media receiver not registered: ${e.message}")
        }
    }

    fun stop(context: Context) {
        val rcv = receiver ?: return
        receiver = null
        try {
            context.applicationContext.unregisterReceiver(rcv)
        } catch (_: Exception) {
        }
    }

    private fun onMedia(c: Context, action: String?, volumeRoot: String?) {
        val torrents = latest
        val ids = when (action) {
            Intent.ACTION_MEDIA_UNMOUNTED, Intent.ACTION_MEDIA_EJECT -> StorageHealth.unmountTargets(torrents, volumeRoot)
            Intent.ACTION_MEDIA_MOUNTED -> StorageHealth.mountTargets(torrents, volumeRoot)
            else -> emptyList()
        }
        if (ids.isEmpty()) return
        val tag = if (action == Intent.ACTION_MEDIA_MOUNTED) "" else StorageHealth.UNAVAILABLE
        EngineHost.scope.launch { ids.forEach { EngineHost.setHealth(it, tag) } }
    }

    /** Called from the poll thread with the raw snapshot maps (snake_case). */
    fun onTelemetry(c: Context, raw: List<Map<String, Any?>>) {
        val torrents = raw.mapNotNull { HealthTorrent.from(it) }
        latest = torrents
        notifyErrors(c, torrents)
        syncNotifications(c, torrents)
        pollFreeSpace(torrents)
        recheckMounts(torrents)
        guardReserve()
    }

    @Volatile private var reserveBlocked = false
    private var lastGuardAt = 0L

    /**
     * Proactive low-storage protection. Every 15 s reads free and
     * total bytes of the download target and applies [StorageGuard.next]. A change is sent as the governance tag
     * `storage_full`, which pauses unfinished transfers with that reason and resumes only those carrying it.
     * Unknown free space changes nothing.
     */
    private fun guardReserve() {
        val now = android.os.SystemClock.elapsedRealtime()
        synchronized(lock) {
            if (lastGuardAt != 0L && now - lastGuardAt < StorageGuard.POLL_MS) return
            lastGuardAt = now
        }
        EngineHost.ioScope.launch {
            val fs = EngineHost.freeSpace()
            // Rust admits a resume against the same smaller figure, so it needs the target's free bytes too. A failed
            // read sends nothing: the engine keeps the last figure, since -1 makes it count the staging folder's own
            // free space alone.
            targetFreeUpdate(fs)?.let { EngineHost.setTargetFree(it) }
            val own = (fs["freeBytes"] as? Number)?.toLong()
            if (fs["ok"] != true || own == null) return@launch
            val total = (fs["totalBytes"] as? Number)?.toLong() ?: 0L
            // Staged copies need room on both volumes: the smaller free space is what writes can use.
            val target = stagingTargetFree(fs)
            val free = if (target != null) minOf(own, target) else own
            val next = StorageGuard.next(reserveBlocked, free, total)
            if (next != reserveBlocked) {
                reserveBlocked = next
                EngineHost.setStorageReserveBlocked(next)
            }
        }
    }

    /**
     * Sends the SAF target's free bytes to the engine right after it starts, before the first governance pass and
     * before anything resumes or retries: the resume admission reads them, and until they come it holds resumes in the
     * download folder as Storage full. Runs on the caller's thread (a statvfs). -1 when not staging, or when staging
     * with no readable target; nothing when the read failed.
     */
    fun pushTargetFree() {
        // A new engine knows no figure: whatever was sent to the last one says nothing to it.
        synchronized(lock) { figureFor = null }
        targetFreeUpdate(EngineHost.freeSpace())?.let { EngineHost.setTargetFree(it) }
    }

    /** The mode, folder and SAF tree the engine's last figure was read for, or null when it has none. */
    private var figureFor: String? = null

    /**
     * What the engine reads as "count the folder's own free space": not staging, or staging with no target figure,
     * where the guard also counts the folder's own free space ([stagingTargetFree] null). The engine's own -2 ("no
     * figure yet") is never sent: it holds every resume in the download folder until a figure comes.
     */
    private const val TARGET_OWN = -1L

    /**
     * What to tell the engine about the SAF target after a read of [fs]: its free bytes in staging mode, -1 when the
     * read worked and Maglev isn't staging, and null (send nothing) when the read failed. A staging read with no
     * target figure keeps the last figure while it was read for the same mode, folder and tree (one failed stat), and
     * otherwise sends -1, the folder's own free space, which is what the guard counts then too (a tree that never
     * resolves to a path, from an app that offers its own storage to the folder picker, has no figure at all).
     */
    private fun targetFreeUpdate(fs: Map<String, Any?>): Long? {
        if (fs["ok"] != true) return null
        // The tree too: in staging mode the path is the fixed staging folder whichever tree the files go to.
        val key = "${fs["mode"]}|${fs["path"]}|${fs["treeUri"]}"
        val next = when {
            fs["mode"] != "staging" -> TARGET_OWN
            else -> stagingTargetFree(fs)
        }
        synchronized(lock) {
            if (next != null) {
                figureFor = key
                return next
            }
            if (figureFor == key) return null
            figureFor = key
            return TARGET_OWN
        }
    }

    /** One notification on the edge into ERROR while the app is not in front. */
    private fun notifyErrors(c: Context, torrents: List<HealthTorrent>) {
        val inFront = NoticeGate.appInFront(c)
        val fire = ArrayList<HealthTorrent>()
        synchronized(seenState) {
            for (t in torrents) {
                if (ErrorNotice.shouldNotify(seenState[t.id], t.state, seenState.containsKey(t.id), inFront)) fire.add(t)
                seenState[t.id] = t.state
            }
            seenState.keys.retainAll(torrents.map { it.id }.toSet())
        }
        fire.forEach { Notifications.notifyTorrentError(c, it.id, ErrorNotice.title(it.name, it.errorCode)) }
    }

    /**
     * Needs you notices, posted when the count changes and cancelled at 0. Posted even while Transfers is on screen:
     * storage full and a removed SD card stop every download, so they must reach the person even when the held rows
     * are filtered out or scrolled away.
     */
    private fun syncNotifications(c: Context, torrents: List<HealthTorrent>) {
        val full = StorageHealth.countPaused(torrents, StorageHealth.FULL)
        val gone = StorageHealth.countPaused(torrents, StorageHealth.UNAVAILABLE)
        if (full != shownFull) {
            shownFull = full
            if (full > 0) Notifications.notifyStorage(c, Notifications.ID_STORAGE_FULL, StorageHealth.fullTitle(full))
            else Notifications.cancel(c, Notifications.ID_STORAGE_FULL)
        }
        if (gone != shownGone) {
            shownGone = gone
            if (gone > 0) Notifications.notifyStorage(c, Notifications.ID_SD_REMOVED, StorageHealth.removedTitle(gone))
            else Notifications.cancel(c, Notifications.ID_SD_REMOVED)
        }
    }

    /**
     * Every 60 s while any torrent is storage_full: clear the tag where the folder has room again, by the engine's
     * resume rule (the reserve left over after the torrent, [StorageHealth.hasRoom]), so a torrent let go here is
     * not paused again by the guard, and one whose Resume was refused for room goes on once that room is back.
     */
    private fun pollFreeSpace(torrents: List<HealthTorrent>) {
        if (torrents.none { it.health == StorageHealth.FULL }) return
        val now = android.os.SystemClock.elapsedRealtime()
        synchronized(lock) {
            if (lastFreePollAt != 0L && now - lastFreePollAt < StorageHealth.POLL_MS) return
            lastFreePollAt = now
        }
        EngineHost.ioScope.launch {
            val fs = EngineHost.freeSpace()
            val ids = StorageHealth.recoveryTargets(torrents, reserveBlocked) { spaceOf(it, fs) }
            if (ids.isNotEmpty()) EngineHost.scope.launch { ids.forEach { EngineHost.setHealth(it, "") } }
        }
    }

    /** At most every 10 s while any torrent is storage_unavailable: clear the tag where the card is back. */
    private fun recheckMounts(torrents: List<HealthTorrent>) {
        if (torrents.none { it.health == StorageHealth.UNAVAILABLE }) return
        val now = android.os.SystemClock.elapsedRealtime()
        synchronized(lock) {
            if (lastMountCheckAt != 0L && now - lastMountCheckAt < MOUNT_CHECK_MS) return
            lastMountCheckAt = now
        }
        EngineHost.ioScope.launch {
            val ids = StorageHealth.remountTargets(torrents, ::folderMounted)
            if (ids.isNotEmpty()) EngineHost.scope.launch { ids.forEach { EngineHost.setHealth(it, "") } }
        }
    }

    /**
     * True when the volume that holds [folder] is mounted and the folder is there. A removed card's path belongs
     * to no volume, so Android reports it as unknown; an unknown volume counts only when the folder exists.
     */
    fun folderMounted(folder: String): Boolean = try {
        val f = File(folder)
        when (Environment.getExternalStorageState(f)) {
            Environment.MEDIA_MOUNTED, Environment.MEDIA_MOUNTED_READ_ONLY -> f.isDirectory
            Environment.MEDIA_UNKNOWN -> f.isDirectory
            else -> false
        }
    } catch (_: Exception) {
        false
    }

    /**
     * True when what is left of the torrent leaves the storage guard's reserve free on [folder]'s volume
     * ([StorageHealth.hasRoom], the engine's resume rule). False when unknown.
     */
    fun hasRoomFor(folder: String?, includedBytes: Long, progressBytes: Long): Boolean {
        val fs = EngineHost.freeSpace()
        val (free, total) = folder?.let { spaceOf(it, fs) } ?: return false
        return StorageHealth.hasRoom(free, total, includedBytes, progressBytes, reserveBlocked)
    }

    /** The SAF target's free bytes when [fs] (from [EngineHost.freeSpace]) is in staging mode and could read it, else null. */
    private fun stagingTargetFree(fs: Map<String, Any?>): Long? =
        if (fs["ok"] == true && fs["mode"] == "staging") (fs["targetFreeBytes"] as? Number)?.toLong() else null

    /**
     * Like [spaceOf], but a folder that is, or lives under, the staging folder gets the smaller of its own free space
     * and the SAF target's: staged copies need room on both volumes. The total stays the folder's own.
     */
    private fun spaceOf(folder: String, fs: Map<String, Any?>): Pair<Long, Long>? {
        val (free, total) = spaceOf(folder) ?: return null
        val target = stagingTargetFree(fs) ?: return free to total
        val staging = fs["path"] as? String ?: return free to total
        val root = staging.trimEnd('/')
        val under = folder == root || folder.startsWith("$root/")
        return (if (under) minOf(free, target) else free) to total
    }

    /** Free and total bytes of the nearest existing parent of [folder], or null when they cannot be read. */
    private fun spaceOf(folder: String): Pair<Long, Long>? = try {
        var f: File? = File(folder)
        while (f != null && !f.exists()) f = f.parentFile
        f?.let { StatFs(it.path).let { st -> st.availableBytes to st.totalBytes } }
    } catch (_: Exception) {
        null
    }
}
