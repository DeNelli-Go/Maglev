package com.maglev.engine.storage

/**
 * Admission check for adding a torrent or link download. Pure JVM, no android.* imports.
 * Port of `utils/admission.ts`; `scripts/fixtures/admission-vectors.json` drives both.
 *
 * The rule (handbook/engine-boundary.md, "Free space and admission"): let in when need <= free - reserve - pending,
 * where reserve is [com.maglev.engine.service.StorageGuard.reserve], the line the guard pauses every download under.
 * Callers pass free space through [com.maglev.engine.service.StorageGuard.shareCardFree], which takes off the part of
 * the reserve above [RESERVE_BYTES]; [admit] takes off [RESERVE_BYTES]. Together that is the reserve, once.
 */
object Admission {
    /** The part of the storage reserve [admit] keeps itself; `StorageGuard.shareCardFree` takes off the rest. */
    const val RESERVE_BYTES = 200L * 1024 * 1024

    /**
     * `paused_by` of a download or torrent the person paused: it holds no space until they resume it, since the
     * engine checks that resume for space (`storage_guard::resume_fits`) and holds it as Storage full without room.
     */
    const val PAUSED_BY_USER = "user"

    /** Tight is the band of less than this left over the budget. */
    const val TIGHT_BAND_BYTES = 1024L * 1024 * 1024

    enum class Result { Fits, Tight, DoesntFit }

    data class Outcome(val result: Result, val need: Long, val budget: Long, val leftAfter: Long)

    /**
     * Fits: need <= budget - 1 GB. Tight: need <= budget. Else DoesntFit.
     * [freeBytes] is the smaller of the folder and the SAF target when staged, [pendingNeed] is what unfinished
     * torrents and link downloads still have to write ([pendingNeedFromList]), [stagingFactor] is 2 when staged else 1.
     */
    fun admit(freeBytes: Long, pendingNeed: Long, stagingFactor: Int, selectionBytes: Long): Outcome {
        val need = selectionBytes * stagingFactor
        val budget = freeBytes - pendingNeed - RESERVE_BYTES
        val result = when {
            need <= budget - TIGHT_BAND_BYTES -> Result.Fits
            need <= budget -> Result.Tight
            else -> Result.DoesntFit
        }
        return Outcome(result, need, budget, budget - need)
    }

    /** Same set as `AutoRetry.RETRY_STATUSES`: an HTTP error worth another try. */
    private val RETRYABLE_STATUSES = setOf(408, 429, 500, 502, 503, 504)

    /**
     * An unfinished torrent still needs (included - downloaded), never below 0. One the person paused needs nothing:
     * its resume is checked for space by the engine. Port of `torrentNeedOf` in `utils/admission.ts`.
     */
    fun torrentNeed(finished: Boolean, includedBytes: Long, downloadedBytes: Long, pausedBy: String? = null): Long =
        if (finished || pausedBy == PAUSED_BY_USER) 0L else (includedBytes - downloadedBytes).coerceAtLeast(0L)

    /**
     * Will a link download write bytes without the person doing anything? queued, resolving, downloading, and paused
     * by a rule (any `paused_by` but `user`) will. Paused by the user will not: a resume is checked for space again
     * by the engine. `error` only when auto-retry would retry it. finished, verifying, needs_link and other errors
     * will not. Port of `downloadStillWrites` in `utils/admission.ts`.
     */
    fun downloadStillWrites(state: String?, errorCode: String?, httpStatus: Int?, pausedBy: String? = null): Boolean = when (state) {
        "queued", "resolving", "downloading" -> true
        "paused" -> pausedBy != PAUSED_BY_USER
        "error" -> errorCode == "NETWORK" || errorCode == "STALLED" ||
            (errorCode == "HTTP_STATUS" && httpStatus != null && httpStatus in RETRYABLE_STATUSES)
        else -> false
    }

    /** A link download still needs (size - downloaded) when it will write and the size is known (> 0); else 0. */
    fun downloadNeed(state: String?, size: Long?, downloaded: Long, errorCode: String?, httpStatus: Int?, pausedBy: String? = null): Long {
        if (!downloadStillWrites(state, errorCode, httpStatus, pausedBy) || size == null || size <= 0L) return 0L
        return (size - downloaded).coerceAtLeast(0L)
    }

    /**
     * Pending need from a native list (`nativeListTorrents()` result): unfinished torrents plus link
     * downloads, in the raw snake_case shape. No staging factor: only the new selection is multiplied.
     */
    fun pendingNeedFromList(list: Map<String, Any?>): Long {
        var need = 0L
        for (t in maps(list["torrents"])) {
            val total = num(t["total_bytes"]) ?: 0L
            val progress = num(t["progress_bytes"]) ?: 0L
            val finished = (t["finished"] as? Boolean) ?: (total > 0 && progress >= total)
            need += torrentNeed(finished, total, progress, t["paused_by"] as? String)
        }
        for (d in maps(list["downloads"])) {
            val err = d["error"] as? Map<*, *>
            need += downloadNeed(
                d["state"] as? String, num(d["size"]), num(d["downloaded"]) ?: 0L,
                err?.get("code") as? String, (err?.get("http_status") as? Number)?.toInt(), d["paused_by"] as? String,
            )
        }
        return need
    }

    private fun num(v: Any?): Long? = (v as? Number)?.toLong()

    @Suppress("UNCHECKED_CAST")
    private fun maps(v: Any?): List<Map<String, Any?>> =
        (v as? List<*>)?.filterIsInstance<Map<*, *>>()?.map { it as Map<String, Any?> } ?: emptyList()
}
