package com.maglev.engine.videosites

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The lyrics rules that need no network: the music gate, the queries, caption cleanup, the plain text for tags. */
class LyricsTest {
    @Test fun onlyMusicGetsLyrics() {
        assertTrue(Lyrics.isMusic("Song", null, null, "https://www.youtube.com/watch?v=x"))
        assertTrue(Lyrics.isMusic(null, "Band", null, null))
        assertTrue(Lyrics.isMusic("", "", "Album", null))
        assertTrue(Lyrics.isMusic(null, null, null, "https://music.youtube.com/watch?v=x"))
        assertTrue(Lyrics.isMusic(null, null, null, "https://m.soundcloud.com/band/song"))
        assertTrue(Lyrics.isMusic(null, null, null, "https://band.bandcamp.com/track/song"))
        assertTrue(Lyrics.isMusic(null, null, null, "https://www.jiosaavn.com/song/x/abc"))
        // A subtitled talk on an ordinary video site is not a song.
        assertFalse(Lyrics.isMusic(null, null, null, "https://www.youtube.com/watch?v=x"))
        assertFalse(Lyrics.isMusic(" ", "", null, "https://vimeo.com/123456"))
        assertFalse(Lyrics.isMusic(null, null, null, "https://notsoundcloud.com/x"))
        assertFalse(Lyrics.isMusic(null, null, null, null))
    }

    @Test fun onlyTheReadsOwnTrackArtistAndAlbumAreAsked() {
        // With an album, a second try without it, duration kept.
        assertEquals(
            listOf(Lyrics.Query("Song", "Band", "Album", 201), Lyrics.Query("Song", "Band", null, 201)),
            Lyrics.queriesOf(" Song ", "Band", "Album", 201.4),
        )
        assertEquals(listOf(Lyrics.Query("Song", "Band", null, null)), Lyrics.queriesOf("Song", "Band", " ", null))
        // No song name or no song artist from the read: LRCLIB is not asked.
        assertEquals(emptyList<Lyrics.Query>(), Lyrics.queriesOf("", "Band", "Album", 90.0))
        assertEquals(emptyList<Lyrics.Query>(), Lyrics.queriesOf("Song", " ", "Album", 90.0))
    }

    @Test fun theLookupStopsAtItsDeadlineWithoutARequest() {
        var calls = 0
        // The first reading of the clock sets the deadline; the next is already past it, so no request is made.
        val found = Lyrics.lookup(listOf(Lyrics.Query("Song", "Band", null, null)), { false }) { if (calls++ == 0) 0L else Lyrics.LOOKUP_DEADLINE_MS }
        assertNull(found)
        assertEquals(2, calls)
    }

    @Test fun captionsKeepBracketedWordsAndDecodeEntities() {
        val vtt = listOf(
            "WEBVTT",
            "",
            "00:00:01.000 --> 00:00:02.000",
            "(Ooh, baby) hold on (hold on)",
            "",
            "00:00:03.000 --> 00:00:04.000",
            "[Music]",
            "",
            "00:00:05.000 --> 00:00:06.000",
            "(applause)",
            "",
            "00:00:07.000 --> 00:00:08.000",
            "Don&#39;t say &quot;never&quot; &amp; mean it",
            "",
            "00:00:09.000 --> 00:00:10.000",
            "&lt;3 it&#x2019;s &hellip; &bogus; &#0;",
            "",
            "00:00:11.000 --> 00:00:12.000",
            "♪ <i>Last line</i> ♪",
        ).joinToString("\n")
        val found = Lyrics.fromCaptions(vtt)
        assertNotNull(found)
        assertEquals(
            listOf(
                "[00:01.00](Ooh, baby) hold on (hold on)",
                "[00:07.00]Don't say \"never\" & mean it",
                "[00:09.00]<3 it’s … &bogus; &#0;",
                "[00:11.00]Last line",
            ).joinToString("\n"),
            found!!.text,
        )
        assertTrue(found.synced)
    }

    @Test fun tagsGetPlainTextWithoutTimestamps() {
        val lrc = "[ar:Band]\n[ti:Song]\n[00:01.00]One\n[00:02.50][01:02.50]Two\n\n[00:03.00] Three "
        assertEquals("One\nTwo\n\nThree", Lyrics.plainOf(lrc))
        // A section line is words, not an LRC header.
        assertEquals("[Chorus: Drake]\nOne", Lyrics.plainOf("[length:03:20]\n[Chorus: Drake]\n[00:01.00]One"))
        assertEquals("Plain one\nPlain two", Lyrics.plainOf("Plain one\nPlain two"))
    }

    @Test fun privateReadsAndNonPublicVideosAreMarked() {
        assertTrue(VideoSiteInfo.lyricsPrivateOf(JSONObject().put("availability", "unlisted")))
        assertTrue(VideoSiteInfo.lyricsPrivateOf(JSONObject().put("availability", "needs_auth")))
        assertTrue(VideoSiteInfo.lyricsPrivateOf(JSONObject().put(VideoSites.READ_WITH_ACCOUNT, true)))
        assertFalse(VideoSiteInfo.lyricsPrivateOf(JSONObject().put("availability", "public")))
        assertFalse(VideoSiteInfo.lyricsPrivateOf(JSONObject()))
        // A music site that doesn't say is taken as private: its unlisted and secret-link tracks look the same.
        assertTrue(VideoSiteInfo.lyricsPrivateOf(JSONObject().put("webpage_url", "https://soundcloud.com/band/song")))
        assertFalse(VideoSiteInfo.lyricsPrivateOf(JSONObject().put("webpage_url", "https://soundcloud.com/band/song").put("availability", "public")))
        assertFalse(VideoSiteInfo.lyricsPrivateOf(JSONObject().put("webpage_url", "https://www.youtube.com/watch?v=x")))
    }

    @Test fun tagOptionsCarryTheLyricsHints() {
        val info = VideoSiteInfo.Info("Song", "id", "Youtube", null, 200.0, emptyList(), uploader = "Channel", artist = "Band", track = "Song", lyricsPrivate = true)
        val opts = AudioLadder.tagOptions(info, null)
        assertEquals("Song", opts["lyricsTrack"])
        assertEquals("Band", opts["lyricsArtist"])
        assertEquals(true, opts["lyricsPrivate"])
        // An uploader alone is the tag's artist, but not the song artist the music check reads.
        val talk = AudioLadder.tagOptions(VideoSiteInfo.Info("Talk", "id", "Youtube", null, 200.0, emptyList(), uploader = "Channel"), null)
        assertEquals("Channel", talk["audioArtist"])
        assertFalse(talk.containsKey("lyricsArtist") || talk.containsKey("lyricsTrack") || talk.containsKey("lyricsPrivate"))
    }
}
