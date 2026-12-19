package tab

/** Zero-based UTF-16 offsets and line in the pre-change document. */
data class Change(val start: Int, val length: Int, val line: Int, val text: String)

data class Prepared(
    val contents: String, val length: Int, val lineCount: Int, val eol: String,
    val history: List<FileChanges>
)

/** Confined to one ordered execution lane. Each stream pins its own immutable source. */
class DocumentEngine {
    private data class Mirror(val version: Int, val text: String)
    private val documents = mutableMapOf<String, Mirror>()
    private val sessions = mutableMapOf<Int, EditPlan>()
    private val history = EditHistory()

    fun configure(whitespace: Boolean, unchanged: Boolean) {
        history.whitespaceMode = whitespace
        history.keepWhitespace = whitespace
        history.includeUnchanged = unchanged
    }

    fun open(id: String, version: Int, text: String) {
        documents[id] = Mirror(version, text)
    }

    fun close(id: String, forget: Boolean = false) {
        documents.remove(id)
        if (forget) history.forget(id)
    }

    fun change(id: String, path: String, version: Int, changes: List<Change>) {
        val previous = documents.remove(id) ?: return
        if (previous.version + 1 != version || changes.isEmpty()) return
        val text = previous.text
        val ordered = changes.sortedByDescending { it.start }
        var limit = text.length
        for (change in ordered) {
            if (change.start !in 0..limit || change.length !in 0..(limit - change.start) || change.line < 0) return
            limit = change.start
        }
        // Group changes on the same rows. Construct the new document only once per event.
        var i = 0
        while (i < ordered.size) {
            val last = ordered[i]
            val end = last.start + last.length
            val lf = text.indexOf('\n', end)
            val to = when {
                lf < 0 -> text.length
                lf > end && text[lf - 1] == '\r' -> lf - 1
                else -> lf
            }
            var from: Int
            var first: Change
            val hi = i
            do {
                first = ordered[i++]
                // JS lastIndexOf clamps a negative starting index to zero.
                from = if (first.start == 0) 0 else text.lastIndexOf('\n', first.start - 1) + 1
            } while (i < ordered.size && ordered[i].start + ordered[i].length >= from)
            val after = splice(text, from, to, ordered, i - 1 downTo hi)
            history.record(path, first.line + 1, text.substring(from, to).replace("\r\n", "\n"),
                after.replace("\r\n", "\n"), lf < 0, id)
        }
        open(id, version, splice(text, 0, text.length, ordered, ordered.indices.reversed()))
    }

    private fun splice(text: String, from: Int, to: Int, changes: List<Change>, indices: IntProgression) =
        buildString {
            var pos = from
            for (i in indices) {
                val change = changes[i]
                append(text, pos, change.start)
                append(change.text)
                pos = change.start + change.length
            }
            append(text, pos, to)
        }

    fun prepare(session: Int, id: String, version: Int, line: Int, threshold: Int, radius: Int): Prepared? {
        val doc = documents[id]?.takeIf { it.version == version } ?: return null
        val plan = EditPlan(doc.text)
        val contents = plan.requestText(line, threshold, radius)
        val prepared = Prepared(contents, doc.text.length, plan.lineCount, plan.eol, history.snapshot())
        sessions[session] = plan
        return prepared
    }

    fun replace(session: Int, first: Int, last: Int, text: String): Edit? {
        val plan = sessions.getValue(session)
        val index = plan.edits.size
        plan.replace(first, last, text)
        return plan.edits.getOrNull(index)
    }

    fun safePrefix(session: Int, caret: Int) = sessions.getValue(session).safePrefix(caret)

    fun release(session: Int) {
        sessions.remove(session)
    }
}
