/**
 * What a session's own record says of a file that cannot be read (the checkout went with its pod, or
 * its host did not answer), for the Changes page: the last text it wrote with the later edits made
 * to it, or, when it only edited the file, the passages it changed. Without it such a file is listed
 * with an empty diff. Best effort, and marked so (`partial`): what else was in the file is not known.
 */
import type { FileOp } from '../providers/session-changes-core.js'

export function textFromOps(ops: readonly FileOp[]): { before: string; after: string } | null {
  let before = ''
  let after = ''
  let whole = false // `after` is the file's whole text, not passages of it
  for (const op of ops) {
    if (op.kind === 'delete') return null
    if (op.kind === 'write' && !op.failed) {
      if (!whole) before = op.original ?? before
      after = op.content
      whole = true
    } else if (op.kind === 'edit' && !op.failed) {
      if (op.oldString && after.includes(op.oldString)) {
        // Functions, so `$&` in the text is only text.
        after = op.replaceAll ? after.replaceAll(op.oldString, () => op.newString) : after.replace(op.oldString, () => op.newString)
      } else if (!whole) {
        const apart = before || after ? '\n' : ''
        before += apart + op.oldString
        after += apart + op.newString
      }
    }
  }
  return before === after ? null : { before, after }
}
