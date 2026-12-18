@file:OptIn(ExperimentalJsExport::class)

import tab.EditPlan

@JsExport
class Predictions(source: String) {
    private val plan = EditPlan(source)

    fun replace(first: Int, last: Int, text: String) = plan.replace(first, last, text)
    fun edits(): Array<Suggestion> = plan.edits.map { Suggestion(it.start, it.end, it.text) }.toTypedArray()
}

@JsExport
class Suggestion(val start: Int, val end: Int, val text: String)
