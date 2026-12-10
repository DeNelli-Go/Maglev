package com.maglev.engine.share

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** The card's copy of the engine's share-link rule against the list the engine and the app are tested with. */
class ShareHostsTest {
    private val rows: List<List<String>> = java.io.File("../../../native/maglev-core/src/http_dl/fixtures/share/recognise.txt")
        .readLines()
        .map { it.trim() }
        .filter { it.isNotEmpty() && !it.startsWith("#") }
        .map { it.split(Regex("\\s+")) }

    @Test
    fun everyLinkOnTheListIsTakenAsTheEngineTakesIt() {
        assertTrue(rows.size > 40)
        for (r in rows) {
            val got = when (ShareHosts.recognise(r[1])) {
                null -> "none"
                ShareHosts.Kind.FILE -> "file"
                ShareHosts.Kind.FOLDER -> "folder"
                ShareHosts.Kind.NOT_A_FILE -> "not_a_file"
            }
            assertEquals(r[1], r[0], got)
            assertEquals(r[1], r.getOrNull(2), ShareHosts.fileIdQuery(r[1]))
        }
    }

    @Test
    fun twoDriveFilesAreNeverAlreadyInMaglevForEachOther() {
        val a = QuickShareAdd.displayUrl("https://drive.google.com/uc?id=1l_5RK28JRL19wpT22B-DY9We3TVXnnQQ&export=download")
        val b = QuickShareAdd.displayUrl("https://drive.google.com/uc?id=1cKSdgtWrPgvEsBGmjWALOH33taGyVXKb&export=download")
        assertEquals("https://drive.google.com/uc?id=1l_5RK28JRL19wpT22B-DY9We3TVXnnQQ", a)
        assertNotEquals(a, b)
        assertEquals("https://example.com/a.zip", QuickShareAdd.displayUrl("https://example.com/a.zip?token=x"))
    }
}
