package tab

/** A cache hit must recreate the same text so subsequent edit offsets remain valid. */
fun residualEdit(edit: Edit, anchor: Int, inserted: String, caret: Int): Edit? {
    val split = caret - anchor
    if (edit.start != anchor || split !in 0..inserted.length || edit.text.length <= inserted.length) return null
    val right = inserted.substring(split)
    if (right.isNotEmpty() && edit.start != edit.end) return null
    if (!edit.text.startsWith(inserted.take(split)) || !edit.text.endsWith(right)) return null
    return Edit(caret, caret + (edit.end - edit.start), edit.text.substring(split, edit.text.length - right.length))
}
