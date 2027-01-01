/**
 * The words of an edit of a waiting message are never lost (web/src/hooks/useQueuedEditRescue.ts): one that did not
 * reach the server opens its editor again or goes to the message box, and a draft the server counts always has an editor.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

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
import { editKept, editToOpenAgain, keepUnsavedEdit, rescueQueuedEdits, saveAgainOnceBack } from '@/hooks/useQueuedEditRescue'
import { wsClient } from '@/api/ws'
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

  it('whose answer was lost is asked again once the connection is back, and not offered a second time when it had applied', async () => {
    const listeners = new Set<() => void>()
    vi.spyOn(wsClient, 'onEvent').mockImplementation(((_n: string, cb: () => void) => { listeners.add(cb) }) as never)
    vi.spyOn(wsClient, 'offEvent').mockImplementation(((_n: string, cb: () => void) => { listeners.delete(cb) }) as never)
    const back = async () => { for (const cb of [...listeners]) cb(); await new Promise((r) => setTimeout(r, 0)) }
    keepUnsavedEdit('s1', 'qm-1', OLD, NEW, true)
    const answers: unknown[] = [], save = vi.fn().mockRejectedValueOnce(new Error('closed')).mockResolvedValue({ ok: true })
    saveAgainOnceBack('qm-1', OLD, NEW, save, (a) => answers.push(a))
    // It went out meanwhile: in which words is the answer's to say.
    rescueQueuedEdits('s1', ['qm-1'])
    expect(readDraft(sessionDraftKey('s1'))).toBe('')
    await back()
    expect([answers, edits('qm-1')]).toEqual([[], [NEW]])
    await back()
    expect([answers, edits('qm-1'), save.mock.calls.length, listeners.size]).toEqual([[{ ok: true }], [], 2, 0])
    // The person wrote on in the editor meanwhile: their later words wait for their own Save.
    keepUnsavedEdit('s1', 'qm-2', OLD, NEW, true)
    saveAgainOnceBack('qm-2', OLD, NEW, save, (a) => answers.push(a))
    writeDraft(draftKey('queued-edit', 'qm-2', draftHash(OLD)), `${NEW} Twice.`)
    await back()
    expect([answers.length, edits('qm-2')]).toEqual([1, [`${NEW} Twice.`]])
  })
})
