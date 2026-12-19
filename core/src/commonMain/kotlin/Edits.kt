package tab

data class Edit(val start: Int, val end: Int, val text: String)

internal class InvalidRange(val reason: String) : IllegalArgumentException(reason)

/** Source ranges are one-based inclusive lines. Output offsets refer to each successive document. */
class EditPlan(private val source: String) {
    private val starts = buildList {
        add(0)
        source.forEachIndexed { i, c -> if (c == '\n') add(i + 1) }
    }
    val lineCount get() = starts.size
    internal val eol = if ("\r\n" in source) "\r\n" else "\n"
    private val queue = mutableListOf<Edit>()
    val edits: List<Edit> get() = queue
    private val used = mutableListOf<IntRange>()
    private val deltas = mutableListOf<Pair<Int, Int>>()

    /** Keep the original line numbers on the wire. The caret line is zero-based. */
    fun requestText(cursorLine: Int, threshold: Int = 50_000, radius: Int = 300): String {
        require(threshold in 1..50_000 && radius in 0..300)
        val width = maxOf(1, radius * 2)
        if (source.length < threshold || lineCount <= width) return source

        val first = (cursorLine - radius).coerceIn(0, lineCount - width)
        val end = first + width
        val until = starts.getOrNull(end) ?: source.length
        // Include the last visible line's terminator in the original slice.
        return blankLines(0, first) + source.substring(starts[first], until) + blankLines(end, lineCount - 1)
    }

    private fun blankLines(from: Int, end: Int): String {
        if (from >= end) return ""
        if (eol == "\n") return "\n".repeat(end - from)
        return buildString {
            for (line in from until end) {
                if (source.getOrNull(starts[line + 1] - 2) == '\r') append('\r')
                append('\n')
            }
        }
    }

    /** A broken trailer can only leave a contiguous insertion at the caret. */
    fun safePrefix(caret: Int): Boolean {
        var offset = caret
        var inserted = 0
        for (edit in queue) {
            if (edit.start != edit.end || edit.text.isBlank()) return false
            val original = edit.start - inserted
            if (original != offset) {
                if (inserted == 0 || original != offset + eol.length || !source.startsWith(eol, offset)) return false
                offset = original
            }
            inserted += edit.text.length
        }
        return queue.isNotEmpty()
    }

    fun replace(first: Int, last: Int, replacement: String) {
        if (source.isEmpty() && queue.isNotEmpty()) throw InvalidRange("ambiguous-empty")
        if (first < 1 || last < 0) throw InvalidRange("nonpositive")
        if (last < first - 1) throw InvalidRange("reversed")
        if (last > lineCount) throw InvalidRange("out-of-bounds")
        // Inclusive [n, n-1] inserts whole lines before line n, including at EOF.
        val insert = last < first
        if (used.any { (it.first <= last && first <= it.last) ||
                (insert && it.isEmpty() && it.first == first) }) throw InvalidRange("overlap")
        val start = starts.getOrNull(first - 1) ?: source.length
        val end = when {
            insert -> start
            last == lineCount -> source.length
            source.getOrNull(starts[last] - 2) == '\r' -> starts[last] - 2
            else -> starts[last] - 1
        }
        val before = source.substring(start, end)
        val text = replacement.replace("\r\n", "\n").replace("\n", eol)
        val after = when {
            !insert || text.isEmpty() || source.isEmpty() -> text
            first > lineCount -> eol + text
            else -> text + eol
        }
        if (before == after) return
        used.add(first..last)
        val shift = deltas.filter { it.first < first }.sumOf { it.second }
        deltas.add(last to (after.length - before.length))

        // Keep completion previews small without splitting surrogate pairs or CRLF.
        var left = before.commonPrefixWith(after).length
        if (left > 0 && before[left - 1] == '\r') left--
        var right = before.substring(left).commonSuffixWith(after.substring(left)).length
        if (right > 0 && before[before.length - right] == '\n' && eol.length == 2) right--
        queue.add(Edit(start + shift + left, end + shift - right, after.substring(left, after.length - right)))
    }
}
