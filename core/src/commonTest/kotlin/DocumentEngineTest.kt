package tab

import kotlin.test.*

class DocumentEngineTest {
    @Test fun editsUseOldOffsetsAndStreamsKeepTheirOwnSource() {
        val e = DocumentEngine()
        e.open("a", 1, "abc\r\nxyz")
        assertEquals("\r\nxyz", e.prepare(1, "a", 1, 1, 1, 0)?.contents)
        e.change("a", "file.kt", 2, listOf(Change(1, 1, 0, "😀"), Change(6, 1, 1, "!")))
        val now = assertNotNull(e.prepare(2, "a", 2, 0, 100, 0))
        assertEquals("a😀c\r\nx!z", now.contents)
        assertEquals(listOf("1-|abc\n2-|xyz\n1+|a😀c\n2+|x!z\n"), now.history.single().diffHistory)
        assertNull(e.prepare(3, "a", 1, 0, 100, 0))
        e.close("a")
        assertEquals(Edit(8, 8, "!"), e.replace(1, 2, 2, "xyz!"))
        assertEquals(Edit(9, 9, "!"), e.replace(2, 2, 2, "x!z!"))
        e.release(1)
        assertFails { e.replace(1, 1, 1, "x") }
        assertNull(e.prepare(4, "a", 2, 0, 100, 0))
    }

    @Test fun residualMatchesTypedPairAndRejectsOverlappingReplacement() {
        val edit = Edit(4, 4, "(item)")
        assertEquals(Edit(5, 5, "item"), residualEdit(edit, 4, "()", 5))
        assertNull(residualEdit(edit.copy(end = 7), 4, "()", 5))
        assertNull(residualEdit(edit, 4, "(item)", 10))
        assertEquals(Edit(7, 10, "em)"), residualEdit(edit.copy(end = 7), 4, "(it", 7))
    }

    @Test fun editAtStartOfEmptyFirstRow() {
        val e = DocumentEngine()
        e.open("a", 1, "\nnext")
        e.change("a", "a", 2, listOf(Change(0, 0, 0, "first")))
        val snapshot = assertNotNull(e.prepare(1, "a", 2, 0, 100, 0))
        assertEquals("first\nnext", snapshot.contents)
        assertEquals(listOf("1-|\n1+|first\n"), snapshot.history.single().diffHistory)
    }

    @Test fun gapsAndInvalidBatchesRequireResync() {
        val e = DocumentEngine()
        e.open("a", 1, "ab")
        e.change("a", "a", 3, listOf(Change(1, 0, 0, "x")))
        assertNull(e.prepare(1, "a", 3, 0, 10, 0))
        e.open("a", 3, "abc")
        e.change("a", "a", 4, listOf(Change(-1, 1, 0, "x"), Change(2, 0, 0, "z")))
        assertNull(e.prepare(2, "a", 4, 0, 10, 0))
        e.open("a", 4, "abc")
        assertTrue(e.prepare(3, "a", 4, 0, 10, 0)!!.history.isEmpty())
        e.change("a", "a", 5, listOf(Change(2, 0, 0, "!"), Change(0, 1, 0, "A")))
        assertEquals("Ab!c", e.prepare(4, "a", 5, 0, 10, 0)?.contents)
    }
}
