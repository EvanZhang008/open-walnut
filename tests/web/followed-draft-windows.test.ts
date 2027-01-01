/**
 * Words typed while a switch runs go along whole, whoever else follows the switch (web/src/utils/followed-draft.ts).
 *
 * 2027-01-01: a task open in two windows lost up to 500 characters of a switch. The window nobody typed in followed at
 * once and moved the draft as it was last stored; the one being typed in follows when the typing lets the page change,
 * up to half a minute later, found a draft under the new session's key, took it for that session's own, and left all
 * that had been typed since under the old one. At the next switch back those words came up in front of others.
 *
 * Real ChatInput under React. The other window is what this one sees of it: the store changed, then the storage
 * events, in their order. Invented garden data.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createElement as h, act, useLayoutEffect, useRef } from '../../web/node_modules/react/index.js'
import { keyPage } from './helpers/key-page'

vi.hoisted(() => {
  class Store {
    #m = new Map<string, string>()
    getItem(k: string) { return this.#m.get(k) ?? null }
    setItem(k: string, v: string) { this.#m.set(k, String(v)) }
    removeItem(k: string) { this.#m.delete(k) }
    clear() { this.#m.clear() }
    key(i: number) { return [...this.#m.keys()][i] ?? null }
    get length() { return this.#m.size }
  }
  Object.defineProperty(globalThis, 'Storage', { value: Store, configurable: true, writable: true })
  Object.defineProperty(globalThis, 'localStorage', { value: new Store(), configurable: true, writable: true })
})
vi.mock('../../web/src/components/common/MicButton', () => ({ MicButton: () => null }))
for (const part of ['MentionPalette', 'FileMentionPopup', 'CommandPalette']) vi.doMock(`../../web/src/components/chat/${part}`, () => ({ [part]: () => null }))
vi.mock('@/hooks/useSlashCommands', () => ({ useSlashCommands: () => ({ items: [], search: () => [], refresh: () => {}, status: 'ready', onPaletteOpen: () => {} }) }))

const store = localStorage
const page = keyPage()
Object.assign(globalThis, { localStorage: store })
const { createRoot } = await import('../../web/node_modules/react-dom/client.js')
const { initDraftSync, saveOwedWords } = await import('../../web/src/utils/drafts')
const { rawLocalStorage, wrapLocalStorageWrites } = await import('../../web/src/utils/ui-prefs-sync')
const { followDraft } = await import('../../web/src/utils/followed-draft')
const { ChatInput } = await import('../../web/src/components/chat/ChatInput')
const { rescueQueuedEdits, useQueuedEditGoesOn } = await import('../../web/src/hooks/useQueuedEditRescue')
globalThis.fetch = (async () => new Response(JSON.stringify({ drafts: {} }), { status: 200, headers: { 'content-type': 'application/json' } })) as never
;(window as unknown as Record<string, unknown>).localStorage = localStorage
if (!window.location) Object.defineProperty(window, 'location', { value: { pathname: '/', href: 'http://localhost/', search: '' }, configurable: true })
wrapLocalStorageWrites(); await initDraftSync()

let root: { render: (n: unknown) => void; unmount: () => void } | null = null
let caretIn: Element | null = null
Object.defineProperty(page.doc, 'activeElement', { configurable: true, get: () => (caretIn?.isConnected ? caretIn : page.doc.body) })
Object.defineProperty((page.doc.defaultView as unknown as { HTMLElement: { prototype: object } }).HTMLElement.prototype, 'focus', { configurable: true, value(this: Element) { caretIn = this } })
/** The browser's own typing at the caret: what execCommand does, its input event told. */
;(page.doc as unknown as { execCommand: unknown }).execCommand = (what: string, _ui: boolean, text?: string) => {
  const el = page.doc.activeElement as HTMLTextAreaElement
  if (el.tagName !== 'TEXTAREA') return false
  const at = el.selectionEnd, before = el.value.slice(0, at), after = el.value.slice(at)
  const next = what === 'delete' ? before.slice(0, -1) : before + text
  page.type(el, next + after)
  el.setSelectionRange(next.length, next.length)
  const { Event } = page.doc.defaultView as unknown as { Event: typeof globalThis.Event }
  el.dispatchEvent(new Event('input', { bubbles: true }))
  return true
}

let n = 0, OLD = '', NEW = ''
const sends: string[] = []
beforeEach(async () => {
  n++; OLD = `draft:session:old-${n}`; NEW = `draft:session:new-${n}`; sends.length = 0
  const host = page.doc.createElement('div'); page.doc.body.appendChild(host)
  root = createRoot(host as never) as never
})
afterEach(async () => { await act(async () => { root!.unmount() }); page.doc.body.innerHTML = ''; caretIn = null })

const box = () => page.doc.querySelector('textarea') as unknown as HTMLTextAreaElement
/** The panel's box on a session; `panel`: another panel takes the place of the one before, its box too. */
const show = (draftKey: string, panel = 'one') => act(async () => { root!.render(h(ChatInput, { key: panel, draftKey, onSend: async (t: string) => { sends.push(t); return true } } as never)) })
async function say(el: EventTarget, type: string, more: object = {}): Promise<void> {
  const { Event } = page.doc.defaultView as unknown as { Event: typeof globalThis.Event }
  await act(async () => { el.dispatchEvent(Object.assign(new Event(type, { bubbles: true, cancelable: true }), more)) })
}
const write = async (text: string) => { caretIn = box(); page.type(box(), text); box().setSelectionRange(text.length, text.length); await say(box(), 'input') }
/** He pauses long enough for the box to store what it holds. */
const pause = () => act(async () => { saveOwedWords() })
/** The other window, which nobody types in, follows the switch: the draft as stored goes to the new session. */
const otherWindowMoves = (told = true) => act(async () => {
  const words = rawLocalStorage.get(OLD)!
  rawLocalStorage.set(NEW, words)
  rawLocalStorage.remove(OLD)
  if (!told) return
  const { Event } = page.doc.defaultView as unknown as { Event: typeof globalThis.Event }
  window.dispatchEvent(Object.assign(new Event('storage'), { key: NEW, oldValue: null, newValue: words }))
  window.dispatchEvent(Object.assign(new Event('storage'), { key: OLD, oldValue: words, newValue: null }))
})
const kept = () => [localStorage.getItem(OLD), localStorage.getItem(NEW)]

describe('he presses into the old box after the switch was told and before the new box is drawn', () => {
  for (const panel of ['one', 'two']) it(`${panel === 'one' ? 'the same box turns' : 'a new box comes'}: it has the caret, and what he types then`, async () => {
    await show(OLD)
    caretIn = null // his last press was on the engine picker
    followDraft(OLD, NEW)
    caretIn = box(); await say(box(), 'focusin')
    await show(NEW, panel)
    expect(page.doc.activeElement).toBe(box())
    expect(box().getAttribute('data-draft-key')).toBe(NEW)
  })

  it('a key pressed while neither box has the caret is kept with the words that go along', async () => {
    await show(OLD)
    followDraft(OLD, NEW)
    caretIn = box(); await say(box(), 'focusin')
    caretIn = null // the old box goes
    await say(page.doc.body, 'keydown', { key: 'W' })
    await show(NEW, 'two')
    expect(box().value).toBe('W')
  })

  it('a caret he puts in another field meanwhile stays there', async () => {
    await show(OLD)
    const other = page.doc.createElement('textarea'); page.doc.body.appendChild(other)
    followDraft(OLD, NEW)
    caretIn = other as never; await say(other, 'focusin')
    await show(NEW, 'two')
    expect(page.doc.activeElement).toBe(other)
  })
})

describe('the task is open in another window, which follows the switch first', () => {
  for (const panel of ['one', 'two']) for (const told of [true, false]) {
    it(`what was typed since goes along, once (${panel === 'one' ? 'the same box turns' : 'a new box comes'}, the other window ${told ? 'heard of' : 'not heard of yet'})`, async () => {
      await show(OLD)
      await write('Water the'); await pause()
      await otherWindowMoves(told)
      await write('Water the tall plants by the north wall')
      followDraft(OLD, NEW)
      await show(NEW, panel)
      expect(box().value).toBe('Water the tall plants by the north wall')
      await pause()
      expect(kept()).toEqual([null, 'Water the tall plants by the north wall'])
    })
  }

  it('the other window moved it as it was a few letters before the last save here: that stage is no draft of its own', async () => {
    await show(OLD)
    await write('Water the'); await pause()
    await act(async () => { rawLocalStorage.set(NEW, 'Stack the chairs.\n\nWat'); rawLocalStorage.remove(OLD) })
    await write('Water the tall plants')
    followDraft(OLD, NEW)
    await show(NEW)
    expect(box().value).toBe('Stack the chairs.\nWater the tall plants')
  })

  it('a move this window saw nothing of, its own save written over it, leaves no second copy', async () => {
    await show(OLD)
    await write('Water the tall'); await pause()
    await act(async () => { rawLocalStorage.set(NEW, 'Water the t') })
    await write('Water the tall plants')
    followDraft(OLD, NEW)
    await show(NEW)
    expect(box().value).toBe('Water the tall plants')
  })

  it('the box he stopped in for a moment keeps its words, and goes on with them', async () => {
    await show(OLD)
    await write('Water the '); await pause()
    await otherWindowMoves()
    expect(box().value).toBe('Water the ')
    await write(`${box().value}n`)
    followDraft(OLD, NEW)
    await show(NEW)
    await write(`${box().value}orth wall`); await pause()
    expect(kept()).toEqual([null, 'Water the north wall'])
  })

  it('the words sent from the old box meanwhile do not come back in the new one', async () => {
    await show(OLD)
    await write('Water the beds'); await pause()
    await otherWindowMoves()
    await say(box(), 'keydown', { key: 'Enter', keyCode: 13 })
    expect(sends).toEqual(['Water the beds'])
    followDraft(OLD, NEW)
    await show(NEW)
    expect(box().value).toBe('')
    expect(kept()).toEqual([null, null])
  })

  it('a send of the other window still empties the box here', async () => {
    await show(OLD)
    await write('Water the beds'); await pause()
    await act(async () => {
      rawLocalStorage.remove(OLD)
      const { Event } = page.doc.defaultView as unknown as { Event: typeof globalThis.Event }
      window.dispatchEvent(Object.assign(new Event('storage'), { key: OLD, oldValue: 'Water the beds', newValue: null }))
    })
    expect(box().value).toBe('')
  })
})

it('a draft of the new session\'s own stays, in front of the words that come, and the caret is where he typed', async () => {
  localStorage.setItem(NEW, 'Ask about the tiles')
  await show(OLD)
  await write('Water the beds')
  box().setSelectionRange(5, 5)
  followDraft(OLD, NEW)
  await show(NEW, 'two')
  expect(box().value).toBe('Ask about the tiles\nWater the beds')
  expect(box().selectionEnd).toBe('Ask about the tiles\nWater'.length)
  expect(kept()).toEqual([null, 'Ask about the tiles\nWater the beds'])
})

it('the box holds the new session\'s words in the very commit that gives it the key: no key is typed onto the old ones', async () => {
  const seen: Array<[string | null, string]> = []
  const Panel = ({ draftKey }: { draftKey: string }) => {
    useLayoutEffect(() => { seen.push([box().getAttribute('data-draft-key'), box().value]) })
    return h(ChatInput, { draftKey, onSend: () => {} } as never)
  }
  localStorage.setItem(NEW, 'Ask about the tiles')
  await act(async () => { root!.render(h(Panel, { draftKey: OLD })) })
  await write('Water the beds')
  seen.length = 0
  await act(async () => { root!.render(h(Panel, { draftKey: NEW })) })
  expect(seen[0]).toEqual([NEW, 'Ask about the tiles'])
  expect(kept()).toEqual(['Water the beds', 'Ask about the tiles'])
})

it('the new session comes long after the old one is replaced: he sees what he types meanwhile, and all of it goes along', async () => {
  const clock = vi.spyOn(performance, 'now')
  const t0 = performance.now()
  await show(OLD)
  await write('Water')
  followDraft(OLD, NEW)
  let at = 0
  for (const key of ' the beds') {
    clock.mockReturnValue(t0 + (at += 2_000))
    await say(window, 'keydown', { key })
    expect(box().value.endsWith(key)).toBe(true)
  }
  await show(NEW)
  clock.mockRestore()
  await pause()
  expect(kept()).toEqual([null, 'Water the beds'])
})

it('the new session is open already, beside the old one: its box takes what was typed in the old one, and the caret', async () => {
  const chat = (key: string) => h(ChatInput, { key, draftKey: key, onSend: () => {} } as never)
  await act(async () => { root!.render(h('div', null, chat(OLD), chat(NEW))) })
  await write('Water the beds')
  await act(async () => { followDraft(OLD, NEW) })
  const fresh = page.doc.querySelectorAll('textarea')[1] as unknown as HTMLTextAreaElement
  expect(fresh.value).toBe('Water the beds')
  expect(page.doc.activeElement).toBe(fresh)
  await pause()
  expect(kept()).toEqual([null, 'Water the beds'])
})

describe('a waiting message leaves while its edit is typed', () => {
  const settled = { current: false }
  const Editor = ({ id }: { id: string }) => {
    const ref = useRef<HTMLTextAreaElement>(null)
    useQueuedEditGoesOn(id, ref, settled)
    return h('textarea', { ref, 'data-draft-key': `draft:queued-edit:${id}`, defaultValue: 'Water the beds' })
  }
  const row = (id: string, editing: boolean) => act(async () => { root!.render(h('div', null, editing ? h(Editor, { key: 'e', id }) : null, h(ChatInput, { key: 'c', draftKey: NEW, onSend: () => {} } as never))) })
  const message = () => [...page.doc.querySelectorAll('textarea')].find((t) => t.getAttribute('data-draft-key') === NEW) as unknown as HTMLTextAreaElement
  const edit = (id: string, words: string) => { caretIn = box(); page.type(box(), words); localStorage.setItem(`draft:queued-edit:${id}`, words) }
  const press = async (keys: string) => { for (const key of keys) await say(window, 'keydown', { key }) }

  it('the editor goes first: what he types until the message is delivered is in the message box, and he goes on there', async () => {
    const id = `qm-first-${n}`
    await row(id, true)
    edit(id, 'Water the beds and')
    await row(id, false)
    await press(' the moss')
    await act(async () => { expect(rescueQueuedEdits(`new-${n}`, [id])).toBe(1) })
    expect(message().value).toBe('Water the beds and the moss')
    expect(page.doc.activeElement).toBe(message())
    expect(message().selectionEnd).toBe(message().value.length)
    expect(localStorage.getItem(`draft:queued-edit:${id}`)).toBeNull()
  })

  it('the message box comes last of all: what he types until then is on its draft, and the caret goes there', async () => {
    const id = `qm-late-${n}`
    await act(async () => { root!.render(h('div', null, h(Editor, { key: 'e', id }))) })
    edit(id, 'Water the beds')
    await act(async () => { root!.render(h('div', null)) })
    await press(' and')
    expect(rescueQueuedEdits(`new-${n}`, [id])).toBe(1)
    await press(' the moss')
    await row(id, false)
    expect(message().value).toBe('Water the beds and the moss')
    expect(page.doc.activeElement).toBe(message())
    expect(message().selectionEnd).toBe(message().value.length)
  })

  it('the message is delivered first: the words go once the editor does, once and whole', async () => {
    const id = `qm-second-${n}`
    await row(id, true)
    edit(id, 'Water the beds')
    expect(rescueQueuedEdits(`new-${n}`, [id])).toBe(0)
    edit(id, 'Water the beds and the moss')
    await row(id, false)
    await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
    expect(message().value).toBe('Water the beds and the moss')
  })

  it('a saved edit leaves nothing behind', async () => {
    const id = `qm-saved-${n}`
    await row(id, true)
    edit(id, 'Water the beds')
    localStorage.removeItem(`draft:queued-edit:${id}`); settled.current = true
    await row(id, false)
    settled.current = false
    expect(rescueQueuedEdits(`new-${n}`, [id])).toBe(0)
    expect(message().value).toBe('')
  })
})
