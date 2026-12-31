/**
 * An answer he took back stands in the session's message box; once he answers the same thing elsewhere those words leave the
 * draft they came back to, and nothing else does (web/src/hooks/useGivenBack.ts, web/src/utils/drafts.ts takeFromDraft).
 *
 * The real hook, ChatInput, draft store and localStorage write mirror, mounted by react-dom on a linkedom document; the network
 * and the socket are stubbed, so a test says when he answered.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import { parseHTML } from 'linkedom'

const shim = vi.hoisted(() => {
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
  const storage = new StorageShim()
  Object.defineProperty(g, 'localStorage', { value: storage, configurable: true, writable: true })
  return { storage: storage as unknown as Storage }
})

const server = vi.hoisted(() => ({ answered: false, asks: [] as Array<{ to: string; since: string }>, on: new Map<string, Set<(d: unknown) => void>>() }))
vi.mock('@/api/client', () => ({
  apiGet: vi.fn(async (path: string, query: { to: string; since: string }) => {
    if (!path.endsWith('/answered-since')) return { drafts: {} }
    server.asks.push(query)
    return { answered: server.answered }
  }),
  apiPut: vi.fn(async () => ({})),
  apiPost: vi.fn(async () => ({})),
}))
vi.mock('@/api/ws', () => ({
  wsClient: new Proxy({}, { get: (_t, prop) => (prop === 'state' ? 'connected' : () => () => {}) }),
}))
vi.mock('../../web/src/hooks/useWebSocket', async (original) => {
  const { useEffect, useRef } = await import('../../web/node_modules/react/index.js')
  return {
    ...await original<object>(),
    useEvent: (name: string, cb: (d: unknown) => void) => {
      const live = useRef(cb)
      live.current = cb
      useEffect(() => {
        const hears = (d: unknown) => live.current(d)
        const all = server.on.get(name) ?? new Set()
        server.on.set(name, all.add(hears))
        return () => { all.delete(hears) }
      }, [name])
    },
  }
})
vi.mock('../../web/src/components/common/MicButton', () => ({ MicButton: () => null }))
vi.mock('../../web/src/components/chat/MentionPalette', () => ({ MentionPalette: () => null }))
vi.mock('../../web/src/components/chat/FileMentionPopup', () => ({ FileMentionPopup: () => null }))
vi.mock('../../web/src/components/chat/CommandPalette', () => ({ CommandPalette: () => null }))
vi.mock('@/commands/index', () => ({ searchCommands: () => [], getCommand: () => undefined }))
vi.mock('@/hooks/useChat', () => ({ MAX_QUEUE_SIZE: 10 }))

import { createElement, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'
import { ChatInput } from '../../web/src/components/chat/ChatInput'
import { useGivenBack } from '../../web/src/hooks/useGivenBack'
import { KEPT_ATTACHMENTS_PREFIX } from '../../web/src/utils/kept-attachments-key'
import { initDraftSync, readDraft, withoutWords, writeDraft } from '../../web/src/utils/drafts'
import { wrapLocalStorageWrites } from '../../web/src/utils/ui-prefs-sync'
import { composerHarness } from './helpers/composer-box'

let doc: Document
beforeAll(async () => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.IS_REACT_ACT_ENVIRONMENT = true
  doc = dom.document as unknown as Document
  ;(dom.window as unknown as Record<string, unknown>).localStorage = shim.storage
  const home = { pathname: '/', search: '', href: 'http://localhost/' }
  try { Object.defineProperty(dom.window, 'location', { configurable: true, value: home }) } catch { (dom.window as unknown as Record<string, unknown>).location = home }
  wrapLocalStorageWrites()
  await initDraftSync()
})
beforeEach(() => {
  shim.storage.clear()
  server.answered = false
  server.asks.length = 0
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('requestAnimationFrame', () => 0)
  vi.stubGlobal('cancelAnimationFrame', () => {})
  vi.stubGlobal('getComputedStyle', () => ({ maxHeight: 'none' }))
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

type Props = Parameters<typeof ChatInput>[0]
const { box, focusOn, advanceClock } = composerHarness<Props>(() => ({ doc, createElement, act, createRoot, ChatInput }))

const SID = 's-garden'
const MAIN = `draft:session:${SID}`
const PAGE = `${MAIN}:q-head-1`
const WORDS = 'The north bed'
const TO = { kind: 'ask', task: 't-garden', id: 'ask-garden01' }

/** The session's panel, as far as the hook goes. */
async function panel() {
  let note!: ReturnType<typeof useGivenBack>
  const el = doc.createElement('div'), root = createRoot(el as unknown as Element)
  const Panel = () => { note = useGivenBack(SID); return null }
  await act(async () => { root.render(createElement(Panel)) })
  return { note: (key: string, text: string, row = 'qm-1', files: string[] = []) => note(key, [{ row, text, files }]), close: () => act(async () => { root.unmount() }) }
}
const fires = async (name: string, d: unknown = {}): Promise<void> => {
  await act(async () => { for (const hears of server.on.get(name) ?? []) hears(d) })
  await advanceClock(600)
}
const says = (row = 'qm-1') => fires('session:answer-given-back', { row, to: [TO], at: new Date().toISOString() })
const picture = (id: string) => ({ id, kind: 'image', name: `${id}.png`, size: 1, mediaType: 'image/png', status: 'done', sent: 1, image: { data: '', mediaType: 'image/png', name: `${id}.png`, url: `/api/images/${id}.png` } }) as never
/** Time enough for a box to have written what came back into it. */
const later = () => advanceClock(6_000)

describe('withoutWords: the paragraph given back, exactly so', () => {
  it('goes wherever it stands, and nothing else does', () => {
    expect(withoutWords(WORDS, WORDS)).toBe('')
    expect(withoutWords(`\n ${WORDS} \n`, WORDS)).toBe('')
    expect(withoutWords(`${WORDS}\n\nand oil the hinge`, WORDS)).toBe('and oil the hinge')
    expect(withoutWords(`oil the hinge\n\n${WORDS}`, WORDS)).toBe('oil the hinge')
    expect(withoutWords(`one\n\n${WORDS}\n\ntwo`, WORDS)).toBe('one\n\ntwo')
    expect(withoutWords(`one\n\n${WORDS}\n\nIt is dry\n\ntwo`, `${WORDS}\n\nIt is dry`)).toBe('one\n\ntwo')
    // Two answers given back alike: one goes.
    expect(withoutWords('Yes\n\nYes', 'Yes')).toBe('Yes')
  })
  it('stays once he made it his own: words he went on from, and a sentence that only holds them', () => {
    for (const typed of [`${WORDS}, and dig it today`, `Not ${WORDS}`, `${WORDS}\nand the hinge`, `${WORDS}ding`, 'something else', '']) expect(withoutWords(typed, WORDS), typed).toBe(typed)
    expect(withoutWords('typed', '  ')).toBe('typed')
  })
})

describe('words he took back, once he answers the same thing elsewhere', () => {
  it('leave the box he is in, focused, and what he typed beside them stays; until then they stay too', async () => {
    const p = await panel(), b = box()
    await b.mount({ draftKey: MAIN })
    await b.type(`${WORDS}\n\nAnd oil the hinge.`)
    focusOn(b.textarea())
    p.note(MAIN, WORDS)
    await says()
    await later()
    await fires('task:updated')
    expect([b.text(), server.asks.length > 0]).toEqual([`${WORDS}\n\nAnd oil the hinge.`, true])
    server.answered = true
    await fires('org-threads:changed')
    expect([b.text(), readDraft(MAIN)]).toEqual(['And oil the hinge.', 'And oil the hinge.'])
    // Told once: nothing is asked again.
    const asked = server.asks.length
    await fires('task:updated')
    expect(server.asks).toHaveLength(asked)
    await b.unmount(); await p.close()
  })
  it.each([['told before its words come back', true], ['told after', false]])('what they had answered may be %s', async (_when, before) => {
    const p = await panel()
    writeDraft(MAIN, WORDS)
    if (before) await says()
    p.note(MAIN, WORDS)
    if (!before) await says()
    server.answered = true
    await fires('human-inbox:answered')
    expect([readDraft(MAIN), JSON.parse(server.asks[0]!.to)]).toEqual(['', TO])
    await p.close()
  })
  it('leave a question page\'s own draft, and the main box keeps its words', async () => {
    const p = await panel()
    writeDraft(MAIN, WORDS)
    writeDraft(PAGE, WORDS)
    p.note(PAGE, WORDS)
    await says()
    await later()
    server.answered = true
    await fires('task:updated')
    expect([readDraft(PAGE), readDraft(MAIN)]).toEqual(['', WORDS])
    await p.close()
  })
  it('leave the draft they came back to when he has gone on to another page of the session', async () => {
    const p = await panel(), b = box()
    writeDraft(MAIN, WORDS)
    p.note(MAIN, WORDS)
    await says()
    await later()
    await b.mount({ draftKey: PAGE })
    await b.type('What of the hinge?')
    await advanceClock(400)
    server.answered = true
    await fires('task:updated')
    expect([readDraft(MAIN), b.text()]).toEqual(['', 'What of the hinge?'])
    await b.unmount(); await p.close()
  })
  it('leave a focused box even when another page of his took them out of the store first', async () => {
    const p = await panel(), b = box()
    await b.mount({ draftKey: MAIN })
    await b.type(WORDS)
    focusOn(b.textarea())
    p.note(MAIN, WORDS)
    await says()
    await later()
    // As another window's writes land here: the store changed, a box with the caret in it did not.
    shim.storage.removeItem(MAIN)
    shim.storage.removeItem(`given-back:${SID}`)
    expect(b.text()).toBe(WORDS)
    server.answered = true
    await fires('task:updated')
    expect(b.text()).toBe('')
    await b.unmount(); await p.close()
  })
  it('two windows on the session, both with the caret in the box: what he typed in the other one stays', async () => {
    const p = await panel(), b = box()
    await b.mount({ draftKey: MAIN })
    await b.type(WORDS)
    focusOn(b.textarea())
    p.note(MAIN, WORDS)
    await says()
    await later()
    // Typed in the other window and stored there: this box, with the caret in it, does not follow.
    shim.storage.setItem(MAIN, `The soil is dry.\n\n${WORDS}\n\nAnd oil the hinge.`)
    expect(b.text()).toBe(WORDS)
    server.answered = true
    await fires('task:updated')
    await later()
    expect([readDraft(MAIN), b.text()]).toEqual(['The soil is dry.\n\nAnd oil the hinge.', 'The soil is dry.\n\nAnd oil the hinge.'])
    await b.unmount(); await p.close()
  })
  it.each([['this page first', false], ['the other page first', true]])('he typed in two windows, the other one last: each keeps its own words when he answers, %s', async (_which, other) => {
    const p = await panel(), b = box()
    await b.mount({ draftKey: MAIN })
    await b.type(`${WORDS}\n\nAnd oil the hinge.`)
    focusOn(b.textarea())
    p.note(MAIN, WORDS)
    await says()
    await later()
    shim.storage.setItem(MAIN, `${WORDS}\n\nThe soil is dry, by the way.`)
    // He presses a choice on the card: the caret is out of the box.
    focusOn(doc.body)
    if (other) shim.storage.setItem(MAIN, 'The soil is dry, by the way.')
    server.answered = true
    await fires('task:updated')
    await later()
    expect([b.text(), readDraft(MAIN)]).toEqual(['And oil the hinge.', 'The soil is dry, by the way.'])
    await b.unmount(); await p.close()
  })
  it('another window changed them: this box, with the caret in it, lets go of the old ones and shows the draft', async () => {
    const p = await panel(), b = box()
    await b.mount({ draftKey: MAIN })
    await b.type(WORDS)
    focusOn(b.textarea())
    p.note(MAIN, WORDS)
    await says()
    await later()
    shim.storage.setItem(MAIN, `${WORDS}, by the wall`)
    await fires('task:updated')
    expect(b.text()).toBe(WORDS)
    server.answered = true
    await fires('task:updated')
    await later()
    expect([readDraft(MAIN), b.text()]).toEqual([`${WORDS}, by the wall`, `${WORDS}, by the wall`])
    await b.unmount(); await p.close()
  })
  it.each([
    ['go with them', WORDS, ['mine']],
    ['stay beside words he changed', `${WORDS}, by the wall`, ['came', 'mine']],
    ['stay beside words of his own only', 'And oil the hinge.', ['came', 'mine']],
  ])('the pictures that came back with them %s', async (_what, typed, stay) => {
    shim.storage.setItem(MAIN, WORDS)
    shim.storage.setItem(KEPT_ATTACHMENTS_PREFIX + MAIN, JSON.stringify([picture('came'), picture('mine')]))
    const p = await panel(), b = box()
    await b.mount({ draftKey: MAIN })
    p.note(MAIN, WORDS, 'qm-1', ['came'])
    await says()
    await b.type(typed)
    await advanceClock(400)
    server.answered = true
    await fires('task:updated')
    expect((JSON.parse(shim.storage.getItem(KEPT_ATTACHMENTS_PREFIX + MAIN) ?? '[]') as Array<{ id: string }>).map((a) => a.id)).toEqual(stay)
    await b.unmount(); await p.close()
  })
  it('a page loaded again knows them still', async () => {
    const p = await panel()
    writeDraft(MAIN, WORDS)
    p.note(MAIN, WORDS)
    await says()
    await p.close()
    server.answered = true
    const again = await panel()
    await advanceClock(600)
    expect(readDraft(MAIN)).toBe('')
    await again.close()
  })
  it('in two drafts of the session, two pages open at the Stop: they leave both, a page loaded again included', async () => {
    const p = await panel(), popped = await panel()
    writeDraft(MAIN, WORDS)
    writeDraft(PAGE, WORDS)
    p.note(MAIN, WORDS)
    popped.note(PAGE, WORDS)
    await says()
    await p.close(); await popped.close()
    server.answered = true
    const again = await panel()
    await advanceClock(600)
    expect([readDraft(MAIN), readDraft(PAGE)]).toEqual(['', ''])
    await again.close()
  })
  it('changed by him, or sent, they are his own: never asked about again', async () => {
    const p = await panel()
    writeDraft(MAIN, `${WORDS}, and dig it today`)
    p.note(MAIN, WORDS)
    await says()
    await later()
    await fires('task:updated')
    const asked = server.asks.length
    server.answered = true
    await fires('task:updated')
    expect([readDraft(MAIN), server.asks.length]).toEqual([`${WORDS}, and dig it today`, asked])
    await p.close()
  })
  it('a line that had answered nothing by name is asked about never, and stays', async () => {
    const p = await panel()
    writeDraft(MAIN, WORDS)
    p.note(MAIN, WORDS)
    server.answered = true
    await later()
    await fires('task:updated')
    expect([readDraft(MAIN), server.asks]).toEqual([WORDS, []])
    await p.close()
  })
})
