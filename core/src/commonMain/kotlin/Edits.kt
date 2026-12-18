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
    private val eol = if ("\r\n" in source) "\r\n" else "\n"
    private val queue = mutableListOf<Edit>()
    val edits: List<Edit> get() = queue
    private val used = mutableListOf<IntRange>()
    private val deltas = mutableListOf<Pair<Int, Int>>()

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
