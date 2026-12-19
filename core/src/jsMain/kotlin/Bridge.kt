@file:OptIn(ExperimentalJsExport::class)

import tab.EditPlan
import tab.InvalidRange

@JsExport
class Predictions(source: String) {
    private val plan = EditPlan(source)

    val lineCount get() = plan.lineCount
    fun safePrefix(caret: Int) = plan.safePrefix(caret)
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
class Suggestion(val start: Int, val end: Int, val text: String)

@JsExport
fun remainingSuggestion(start: Int, end: Int, text: String, anchor: Int, inserted: String, caret: Int) =
    tab.residualEdit(tab.Edit(start, end, text), anchor, inserted, caret)?.let { Suggestion(it.start, it.end, it.text) }
