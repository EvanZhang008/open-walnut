/**
 * The words of an edit of a waiting message are never lost (web/src/hooks/useQueuedEditRescue.ts): one that did not
 * reach the server opens its editor again or goes to the message box, and a draft the server counts always has an editor.
 */
import { beforeEach, describe, expect, it } from 'vitest'

class Store {
  private m = new Map<string, string>()
  get length() { return this.m.size }
  key(i: number) { return [...this.m.keys()][i] ?? null }
  getItem(k: string) { return this.m.get(k) ?? null }
  setItem(k: string, v: string) { this.m.set(k, String(v)) }
  removeItem(k: string) { this.m.delete(k) }
  clear() { this.m.clear() }
}
Object.defineProperty(globalThis, 'localStorage', { value: new Store(), configurable: true, writable: true })

import { queuedChangeResult } from '@/components/sessions/queued-change-words'
import { editKept, editToOpenAgain, keepUnsavedEdit } from '@/hooks/useQueuedEditRescue'
import { draftHash, draftKey, draftKeysWith, readDraft, sessionDraftKey, writeDraft } from '@/utils/drafts'

const OLD = 'Name a boat.', NEW = 'Name a boat, and paint it green.'
const edits = (id: string) => draftKeysWith(draftKey('queued-edit', id)).map(readDraft)

describe('an edit of a waiting message that did not apply', () => {
  beforeEach(() => localStorage.clear())

  it('goes to its editor while the message waits, and to the message box once it went out', () => {
    expect(queuedChangeResult('edit', undefined, 'no connection').keepEdit).toBe('editor')
    expect(queuedChangeResult('edit', { ok: false, outcome: 'taken' }).keepEdit).toBe('box')
    expect(queuedChangeResult('edit', { ok: true }).keepEdit).toBeUndefined()
    // The user's own words are not a browser's to change, nor to hold.
    expect(queuedChangeResult('edit', { ok: false, outcome: 'kept' }).keepEdit).toBeUndefined()

    keepUnsavedEdit('s1', 'qm-1', OLD, NEW, true)
    expect([editToOpenAgain('qm-1'), editToOpenAgain('qm-1'), editKept('qm-1', OLD)]).toEqual([true, false, true])
    keepUnsavedEdit('s1', 'qm-2', OLD, NEW, false)
    expect([editToOpenAgain('qm-2'), edits('qm-2'), readDraft(sessionDraftKey('s1'))]).toEqual([false, [], NEW])
  })

  it('opens nothing when the save had applied after all', () => {
    keepUnsavedEdit('s1', 'qm-1', OLD, NEW, true)
    expect([editKept('qm-1', NEW), edits('qm-1')]).toEqual([false, []])
  })

  it('typed over words another window has changed since, it opens on the message as it is now', () => {
    writeDraft(draftKey('queued-edit', 'qm-1', draftHash(OLD)), NEW)
    expect([editKept('qm-1', 'Name a ship.'), readDraft(draftKey('queued-edit', 'qm-1', draftHash('Name a ship.')))]).toEqual([true, NEW])
    expect(edits('qm-1')).toEqual([NEW])
  })
})
