@file:OptIn(ExperimentalJsExport::class)

import kotlin.js.Promise
import kotlin.js.json
import tab.Change
import tab.DocumentEngine
import tab.InvalidRange

@JsModule("node:worker_threads")
private external object Threads {
    val parentPort: dynamic
    class Worker(path: String) {
        fun on(event: String, listener: (dynamic) -> Unit)
        fun postMessage(message: dynamic)
        fun terminate(): Promise<Int>
    }
}

private class Pending(val resolve: (dynamic) -> Unit, val reject: (Throwable) -> Unit)

/** One worker per active host. Message order is also the document event order. */
@JsExport
class WorkerEngine(private val path: String) {
    private val pending = mutableMapOf<Int, Pending>()
    private var nextId = 0
    private var worker: Threads.Worker? = null
    private var disposed = false

    private fun stop(current: Threads.Worker) {
        if (current !== worker) return
        worker = null
        current.terminate()
        for (call in pending.values) call.reject(IllegalStateException("Document worker stopped"))
        pending.clear()
    }

    private fun start(): Threads.Worker {
        check(!disposed)
        val current = Threads.Worker(path)
        worker = current
        current.on("message") { reply ->
            if (current === worker) {
                val id: Int = reply.id
                if (id == 0) stop(current)
                else pending.remove(id)?.let {
                    if (reply.failed == true) it.reject(IllegalStateException("Document operation failed"))
                    else it.resolve(reply.value)
                }
            }
        }
        current.on("error") { stop(current) }
        current.on("exit") { stop(current) }
        return current
    }

    fun notify(op: String, data: dynamic) {
        val current = worker ?: if (op == "open" && !disposed) start() else return
        current.postMessage(json("id" to 0, "op" to op, "data" to data))
    }

    fun request(op: String, data: dynamic): Promise<dynamic> = Promise { resolve, reject ->
        val current = worker ?: start()
        val id = ++nextId
        pending[id] = Pending(resolve, reject)
        try {
            current.postMessage(json("id" to id, "op" to op, "data" to data))
        } catch (e: Throwable) {
            pending.remove(id)
            reject(e)
        }
    }

    fun dispose() {
        disposed = true
        worker?.let { stop(it) }
    }
}

/** Only plain structured-clone data crosses the isolate boundary. */
@JsExport
class WorkerRuntime {
    private var engine = DocumentEngine()

    private fun dispatch(op: String, data: dynamic): dynamic {
        when (op) {
            "reset" -> engine = DocumentEngine()
            "open" -> engine.open(data.key, data.version, data.text)
            "close" -> engine.close(data.key, data.forget == true)
            "change" -> {
                val changes: Array<dynamic> = data.changes
                engine.change(data.key, data.path, data.version, changes.map {
                    Change(it.start, it.length, it.line, it.text)
                })
            }
            "prepare" -> {
                if (data.policy != null) engine.configure(data.policy.whitespace, data.policy.unchanged)
                val snapshot = engine.prepare(data.session, data.key, data.version,
                    data.line, data.threshold, data.radius) ?: return null
                return json(
                    "contents" to snapshot.contents, "length" to snapshot.length,
                    "lineCount" to snapshot.lineCount, "eol" to snapshot.eol,
                    "history" to snapshot.history.map {
                        json("fileName" to it.fileName, "diffHistory" to it.diffHistory.toTypedArray())
                    }.toTypedArray()
                )
            }
            "configure" -> engine.configure(data.whitespace, data.unchanged)
            "replace" -> {
                val edit = try {
                    engine.replace(data.session, data.first, data.last, data.text)
                } catch (e: InvalidRange) {
                    return json("issue" to e.reason)
                }
                return json("edit" to edit?.let { json("start" to it.start, "end" to it.end, "text" to it.text) })
            }
            "safePrefix" -> return engine.safePrefix(data.session, data.caret)
            "release" -> engine.release(data.session)
            else -> error("Unknown document operation")
        }
        return null
    }

    fun handle(message: dynamic): dynamic {
        val reply = json("id" to message.id)
        try {
            reply["value"] = dispatch(message.op, message.data)
        } catch (_: Throwable) {
            reply["failed"] = true
        }
        return if (message.id == 0 && reply["failed"] != true) null else reply
    }
}

@JsExport
fun runWorker() {
    val runtime = WorkerRuntime()
    val port = Threads.parentPort
    port.on("message") { message: dynamic ->
        val reply = runtime.handle(message)
        if (reply != null) port.postMessage(reply)
    }
}
