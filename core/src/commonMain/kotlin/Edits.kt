package tab

data class Edit(val start: Int, val end: Int, val text: String)

/** Source ranges are one-based inclusive lines. Output offsets refer to each successive document. */
class EditPlan(private val source: String) {
    private val starts = buildList {
        add(0)
        source.forEachIndexed { i, c -> if (c == '\n') add(i + 1) }
    }
    private val eol = if ("\r\n" in source) "\r\n" else "\n"
    private val queue = mutableListOf<Edit>()
    val edits: List<Edit> get() = queue
    private val used = mutableListOf<IntRange>()
    private val deltas = mutableListOf<Pair<Int, Int>>()

    fun replace(first: Int, last: Int, replacement: String) {
        require(first in 1..last && last <= starts.size)
        require(used.none { it.first <= last && first <= it.last })
        val start = starts[first - 1]
        val end = if (last == starts.size) source.length else starts[last] - eol.length
        val before = source.substring(start, end)
        val after = replacement.replace("\r\n", "\n").replace("\n", eol)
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
