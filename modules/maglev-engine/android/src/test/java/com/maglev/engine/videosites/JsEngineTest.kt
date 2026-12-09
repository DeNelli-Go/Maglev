package com.maglev.engine.videosites

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class JsEngineTest {
    @Test fun theOptionNeedsYtDlp2025_11_12OrNewer() {
        assertFalse(JsEngine.knowsOption("2025.11.11"))
        assertTrue(JsEngine.knowsOption("2025.11.12"))
        assertTrue(JsEngine.knowsOption("2025.11.12.123456"))
        assertTrue(JsEngine.knowsOption("2026.1.1"))
        assertTrue(JsEngine.knowsOption(" 2025.12.01 "))
        assertFalse(JsEngine.knowsOption("2024.12.31"))
    }

    @Test fun aVersionIsReadFromTheLeadingDigitsOfEachPart() {
        assertTrue(JsEngine.knowsOption("2025.11.12+dev"))
        assertTrue(JsEngine.knowsOption("2025.11.13-nightly"))
        assertFalse(JsEngine.knowsOption("2025.11.11+dev"))
    }

    @Test fun noVersionOrGarbageMeansNoOption() {
        assertFalse(JsEngine.knowsOption(null))
        assertFalse(JsEngine.knowsOption(""))
        assertFalse(JsEngine.knowsOption("garbage"))
        assertFalse(JsEngine.knowsOption("2025.11"))
        assertFalse(JsEngine.knowsOption("a.b.c"))
        assertFalse(JsEngine.knowsOption("2025.x.12"))
    }

    @Test fun theHelpTextMustNameQuickJsAsYtDlpReadsIt() {
        assertTrue(JsEngine.looksLikeQuickJs("QuickJS version 2025-04-26\nusage: qjs [options] [file [args]]\n"))
        assertTrue(JsEngine.looksLikeQuickJs("QuickJS-ng version 0.10.1\nusage: qjs [options] [file [args]]\n"))
        assertFalse(JsEngine.looksLikeQuickJs("CANNOT LINK EXECUTABLE \"libqjs.so\": library not found"))
        assertFalse(JsEngine.looksLikeQuickJs(""))
        assertFalse(JsEngine.looksLikeQuickJs(null))
    }
}
