package tab

private const val MAX_PATCHES = 90
private const val MAX_LINES = 40
private val whitespaceRuns = Regex("\\s+")

data class FileChanges(val fileName: String, val diffHistory: List<String>)

private data class Source(val id: String, val path: String)

private data class Block(val file: Source, val first: Int, val past: List<String>, val current: List<String>) {
    fun merge(next: Block, whitespaceMode: Boolean): Block? {
        if (file != next.file) return null
        val end = first + current.size
        val replacedEnd = next.first + next.past.size
        val same = first == next.first && end == replacedEnd
        val above = next.past.size == 1 && replacedEnd == first
        val compatible = whitespaceMode && ((next.past.size == 1 && end == next.first) ||
            (next.past.size <= 2 && end == replacedEnd))
        if (!same && !above && !compatible) return null
        // A reopened buffer can have the same URI and different contents.
        for (line in maxOf(first, next.first) until minOf(end, replacedEnd)) {
            if (current[line - first] != next.past[line - next.first]) return null
        }
        val old = next.past.take(maxOf(0, first - next.first)) + past + next.past.takeLast(maxOf(0, replacedEnd - end))
        val updated = current.take(maxOf(0, next.first - first)) + next.current + current.takeLast(maxOf(0, end - replacedEnd))
        return Block(file, minOf(first, next.first), old, updated)
    }
}

// Myers frontier. A path with 40 changed lines cannot fit the native patch format.
private data class Step(val x: Int, val y: Int, val parent: Step?, val insert: Boolean)

private fun shortestPath(old: List<String>, new: List<String>): Step? {
    if (kotlin.math.abs(old.size - new.size) >= MAX_LINES) return null
    val frontier = arrayOfNulls<Step>(2 * MAX_LINES + 1)
    for (depth in 0 until MAX_LINES) {
        for (diagonal in -depth..depth step 2) {
            val i = MAX_LINES + diagonal
            val left = frontier[i - 1]
            val right = frontier[i + 1]
            val insert = diagonal == -depth || (diagonal != depth && left!!.x < right!!.x)
            val prev = if (insert) right else left
            var x = if (prev == null) 0 else prev.x + if (insert) 0 else 1
            var y = x - diagonal
            while (x < old.size && y < new.size && old[x] == new[y]) { x++; y++ }
            val step = Step(x, y, prev, insert)
            if (x == old.size && y == new.size) return step
            frontier[i] = step
        }
    }
    return null
}

private fun patchLine(line: Int, marker: Char, value: String): String {
    val row = "$line$marker|" + value.removeSuffix("\n")
    if (row.length <= 600) return row
    return row.take(if (row[599].isHighSurrogate() && row[600].isLowSurrogate()) 599 else 600)
}

private fun Block.patch(keepWhitespace: Boolean, includeUnchanged: Boolean): String? {
    // A final empty editor line has no token. Other rows retain the LF during comparison.
    val old = if (past.last().isEmpty()) past.dropLast(1) else past
    val new = if (current.last().isEmpty()) current.dropLast(1) else current
    val path = shortestPath(old, new) ?: return null
    val steps = generateSequence(path) { it.parent }.toList().asReversed()
    if (steps.size == 1) return null
    fun List<String>.compact() = joinToString("").replace(whitespaceRuns, "")
    val whitespace = old.compact() == new.compact()
    if (whitespace && !keepWhitespace) return null
    val limit = if (whitespace) 5 else MAX_LINES
    val rows = mutableListOf<String>()
    var lastContent = 0
    for (step in steps) {
        val from = step.parent ?: continue
        val index = if (step.insert) from.y else from.x
        val value = if (step.insert) current[index] else past[index]
        rows.add(patchLine(first + index, if (step.insert) '+' else '-', value))
        if (value.isNotBlank()) lastContent = rows.size
        if (includeUnchanged && step !== path) {
            val start = from.y + if (step.insert) 1 else 0
            if (rows.size + step.y - start >= limit) return null
            for (i in start until step.y) rows.add(patchLine(first + i, ' ', current[i]))
        }
    }
    // Each row has a trailing LF, counted by the server-facing split-line limit.
    val count = if (lastContent == 0) rows.size else lastContent
    if (count >= limit) return null
    return rows.take(count).joinToString("\n", postfix = "\n")
}

class EditHistory {
    private val saved = ArrayDeque<Pair<Source, String>>()
    private var active: Block? = null
    var whitespaceMode = false
    var keepWhitespace = true
    var includeUnchanged = true

    fun forget(id: String) {
        if (active?.file?.id == id) active = null
        saved.removeAll { it.first.id == id }
    }

    /** One-based first line and the complete affected rows, normalized to LF. */
    fun record(file: String, first: Int, before: String, after: String, atEnd: Boolean = false, id: String = file) {
        if (before == after) return
        fun rows(text: String): List<String> {
            val lines = text.split('\n')
            return lines.mapIndexed { i, line -> if (atEnd && i == lines.lastIndex) line else line + "\n" }
        }
        // Skip materializing the rows of a paste that cannot fit even as a pure insertion.
        fun lineCount(text: String): Int {
            var count = if (atEnd && (text.isEmpty() || text.endsWith('\n'))) 0 else 1
            var index = text.indexOf('\n')
            while (index >= 0) {
                count++
                index = text.indexOf('\n', index + 1)
            }
            return count
        }
        val tooMany = kotlin.math.abs(lineCount(before) - lineCount(after)) >= MAX_LINES
        val next = if (tooMany) null else Block(Source(id, file), first, rows(before), rows(after))
        val last = active
        val merged = next?.let { last?.merge(it, whitespaceMode) }
        if (last != null && merged == null) {
            last.patch(false, includeUnchanged)?.let {
                saved.addLast(last.file to it)
                if (saved.size > MAX_PATCHES) saved.removeFirst()
            }
        }
        active = merged ?: next
    }

    fun snapshot(): List<FileChanges> {
        val patches = saved.toMutableList()
        active?.let { block ->
            block.patch(keepWhitespace, includeUnchanged)?.let { patches.add(block.file to it) }
        }
        val groups = mutableListOf<FileChanges>()
        var rows = mutableListOf<String>()
        var previous: Source? = null
        for ((source, patch) in patches.takeLast(MAX_PATCHES)) {
            if (previous != source) {
                previous = source
                rows = mutableListOf()
                groups.add(FileChanges(source.path, rows))
            }
            rows.add(patch)
        }
        return groups
    }
}
