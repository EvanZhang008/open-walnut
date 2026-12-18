/**
 * Exact-string edits of a stored text, in order, all or none: the one rule behind every write that
 * changes part of a long text without sending it whole (board_edit's html, trigger_update's prompt).
 *
 * 2026-12-18: a session that read a trigger's 6,500 character prompt got it back shortened (the
 * read fits an agent's answer cap) and could not add one sentence to it: the whole-text write
 * refuses a shortened text, so the rest is not deleted. An edit names only the words it changes.
 * Pure: no node imports.
 */

export interface TextEdit { old: string; new: string }

/** Why edit `index` was not applied: not `{old,new}` strings, an empty `old`, or one that occurs 0 or `count` (> 1) times. */
export class TextEditError extends Error {
  constructor(readonly reason: 'shape' | 'empty' | 'not_found' | 'not_unique', readonly index: number, readonly count = 0) {
    super(reason === 'shape' ? `edit ${index}: not { old: string, new: string }`
      : reason === 'empty' ? `edit ${index}: old is empty`
      : reason === 'not_found' ? `edit ${index}: old is not in the text`
        : `edit ${index}: old occurs ${count} times`)
    this.name = 'TextEditError'
  }
}

/** Occurrences of `needle` in `hay`, overlapping ones included (any of them makes the anchor ambiguous). */
export function countOccurrences(hay: string, needle: string): { count: number; first: number } {
  let count = 0
  let first = -1
  for (let at = hay.indexOf(needle); at !== -1; at = hay.indexOf(needle, at + 1)) {
    if (first === -1) first = at
    count += 1
  }
  return { count, first }
}

/**
 * Apply `edits` in order, each against the result of the previous one. Every `old` must occur
 * exactly once at its turn; the first that does not throws a TextEditError, so a caller that
 * discards the throw keeps the original text. `onSplice` hears each replacement as it is made
 * (offset, old length, new length, the edit, the text before it).
 */
export function applyTextEdits(
  text: string,
  edits: readonly TextEdit[],
  onSplice?: (at: number, removed: number, inserted: number, edit: TextEdit, before: string) => void,
): string {
  let out = text
  edits.forEach((edit, index) => {
    // Checked at its turn: an earlier edit's failure is the one a caller hears first.
    if (!edit || typeof edit !== 'object' || typeof edit.old !== 'string' || typeof edit.new !== 'string') throw new TextEditError('shape', index)
    if (edit.old === '') throw new TextEditError('empty', index)
    const { count, first } = countOccurrences(out, edit.old)
    if (count === 0) throw new TextEditError('not_found', index)
    if (count > 1) throw new TextEditError('not_unique', index, count)
    // Slice, never String.replace: `$&` / `$1` in the new text must stay literal.
    const before = out
    out = out.slice(0, first) + edit.new + out.slice(first + edit.old.length)
    onSplice?.(first, edit.old.length, edit.new.length, edit, before)
  })
  return out
}

/** `text` with `more` added at its end, on a line of its own. */
export function appendText(text: string, more: string): string {
  if (!text) return more
  return /\n$/.test(text) ? `${text}${more}` : `${text}\n${more}`
}
