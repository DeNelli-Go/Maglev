package com.maglev.engine.service

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class StorageHealthTest {
    private val mb = 1024L * 1024
    private fun t(
        id: String,
        folder: String? = "/storage/ABCD-1234/Maglev",
        health: String? = null,
        pausedBy: String? = null,
        included: Long = 1000 * mb,
        progress: Long = 400 * mb,
        state: String? = "DOWNLOADING",
    ) = HealthTorrent(id, "n$id", state, health, pausedBy, folder, included, progress)

    private val gb = 1024 * mb
    // A 16 GiB volume: reserve 500 MiB, released by the guard at 700 MiB.
    private val small = 16 * gb

    @Test fun roomNeedsRemainingPlusTheReserve() {
        // remaining 600 MB + 500 MiB reserve
        assertTrue(StorageHealth.hasRoom(1100 * mb, small, 1000 * mb, 400 * mb))
        assertFalse(StorageHealth.hasRoom(1100 * mb - 1, small, 1000 * mb, 400 * mb))
    }

    @Test fun theBandBetweenTheEngineFloorAndTheReserveIsNotRoom() {
        // 1.5 GiB free on a 64 GiB volume (reserve 1 GiB), 924 MiB left: 612 MiB would stay free, over the engine's
        // 200 MB floor but under the reserve, where the guard would pause the torrent again.
        assertFalse(StorageHealth.hasRoom(1536 * mb, 64 * gb, 1024 * mb, 100 * mb))
        assertTrue(StorageHealth.hasRoom(2048 * mb, 64 * gb, 1024 * mb, 100 * mb))
    }

    @Test fun whileTheGuardHoldsRoomIsItsReleaseLevel() {
        // remaining 300 MB leaves 600 MiB: enough over the reserve, short of the guard's 700 MiB release level.
        assertTrue(StorageHealth.hasRoom(900 * mb, small, 1000 * mb, 700 * mb, guardBlocked = false))
        assertFalse(StorageHealth.hasRoom(900 * mb, small, 1000 * mb, 700 * mb, guardBlocked = true))
    }

    @Test fun finishedTorrentNeedsOnlyTheReserve() {
        assertEquals(0L, StorageHealth.remainingNeed(1000 * mb, 1200 * mb))
        assertTrue(StorageHealth.hasRoom(500 * mb, small, 1000 * mb, 1000 * mb))
        assertFalse(StorageHealth.hasRoom(500 * mb - 1, small, 1000 * mb, 1000 * mb))
    }

    @Test fun volumeMatchComparesWholeSegments() {
        assertTrue(StorageHealth.onVolume("/storage/ABCD-1234/Maglev", "/storage/ABCD-1234"))
        assertTrue(StorageHealth.onVolume("/storage/ABCD-1234", "/storage/ABCD-1234/"))
        assertFalse(StorageHealth.onVolume("/storage/ABCD-12345/Maglev", "/storage/ABCD-1234"))
        assertFalse(StorageHealth.onVolume("/storage/emulated/0/Download", "/storage/ABCD-1234"))
        assertFalse(StorageHealth.onVolume(null, "/storage/ABCD-1234"))
        assertFalse(StorageHealth.onVolume("/storage/ABCD-1234/x", null))
        assertFalse(StorageHealth.onVolume("/anything", "/"))
    }

    @Test fun unmountTagsOnlyUntaggedTorrentsOnThatVolume() {
        val list = listOf(
            t("a"),
            t("b", folder = "/storage/emulated/0/Download/Maglev"),
            t("c", health = "files_missing"),
            t("d", health = StorageHealth.UNAVAILABLE),
        )
        assertEquals(listOf("a"), StorageHealth.unmountTargets(list, "/storage/ABCD-1234"))
    }

    @Test fun mountClearsOnlyUnavailableOnTheSameVolume() {
        val list = listOf(
            t("a", health = StorageHealth.UNAVAILABLE),
            t("b", health = StorageHealth.UNAVAILABLE, folder = "/storage/EFGH-5678/Maglev"),
            t("c", health = StorageHealth.FULL),
            t("d"),
        )
        assertEquals(listOf("a"), StorageHealth.mountTargets(list, "/storage/ABCD-1234"))
    }

    @Test fun pollClearsFullTorrentsWithRoom() {
        val list = listOf(
            t("a", health = StorageHealth.FULL, folder = "/data/a"),
            t("b", health = StorageHealth.FULL, folder = "/data/b"),
            t("c", health = StorageHealth.FULL, folder = "/data/unknown"),
            t("d", folder = "/data/a"),
        )
        // 600 MB left each: a leaves 1.1 GB free (over the 500 MiB reserve), b only 400 MB.
        val free = mapOf("/data/a" to 1700 * mb, "/data/b" to 1000 * mb)
        assertEquals(listOf("a"), StorageHealth.recoveryTargets(list) { f -> free[f]?.let { it to small } })
    }

    @Test fun pollClearsOnlyTorrentsThatFitTogether() {
        val list = listOf(
            t("a", health = StorageHealth.FULL, folder = "/data/a"),
            t("b", health = StorageHealth.FULL, folder = "/data/a"),
        )
        // 600 MiB left each: either alone leaves 1050 MiB free, both together would leave 450 MiB, under the 500 MiB
        // reserve. (Exactly the reserve left over still fits, as in the engine's resume_fits.)
        val free = mapOf("/data/a" to 1650 * mb)
        assertEquals(listOf("a"), StorageHealth.recoveryTargets(list) { f -> free[f]?.let { it to small } })
    }

    @Test fun userPausedTorrentIsNotCountedAsPausedByUs() {
        val list = listOf(
            t("a", health = StorageHealth.FULL, pausedBy = StorageHealth.FULL),
            t("b", health = StorageHealth.FULL, pausedBy = "user"),
            t("c", health = StorageHealth.UNAVAILABLE, pausedBy = StorageHealth.UNAVAILABLE),
        )
        assertEquals(1, StorageHealth.countPaused(list, StorageHealth.FULL))
        assertEquals(1, StorageHealth.countPaused(list, StorageHealth.UNAVAILABLE))
    }

    @Test fun notificationCopy() {
        assertEquals("Storage full · 1 download paused", StorageHealth.fullTitle(1))
        assertEquals("Storage full · 3 downloads paused", StorageHealth.fullTitle(3))
        assertEquals("SD card removed · 2 downloads paused", StorageHealth.removedTitle(2))
    }

    @Test fun parsesSnapshotMap() {
        val h = HealthTorrent.from(
            mapOf(
                "id" to "x", "name" to "Ubuntu", "state" to "ERROR", "health" to "storage_full",
                "paused_by" to "storage_full", "output_folder" to "/d", "included_bytes" to 10L, "progress_bytes" to 4,
                "error" to mapOf("code" to "DISK_FULL", "message" to "x"),
            ),
        )!!
        assertEquals("Ubuntu", h.name)
        assertEquals(10L, h.includedBytes)
        assertEquals(4L, h.progressBytes)
        assertEquals("DISK_FULL", h.errorCode)
        assertNull(HealthTorrent.from(mapOf("name" to "no id")))
        assertEquals("Torrent", HealthTorrent.from(mapOf("id" to "y"))!!.name)
        assertNull(HealthTorrent.from(mapOf("id" to "y"))!!.health)
    }

    // Background error notice

    @Test fun errorNoticeOnEdgeWhenAppIsAway() =
        assertTrue(ErrorNotice.shouldNotify("DOWNLOADING", "ERROR", seenBefore = true, appInFront = false))
    @Test fun noErrorNoticeWithAppInFront() =
        assertFalse(ErrorNotice.shouldNotify("DOWNLOADING", "ERROR", true, true))
    @Test fun noErrorNoticeForFirstSighting() =
        assertFalse(ErrorNotice.shouldNotify(null, "ERROR", false, false))
    @Test fun noRepeatWhileStillInError() =
        assertFalse(ErrorNotice.shouldNotify("ERROR", "ERROR", true, false))
    @Test fun noErrorNoticeForOtherStates() =
        assertFalse(ErrorNotice.shouldNotify("DOWNLOADING", "PAUSED", true, false))

    @Test fun errorCopyPerCode() {
        assertEquals("Ubuntu stopped: Storage full.", ErrorNotice.title("Ubuntu", "DISK_FULL"))
        assertEquals("Maglev can't write to this folder.", ErrorNotice.message("PERMISSION"))
        assertEquals("Some files are missing.", ErrorNotice.message("FILES_MISSING"))
        assertEquals("Can't reach anyone right now.", ErrorNotice.message("NETWORK"))
        assertEquals("Something went wrong.", ErrorNotice.message("INTERNAL"))
        assertEquals("Something went wrong.", ErrorNotice.message(null))
    }
}
