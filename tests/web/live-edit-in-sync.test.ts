/**
 * A live edit whose buffer came back to the bytes on disk reads Saved (web/src/hooks/useLiveEdit.ts
 * settleInSync). When both sides make the same edit, the pull's merge is exactly the disk's bytes,
 * so live drops the write ("nothing new to write"). The drop must also settle the buffer: otherwise
 * the editor stays dirty with nothing on its way, showing "Saving…" for good and a dirty dot, with
 * the leave-the-page guard armed (file-live-edit-markdown.spec.ts "matching edits on both sides").
 * An undo back to the saved text is the same case.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { settleInSync } from '../../web/src/hooks/useLiveEdit'

const ROOT = path.resolve(import.meta.dirname, '..', '..')

function pane(over: { text?: string | null; editorBase?: string | null; disk?: string | null; hash?: string; dirty?: boolean } = {}) {
  const adopted: Array<[string, string, number]> = []
  const o = {
    getText: () => (over.text === undefined ? 'same-edit é' : over.text),
    getBaseText: () => (over.editorBase === undefined ? 'same-edit é' : over.editorBase),
    baseContentRef: { current: over.disk === undefined ? 'same-edit é' : over.disk },
    lockHashRef: { current: 'hash' in over ? over.hash : 'h1' },
    isDirtyRef: { current: over.dirty ?? true },
    onAdopted: (content: string, hash: string, size: number) => { adopted.push([content, hash, size]) },
  }
  return { o, adopted }
}

describe('a buffer that is the bytes on disk is clean', () => {
  it('settles a dirty buffer equal to disk and to the editor\'s base, with the lock and the byte size', () => {
    const { o, adopted } = pane()
    expect(settleInSync(o)).toBe(true)
    expect(adopted).toEqual([['same-edit é', 'h1', 12]])
  })

  it('leaves anything that is not exactly that alone', () => {
    for (const over of [{ text: 'typed more' }, { disk: 'other bytes' }, { editorBase: 'older base' }, { dirty: false }, { text: null }, { hash: undefined }]) {
      const { o, adopted } = pane(over)
      expect(settleInSync(o), JSON.stringify(over)).toBe(false)
      expect(adopted).toEqual([])
    }
  })

  it('both places that drop a write with nothing to write settle the buffer', () => {
    const src = fs.readFileSync(path.join(ROOT, 'web/src/hooks/useLiveEdit.ts'), 'utf8')
    // flush: the record is the bytes last read or written.
    const flushDrop = /baseContentRef\.current === rec\.text\) \{[\s\S]*?return;\n\s*\}/.exec(src)?.[0] ?? ''
    expect(flushDrop, 'flush\'s nothing-new drop').toContain('settleInSync(')
    // writeOnce: the plan found the buffer already on disk.
    const planDrop = /if \(plan\.action === 'skip'\) \{[\s\S]*?return;\n\s*\}/.exec(src)?.[0] ?? ''
    expect(planDrop, 'writeOnce\'s skip').toContain("plan.reason === 'nothing-to-write'")
    expect(planDrop).toContain('settleInSync(')
  })
})
