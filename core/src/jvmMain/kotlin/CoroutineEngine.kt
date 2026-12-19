package tab

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** Submit document events in IDE order. No suspension inside a state transition. */
class CoroutineEngine {
    private val lane = Dispatchers.Default.limitedParallelism(1)
    private val engine = DocumentEngine()

    suspend fun <T> execute(operation: DocumentEngine.() -> T): T =
        withContext(lane) { engine.operation() }
}
