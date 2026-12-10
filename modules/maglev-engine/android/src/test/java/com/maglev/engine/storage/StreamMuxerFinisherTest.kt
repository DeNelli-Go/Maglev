package com.maglev.engine.storage

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.nio.file.Files

/**
 * The last step on a join (VideoEmbed's tags, chapters and subtitles): its copy takes the real name only when it says it
 * is whole, and anything else (false, a throw, a half-written copy) leaves the plain join, on both routes.
 */
class StreamMuxerFinisherTest {
    private fun folder(): File = Files.createTempDirectory("finisher").toFile()

    /** Stands in for the muxer: the "join" is a fixed text. */
    private val plainJoin: (File, Boolean) -> Unit = { dest, _ -> dest.writeText("plain") }

    private fun leftovers(dir: File) = dir.list().orEmpty().filter { it.endsWith(".tmp") }

    @Test fun aWholeCopyTakesTheNameStraightInTheSaveFolder() {
        val dir = folder()
        try {
            val out = File(dir, "v.mp4")
            StreamMuxer.writeDirect(out, finish = StreamMuxer.Finisher { from, to ->
                assertEquals("plain", from.readText())
                to.writeText("tagged")
                true
            }, write = plainJoin)
            assertEquals("tagged", out.readText())
            assertEquals(emptyList<String>(), leftovers(dir))
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test fun aStepThatGivesUpOrThrowsKeepsThePlainJoinStraightInTheSaveFolder() {
        val steps = listOf(
            StreamMuxer.Finisher { _, to -> to.writeText("half"); false },
            StreamMuxer.Finisher { _, to -> to.writeText("half"); throw IllegalStateException("no writer") },
            StreamMuxer.Finisher { _, _ -> false },
        )
        for (step in steps) {
            val dir = folder()
            try {
                val out = File(dir, "v.mp4")
                StreamMuxer.writeDirect(out, finish = step, write = plainJoin)
                assertEquals("plain", out.readText())
                assertEquals(emptyList<String>(), leftovers(dir))
            } finally {
                dir.deleteRecursively()
            }
        }
    }

    @Test fun throughAppStorageTheStepWritesTheSaveFoldersCopyOrThePlainCopyIsMade() {
        for ((step, want) in listOf(
            StreamMuxer.Finisher { _, to -> to.writeText("tagged"); true } to "tagged",
            StreamMuxer.Finisher { _, to -> to.writeText("half"); false } to "plain",
            StreamMuxer.Finisher { _, _ -> throw IllegalStateException("no writer") } to "plain",
        )) {
            val save = folder()
            val work = folder()
            try {
                val out = File(save, "v.mp4")
                val workFile = File(work, "v.mp4")
                StreamMuxer.viaWork(out, workFile, 5, finish = step, write = plainJoin)
                assertEquals(want, out.readText())
                assertFalse("the work file goes", workFile.exists())
                assertEquals(emptyList<String>(), leftovers(save))
            } finally {
                save.deleteRecursively()
                work.deleteRecursively()
            }
        }
    }

    @Test fun withNoStepTheJoinIsAsBefore() {
        val dir = folder()
        try {
            val out = File(dir, "v.mp4")
            StreamMuxer.writeDirect(out, write = plainJoin)
            assertTrue(out.isFile)
            assertEquals("plain", out.readText())
        } finally {
            dir.deleteRecursively()
        }
    }
}
