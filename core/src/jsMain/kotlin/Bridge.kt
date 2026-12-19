@file:OptIn(ExperimentalJsExport::class)

import tab.EditPlan
import tab.EditHistory
import tab.InvalidRange

@JsExport
class Predictions(source: String) {
    private val plan = EditPlan(source)

    val lineCount get() = plan.lineCount
    fun requestText(cursorLine: Int, threshold: Int, radius: Int): String = plan.requestText(cursorLine, threshold, radius)
    fun tryReplace(first: Int, last: Int, text: String): String? = try {
        plan.replace(first, last, text)
        null
    } catch (e: InvalidRange) {
        e.reason
    }
    fun edits(): Array<Suggestion> = plan.edits.map { Suggestion(it.start, it.end, it.text) }.toTypedArray()
}

@JsExport
class History {
    private val history = EditHistory()

    fun configure(whitespace: Boolean, unchanged: Boolean) {
        history.whitespaceMode = whitespace
        history.keepWhitespace = whitespace
        history.includeUnchanged = unchanged
    }

    fun forget(id: String) = history.forget(id)

    fun record(id: String, file: String, first: Int, before: String, after: String, atEnd: Boolean) =
        history.record(file, first, before, after, atEnd, id)

    fun snapshot(): Array<HistoryGroup> = history.snapshot().map {
        HistoryGroup(it.fileName, it.diffHistory.toTypedArray())
    }.toTypedArray()
}

@JsExport
class HistoryGroup(val fileName: String, val diffHistory: Array<String>)

@JsExport
class Suggestion(val start: Int, val end: Int, val text: String)
