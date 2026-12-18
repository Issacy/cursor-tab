package tab

import kotlin.test.*

class EditsTest {
    @Test fun multiEdit() {
        val plan = EditPlan("foo()\r\nfoo()")
        plan.replace(1, 1, "hello()")
        plan.replace(2, 2, "hello()")
        assertEquals(2, plan.edits.size)
        val result = plan.edits.fold("foo()\r\nfoo()") { doc, edit ->
            doc.replaceRange(edit.start, edit.end, edit.text)
        }
        assertEquals("hello()\r\nhello()", result)
    }

    @Test fun insertAndReplaceAtCursor() {
        val plan = EditPlan("val a = \nfoo()")
        plan.replace(1, 1, "val a = 1")
        plan.replace(2, 2, "bar()")
        assertEquals(listOf(Edit(8, 8, "1"), Edit(10, 13, "bar")), plan.edits)
    }

    @Test fun invalidAndOverlappingRanges() {
        val plan = EditPlan("a\nb")
        assertFailsWith<IllegalArgumentException> { plan.replace(0, 1, "foo") }
        assertFailsWith<IllegalArgumentException> { plan.replace(1, 3, "foo") }
        plan.replace(1, 2, "x")
        assertFailsWith<IllegalArgumentException> { plan.replace(2, 2, "y") }
    }

    @Test fun preserveNewlinesAndSurrogates() {
        val plan = EditPlan("abc\r\n😀")
        plan.replace(1, 1, "abc")
        plan.replace(2, 2, "😁\nhello")
        assertEquals(listOf(Edit(5, 7, "😁\r\nhello")), plan.edits)
    }

    private fun applyAll(source: String, plan: EditPlan) = plan.edits.fold(source) { doc, edit ->
        doc.replaceRange(edit.start, edit.end, edit.text)
    }

    @Test fun insertBeforeAndRebase() {
        val source = "x\r\ny"
        val plan = EditPlan(source)
        plan.replace(2, 1, "a\nb")
        plan.replace(2, 2, "z")
        assertEquals("x\r\na\r\nb\r\nz", applyAll(source, plan))
    }

    @Test fun insertAtBeginningAndEnd() {
        val source = "abc"
        val plan = EditPlan(source)
        plan.replace(2, 1, "tail")
        plan.replace(1, 0, "head")
        assertEquals("head\nabc\ntail", applyAll(source, plan))
        val blank = EditPlan("")
        blank.replace(1, 0, "first")
        assertEquals("first", applyAll("", blank))
        assertFailsWith<InvalidRange> { blank.replace(1, 1, "same empty line") }
    }

    @Test fun rejectAmbiguousAndInvalidInsertions() {
        val plan = EditPlan("x\ny\nz")
        plan.replace(1, 2, "test")
        assertFailsWith<InvalidRange> { plan.replace(2, 1, "inside") }
        assertFailsWith<InvalidRange> { plan.replace(3, 1, "reversed") }
        assertFailsWith<InvalidRange> { plan.replace(5, 4, "past end") }
        plan.replace(3, 2, "before")
        assertFailsWith<InvalidRange> { plan.replace(3, 2, "same position") }
    }
}
