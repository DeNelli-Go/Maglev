package com.maglev.engine.service

/** One torrent as the health logic sees it. Built from a native snapshot map. */
data class HealthTorrent(
    val id: String,
    val name: String,
    val state: String?,
    val health: String?,
    val pausedBy: String?,
    val folder: String?,
    val includedBytes: Long,
    val progressBytes: Long,
    val errorCode: String? = null,
) {
    companion object {
        /** Reads the snake_case snapshot map. Returns null when there is no id. */
        fun from(t: Map<String, Any?>): HealthTorrent? {
            val id = t["id"] as? String ?: return null
            val err = t["error"] as? Map<*, *>
            return HealthTorrent(
                id = id,
                name = (t["name"] as? String)?.takeIf { it.isNotBlank() } ?: "Torrent",
                state = t["state"] as? String,
                health = t["health"] as? String,
                pausedBy = t["paused_by"] as? String,
                folder = t["output_folder"] as? String,
                includedBytes = (t["included_bytes"] as? Number)?.toLong() ?: 0L,
                progressBytes = (t["progress_bytes"] as? Number)?.toLong() ?: 0L,
                errorCode = err?.get("code") as? String,
            )
        }
    }
}

/**
 * Pure decisions about storage-related pauses and recovery. No android.* imports.
 * A user pause wins: a torrent with pausedBy "user" is never counted as paused by this machine.
 */
object StorageHealth {
    const val FULL = "storage_full"
    const val UNAVAILABLE = "storage_unavailable"
    const val POLL_MS = 60_000L
    const val MOVING = "MOVING"

    fun remainingNeed(includedBytes: Long, progressBytes: Long): Long = maxOf(0L, includedBytes - progressBytes)

    /**
     * Full to Recovering: what is left to write leaves the storage guard's reserve free on [totalBytes]'s volume, with
     * the guard's release level while the guard holds ([guardBlocked]). The same rule as the engine's resume
     * (storage_guard.rs `resume_fits`), so a torrent this lets go is not paused again by the guard within 15 s, and a
     * resume the engine refused is let go here only once that resume would pass. See handbook/engine-boundary.md,
     * "Free space and admission".
     */
    fun hasRoom(freeBytes: Long, totalBytes: Long, includedBytes: Long, progressBytes: Long, guardBlocked: Boolean = false): Boolean {
        val need = remainingNeed(includedBytes, progressBytes)
        return need <= freeBytes && !StorageGuard.next(guardBlocked, freeBytes - need, totalBytes)
    }

    /** True when [folder] is the volume root or lives under it. Compares whole path segments. */
    fun onVolume(folder: String?, volumeRoot: String?): Boolean {
        if (folder.isNullOrEmpty() || volumeRoot.isNullOrEmpty()) return false
        val root = volumeRoot.trimEnd('/')
        if (root.isEmpty()) return false
        return folder == root || folder.startsWith("$root/")
    }

    /** MediaUnmounted/MediaEject: torrents on that volume that carry no health tag yet. */
    fun unmountTargets(torrents: List<HealthTorrent>, volumeRoot: String?): List<String> =
        torrents.filter { it.health == null && onVolume(it.folder, volumeRoot) }.map { it.id }

    /** MediaMounted: torrents tagged unavailable on that same volume. */
    fun mountTargets(torrents: List<HealthTorrent>, volumeRoot: String?): List<String> =
        torrents.filter { it.health == UNAVAILABLE && onVolume(it.folder, volumeRoot) }.map { it.id }

    /**
     * MountRecheck: torrents tagged unavailable whose folder is readable again. MEDIA_MOUNTED reaches only a live
     * receiver, and the receiver lives only while the service runs, so a card that came back while the service was
     * down (after Pause all, Shut down or a process kill) is found here on the next poll instead.
     */
    fun remountTargets(torrents: List<HealthTorrent>, mounted: (String) -> Boolean): List<String> =
        torrents.filter { it.health == UNAVAILABLE && it.state != MOVING && it.folder?.let(mounted) == true }.map { it.id }

    /**
     * FreeSpacePoll: storage_full torrents whose folder now has room ([hasRoom]). [space] returns the folder's free and
     * total bytes, or null when unknown. A torrent being moved is skipped: the copy frees space on the old folder, and
     * the move starts the torrent again itself when it ends. The engine refuses the call anyway; skipping it saves a
     * round trip. The torrents let go in one pass must fit together: each later torrent sees the free space less what
     * the earlier ones still need. The engine re-checks every clear under its own lock; this stops one poll from asking
     * to clear several that cannot all fit.
     */
    fun recoveryTargets(
        torrents: List<HealthTorrent>,
        guardBlocked: Boolean = false,
        space: (String) -> Pair<Long, Long>?,
    ): List<String> {
        val taken = ArrayList<String>()
        var reserved = 0L
        for (t in torrents) {
            if (t.health != FULL || t.state == MOVING) continue
            val (free, total) = t.folder?.let(space) ?: continue
            // Each torrent that fits alone must also fit after the ones already let go in this pass, or one poll would
            // release several that cannot all be written. Subtracting from every volume is conservative on purpose.
            if (hasRoom(maxOf(0L, free - reserved), total, t.includedBytes, t.progressBytes, guardBlocked)) {
                taken.add(t.id)
                reserved += remainingNeed(t.includedBytes, t.progressBytes)
            }
        }
        return taken
    }

    fun countPaused(torrents: List<HealthTorrent>, tag: String): Int =
        torrents.count { it.health == tag && it.pausedBy != "user" }

    private fun plural(n: Int) = if (n == 1) "1 download paused" else "$n downloads paused"

    fun fullTitle(n: Int) = "Storage full · ${plural(n)}"
    fun removedTitle(n: Int) = "SD card removed · ${plural(n)}"
}

/** Background notice for a torrent that fails while the app is closed. */
object ErrorNotice {
    /** Fires once on the edge into ERROR, never for a torrent first seen already in ERROR, and only while the app is not in front. */
    fun shouldNotify(prevState: String?, state: String?, seenBefore: Boolean, appInFront: Boolean): Boolean =
        !appInFront && seenBefore && state == "ERROR" && prevState != "ERROR"

    /** Plain-English message for an error code. */
    fun message(code: String?): String = when (code) {
        "DISK_FULL" -> "Storage full."
        "PERMISSION" -> "Maglev can't write to this folder."
        "FILES_MISSING" -> "Some files are missing."
        "NETWORK" -> "Can't reach anyone right now."
        else -> "Something went wrong."
    }

    fun title(name: String, code: String?): String = "$name stopped: ${message(code)}"
}
