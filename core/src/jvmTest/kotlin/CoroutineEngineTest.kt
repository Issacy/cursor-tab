package tab

import kotlinx.coroutines.runBlocking
import kotlin.test.*

class CoroutineEngineTest {
    @Test fun runsOnBackgroundDispatcher() = runBlocking {
        val caller = Thread.currentThread()
        val engine = CoroutineEngine()
        engine.execute {
            assertNotSame(caller, Thread.currentThread())
            open("a", 1, "a")
        }
        engine.execute { change("a", "a", 2, listOf(Change(1, 0, 0, "b"))) }
        assertEquals("ab", engine.execute { prepare(1, "a", 2, 0, 100, 0) }?.contents)
    }
}
