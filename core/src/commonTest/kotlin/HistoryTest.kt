package tab

import kotlin.test.*

class HistoryTest {
    @Test fun mergeRevertAndGroupInOrder() {
        val h = EditHistory()
        h.record("a", 2, "ab", "abc")
        h.record("a", 2, "abc", "ab")
        assertTrue(h.snapshot().isEmpty())
        h.record("a", 2, "ab", "abc")
        h.record("a", 9, "d", "ef")
        h.record("b", 1, "g", "hi")
        h.record("a", 2, "abc", "z")
        assertEquals(listOf(
            FileChanges("a", listOf("2-|ab\n2+|abc\n", "9-|d\n9+|ef\n")),
            FileChanges("b", listOf("1-|g\n1+|hi\n")),
            FileChanges("a", listOf("2-|abc\n2+|z\n"))
        ), h.snapshot())
    }

    @Test fun multiline() {
        val h = EditHistory()
        h.record("file", 10, "a\nsame\nb", "A\nsame\nB")
        assertEquals("10-|a\n10+|A\n11 |same\n12-|b\n12+|B\n", h.snapshot().single().diffHistory.single())
        h.includeUnchanged = false
        assertFalse(h.snapshot().single().diffHistory.single().contains("same"))
        h.record("file", 17, "", "new\nmore")
        assertEquals("17-|\n17+|new\n18+|more\n", h.snapshot().single().diffHistory.last())
    }

    @Test fun finalNewline() {
        val h = EditHistory()
        h.record("a", 1, "", "first", atEnd = true)
        assertEquals("1+|first\n", h.snapshot().single().diffHistory.single())
        val end = EditHistory()
        end.record("a", 2, "last", "last\n", atEnd = true)
        assertEquals("2-|last\n2+|last\n", end.snapshot().single().diffHistory.single())
        end.record("a", 3, "", "next", atEnd = true)
        assertEquals("3+|next\n", end.snapshot().single().diffHistory.single())
    }

    @Test fun pasteAtPatchBoundary() {
        val h = EditHistory()
        h.record("f", 1, "", "a\n".repeat(39), atEnd = true)
        h.record("g", 1, "", "a\n".repeat(40), atEnd = true)
        assertEquals(39, h.snapshot().single().diffHistory.single().count { it == '\n' })
        h.record("g", 41, "", "next", atEnd = true)
        assertEquals("41+|next\n", h.snapshot().last().diffHistory.single())
    }

    @Test fun distinguishWorkspaceRootsAndForgetOneDocument() {
        val h = EditHistory()
        h.record("a", 1, "one", "first", id = "root1/a")
        h.record("a", 1, "two", "second", id = "root2/a")
        assertEquals(2, h.snapshot().size)
        h.forget("root1/a")
        assertEquals("1-|two\n1+|second\n", h.snapshot().single().diffHistory.single())
        h.record("a", 1, "offline", "third", id = "root2/a")
        assertEquals(2, h.snapshot().single().diffHistory.size)
        h.forget("root2/a")
        assertTrue(h.snapshot().isEmpty())
    }

    @Test fun nativeLimits() {
        val h = EditHistory()
        repeat(95) { h.record("f$it", 1, "a", "b") }
        assertEquals(90, h.snapshot().size)
        assertEquals("f5", h.snapshot().first().fileName)
        h.record("long", 1, "a", "x".repeat(596) + "😀")
        assertEquals(599, h.snapshot().last().diffHistory.single().lines()[1].length)
        h.record("large", 1, "before", List(39) { "new" }.joinToString("\n"))
        assertEquals("long", h.snapshot().last().fileName)
        h.record("spaces", 1, " x", "x")
        assertEquals("spaces", h.snapshot().last().fileName)
        h.keepWhitespace = false
        assertEquals("long", h.snapshot().last().fileName)
    }
}
