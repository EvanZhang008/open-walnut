import { describe, expect, it } from 'vitest'
import { textFromOps } from '../../src/core/session-changes-unread.js'
import type { FileOp } from '../../src/providers/session-changes-core.js'

const edit = (oldString: string, newString: string, more: Partial<{ replaceAll: boolean; failed: boolean }> = {}): FileOp => ({ kind: 'edit', oldString, newString, replaceAll: false, ...more })
const write = (content: string, original?: string): FileOp => ({ kind: 'write', content, ...(original !== undefined ? { original } : {}) })

describe('a file that cannot be read, from what the session did to it', () => {
  it('only edited: the passages, an edit of an earlier one folded into it', () => {
    expect(textFromOps([edit('a', 'b'), edit('x', ''), edit('b', 'c')])).toEqual({ before: 'a\nx', after: 'c\n' })
  })
  it('written: its text with the later edits, against what it replaced', () => {
    expect(textFromOps([write('one one', 'old'), edit('one', '$&2', { replaceAll: true }), edit('gone', 'never')])).toEqual({ before: 'old', after: '$&2 $&2' })
    expect(textFromOps([edit('a', 'b'), write('new')])).toEqual({ before: 'a', after: 'new' })
    expect(textFromOps([write('new')])).toEqual({ before: '', after: 'new' })
    expect(textFromOps([write('v1', 'v0'), write('v2', 'v1')])).toEqual({ before: 'v0', after: 'v2' })
  })
  it('nothing to say: a failed edit, a shell rewrite, a delete, a change taken back', () => {
    for (const ops of [[edit('a', 'b', { failed: true })], [{ kind: 'modify' }], [write('x'), { kind: 'delete' }], [write('x', 'x')]] as FileOp[][]) expect(textFromOps(ops)).toBeNull()
  })
})
