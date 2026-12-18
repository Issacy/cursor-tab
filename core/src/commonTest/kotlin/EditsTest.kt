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
}
