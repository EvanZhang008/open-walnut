/**
 * What the words in a card's one field were begun for lives as long as those words, whatever drawing of the card they
 * stand in (web/src/components/org/card-field-lock.ts useFieldLock, both kinds of card). A send that is taken ends its own
 * words only: not the ones he typed in the card drawn anew, nor in a second copy of it. A send that failed brings its own
 * back, and joined with others they are his answer when a part of them is. The hook on two drawings, with the real drafts store.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'

// Drafts wait in localStorage: a store of its own here (this DOM gives none).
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
vi.mock('@/api/client', async (orig) => ({ ...(await orig<object>()), apiGet: vi.fn(async () => ({ drafts: {} })), apiPut: vi.fn(async () => ({})) }))
import { parseHTML } from 'linkedom'
import { createElement as h, act, Fragment } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'
import type { FieldLock, OpenDecision } from '../../web/src/components/org/card-field-target'

const { useFieldLock, joinedWords } = await import('../../web/src/components/org/card-field-lock')
const { rawLocalStorage, wrapLocalStorageWrites } = await import('../../web/src/utils/ui-prefs-sync')
const { initDraftSync, markDraftSent, readDraftJson, settleSentDraft, shownDraft, unmarkDraftSent, writeDraft, writeDraftJson } = await import('../../web/src/utils/drafts')
const { cardDraftKey, cardTargetKey } = await import('../../web/src/components/org/thread-box-draft')
const { begunWith } = await import('../../web/src/components/org/words-begun')

const ID = 'th-0c0000000000', DRAFT = cardDraftKey(ID)
const Q1: OpenDecision = { id: 'own', ask: 'Net the row now?', question: 'Net the row now?' }
const Q2: OpenDecision = { id: 'own', ask: 'Sell the pears?', question: 'Sell the pears?' }
const answers = (q: OpenDecision): FieldLock => ({ to: 'decision', ...q }), REPLY: FieldLock = { to: 'reply' }
const box = (key: string) => ({ key, ack: { id: key, at: '2026-12-01T10:00:00.000Z' } })
const stored = () => readDraftJson<FieldLock>(cardTargetKey(ID)) ?? null

const at = new Map<string, ReturnType<typeof useFieldLock>>()
function Field({ name, open, newest }: { name: string; open: OpenDecision | null; newest: string }) {
  at.set(name, useFieldLock(ID, open, () => ({ box: box(newest) }), REPLY))
  return null
}
let root: { render: (n: unknown) => void; unmount: () => void }
const draw = (names: string[], open: OpenDecision | null, newest = 'a') => act(async () => { root.render(h(Fragment, null, ...names.map((name) => h(Field, { key: name, name, open, newest })))) })
const typed = (name: string, value: string) => act(async () => { writeDraft(DRAFT, value); at.get(name)!.onWords(value) })
const out: Array<() => Promise<void>> = []
/** A send from that drawing's field, as the composer marks and settles it (ChatInput.tsx), settled by what it hands back. */
const send = async (name: string) => {
  let settle!: (ok: boolean) => void, over = false
  const text = shownDraft(DRAFT), mark = markDraftSent(DRAFT, text)
  await act(async () => { void at.get(name)!.send(() => new Promise((done) => { settle = done })); at.get(name)!.onWords('') })
  const end = async (ok: boolean) => { if (over) return; over = true; await act(async () => { settle(ok); await new Promise((done) => { setTimeout(done, 1) }); if (ok) settleSentDraft(DRAFT, text, mark); else unmarkDraftSent(DRAFT, mark) }) }
  out.push(() => end(true))
  return end
}

beforeAll(async () => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>'), g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window; g.document = dom.document; (dom.window as unknown as Record<string, unknown>).localStorage = g.localStorage; g.IS_REACT_ACT_ENVIRONMENT = true
  // As the console boots: every write of this window reaches the boxes of its key.
  wrapLocalStorageWrites(); await initDraftSync()
})
beforeEach(() => { at.clear(); root = createRoot(document.createElement('div')) })
afterEach(async () => { for (const end of out.splice(0)) await end(); await act(async () => { root.unmount(); await new Promise((done) => { setTimeout(done, 1) }) }); localStorage.clear() })

describe('the lock of the words in a card\'s one field', () => {
  it('a send from the card as drawn before is taken: the words he typed in the card drawn anew keep what they were begun for', async () => {
    await draw(['before'], Q1)
    await typed('before', 'Net it')
    const settle = await send('before')
    await draw(['anew'], null, 'a')
    await typed('anew', 'And the ladder?')
    expect(at.get('anew')!.lock).toEqual(REPLY)
    await settle(true)
    expect(stored(), 'kept beside the draft').toEqual(REPLY)
    expect(begunWith(DRAFT)?.key, 'and what he had before him').toBe('a')
    await draw(['anew'], Q2, 'b')
    expect(at.get('anew')!.at(), 'a question that came after them is not theirs').toEqual(REPLY)
  })
  it('drawn nowhere as it fails, then drawn: his words wait there as the answer they were; emptied elsewhere first, the next ones are new', async () => {
    await draw(['card'], Q1)
    await typed('card', 'Net it')
    const settle = await send('card')
    await draw([], null)
    await settle(false)
    await draw(['card'], Q1)
    expect(at.get('card')!.lock).toEqual(answers(Q1))
    await draw([], null)
    await act(async () => { await new Promise((done) => { setTimeout(done, 1) }); writeDraft(DRAFT, '') })
    await draw(['card'], null)
    expect([at.get('card')!.lock, stored()]).toEqual([null, null])
    await typed('card', 'And the ladder?')
    expect(at.get('card')!.at()).toEqual(REPLY)
  })
  it('two copies of the card open: a send from one, taken, takes nothing from words typed in the other', async () => {
    await draw(['one', 'two'], Q1)
    await typed('one', 'Net it')
    const settle = await send('one')
    await typed('two', 'And the ladder?')
    await settle(true)
    expect(stored()).toEqual(REPLY)
    await draw(['one', 'two'], Q2)
    expect(at.get('two')!.at()).toEqual(REPLY)
  })
  for (const order of ['the answer first', 'the line first'] as const) {
    it(`an answer and a line after it both fail, ${order}: the words back in the field are his answer`, async () => {
      await draw(['card'], Q1)
      await typed('card', 'Net it')
      const answer = await send('card')
      await typed('card', 'Mind the ladder')
      const line = await send('card')
      const [first, last] = order === 'the answer first' ? [answer, line] : [line, answer]
      await first(false); await typed('card', 'one of them')
      await last(false); await typed('card', 'both of them')
      expect(at.get('card')!.at()).toEqual(answers(Q1))
      expect(stored()).toEqual(answers(Q1))
    })
  }
  it('his answer fails while he types on: joined, they are his answer', async () => {
    await draw(['card'], Q1)
    await typed('card', 'Net it')
    const settle = await send('card')
    await typed('card', 'Mind the ladder')
    expect(at.get('card')!.at()).toEqual(REPLY)
    await settle(false)
    expect(at.get('card')!.at()).toEqual(answers(Q1))
  })
  it('joined words do not depend on which came back first', () => {
    const w = (lock: FieldLock, n: number) => ({ lock, n })
    const all = [w(REPLY, 1), w(REPLY, 2), w(answers(Q1), 3), w(answers(Q2), 4)]
    for (const open of [null, Q1, Q2]) for (const a of all) for (const b of all) expect(joinedWords(a, b, open)).toEqual(joinedWords(b, a, open))
    expect(joinedWords(w(REPLY, 1), w(answers(Q1), 3), Q1).lock).toEqual(answers(Q1))
    expect(joinedWords(w(answers(Q1), 1), w(answers(Q2), 3), Q2).lock).toEqual(answers(Q2))
  })
  it('emptied, the field is free again; taken with nothing typed on, nothing of it stays stored', async () => {
    await draw(['card'], Q1)
    await typed('card', 'Net'); await typed('card', '')
    expect(stored()).toBeNull()
    await draw(['card'], Q2)
    await typed('card', 'Sell them')
    expect(at.get('card')!.at()).toEqual(answers(Q2))
    await (await send('card'))(true)
    expect([stored(), begunWith(DRAFT)]).toEqual([null, null])
  })
  it('a lock another window wrote is followed; taken away there, words here keep theirs', async () => {
    await draw(['card'], Q1)
    await typed('card', 'Net it')
    await act(async () => { writeDraftJson(cardTargetKey(ID), REPLY) })
    expect(at.get('card')!.lock).toEqual(REPLY)
    await act(async () => { writeDraft(cardTargetKey(ID), '') })
    expect(stored()).toEqual(REPLY)
  })
  it('both kinds of card take it from the one hook, and neither keeps a lock by hand', () => {
    for (const f of ['thread-card-field.tsx', 'PoppedThreadCard.tsx']) {
      const src = fs.readFileSync(`web/src/components/org/${f}`, 'utf8')
      expect(src, f).toMatch(/useFieldLock\(t\.id, /)
      expect(src, f).not.toMatch(/\b(noteBegun|forgetBegun|parsedLock|readDraftJson)\(/)
    }
  })
})
