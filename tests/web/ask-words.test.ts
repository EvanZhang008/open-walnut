/**
 * The words he writes in a task's ask are kept by the question they are for (web/src/components/org/thread-box-draft.ts keepAsked,
 * `named`): found again once the task asks it no more, with the question itself. In a browser: tests/e2e/browser/report-question-next.spec.ts.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  class StorageShim {
    #m = new Map<string, string>()
    getItem(k: string) { return this.#m.has(k) ? this.#m.get(k)! : null }
    setItem(k: string, v: string) { this.#m.set(k, String(v)) }
    removeItem(k: string) { this.#m.delete(k) }
    clear() { this.#m.clear() }
    key(i: number) { return [...this.#m.keys()][i] ?? null }
    get length() { return this.#m.size }
  }
  const g = globalThis as unknown as Record<string, unknown>
  Object.defineProperty(g, 'Storage', { value: StorageShim, configurable: true, writable: true })
  Object.defineProperty(g, 'localStorage', { value: new StorageShim(), configurable: true, writable: true })
})
import { askReplyDraftKey, begunFor, draftOfAsked, goneWords, keepAsked } from '../../web/src/components/org/thread-box-draft'
import { clearDraft, draftKeysChanged, onDraftKeys, writeDraft } from '../../web/src/utils/drafts'

const PLACE = 'task-bed', BARK = { id: 'ask-bark', ask: 'Pine bark or oak bark?', question: 'Pine bark or oak bark?' }, DIG = { id: 'ask-dig', ask: 'Dig out the old bed?', question: 'Dig out the old bed?' }
const field = askReplyDraftKey('s1', 'ask:words')
beforeEach(() => localStorage.clear())

describe('the words for a task\'s question', () => {
  it('are found by that question, also where its field has another key, and once it is asked no more', () => {
    writeDraft(field, 'The pine, please')
    keepAsked(PLACE, BARK, field, true)
    expect(draftOfAsked(PLACE, BARK)).toBe(field)
    expect(draftOfAsked(PLACE, DIG)).toBeUndefined()
    expect(goneWords(PLACE, [BARK])).toEqual([])
    expect(goneWords(PLACE, [DIG])).toEqual([field])
    expect(begunFor(field)).toEqual(BARK)
  })
  it('leave no record once the field is empty', () => {
    writeDraft(field, 'The pine, please')
    keepAsked(PLACE, BARK, field, true)
    clearDraft(field)
    keepAsked(PLACE, BARK, field, true)
    expect(goneWords(PLACE, [])).toEqual([])
    expect(begunFor(field)).toBeUndefined()
  })
  it('are written down only where that changes something: the keeper hears its own writes', () => {
    const writes = [vi.spyOn(localStorage, 'setItem'), vi.spyOn(localStorage, 'removeItem')], count = () => writes.reduce((n, w) => n + w.mock.calls.length, 0)
    keepAsked(PLACE, BARK, field, true)
    expect(count(), 'an empty field').toBe(0)
    writeDraft(field, 'The pine, please')
    keepAsked(PLACE, BARK, field, true)
    const once = count()
    keepAsked(PLACE, BARK, field, true)
    expect(count(), 'the same words again').toBe(once)
    for (const w of writes) w.mockRestore()
  })
  it('kept by two places at once, each with its own wording or its own field, settle', () => {
    const other = askReplyDraftKey('s1', 'ask-bark'), reworded = { ...BARK, ask: 'Pine or oak?', question: 'Pine or oak?' }
    let told = 0
    // As in a browser: each write of the store is told to who listens (utils/drafts.ts).
    const writes = (['setItem', 'removeItem'] as const).map((how) => { const does = localStorage[how].bind(localStorage) as (...x: string[]) => void; return vi.spyOn(localStorage, how).mockImplementation((...x: string[]) => { does(...x); draftKeysChanged() }) })
    const keeper = (asked: typeof BARK, draft: string) => onDraftKeys(() => { if (++told < 500) keepAsked(PLACE, asked, draft, true) })
    const off = [keeper(BARK, field), keeper(reworded, field), keeper(BARK, other)]
    writeDraft(field, 'The pine, please')
    writeDraft(other, 'Or the oak')
    draftKeysChanged()
    expect(told, 'the writes end').toBeLessThan(60)
    expect(begunFor(field)).toEqual(BARK)
    expect(draftOfAsked(PLACE, BARK)).toBe(field)
    for (const stop of off) stop()
    for (const w of writes) w.mockRestore()
  })
})
