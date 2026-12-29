/**
 * What an owner is told of its composer's text is what the box holds, whichever way the text came or went
 * (web/src/components/chat/ChatInput.tsx: told where the box is written, applyText and resetInput).
 *
 * 2026-12-29: told from an effect on the drawn text, an owner missed what came and went between two draws. A send
 * that had waited (for a picture, for the mic) and was refused at once emptied the box and filled it again in one
 * batch: the owner was left with "empty" while the words stood in the box. A Board note closed then was saved
 * empty; a new session's draft showed its suggestions, and a press on one put its text over his words. And words that
 * reach a box from elsewhere (its draft in another box, another window) are told after the send that brought them has
 * begun: an owner that hears "empty" clears what goes with the words, which that send still has to read.
 *
 * Real ChatInput, BoardReplyDock and DraftSessionPanel under React; the mic and the picture's reading are the
 * test's own. Invented garden data.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createElement as h, act } from '../../web/node_modules/react/index.js'
import { keyPage } from './helpers/key-page'

// The drafts store hears its writes through the Storage class: one of its own here (this page gives none), before the store loads.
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
/** The box's mic: `busy` while a take is on its way, `ends` when its words are in. */
const mic = vi.hoisted(() => ({ busy: false, ends: () => {}, says: (_words: string) => {} }))
vi.mock('../../web/src/components/common/MicButton', () => ({ MicButton: (p: { onTranscribe: (t: string) => void; controlRef?: { current: unknown } }) => {
  mic.says = p.onTranscribe
  if (p.controlRef) p.controlRef.current = { busy: () => mic.busy, discard: () => {}, finish: () => new Promise((done) => { mic.ends = () => { mic.busy = false; done({}) } }) }
  return null
} }))
/** A picture is read when the test says so. */
const picture = vi.hoisted(() => ({ read: () => {} }))
vi.mock('../../web/src/components/common/image-attachments', async (own) => ({ ...(await own<object>()),
  readImageFile: () => new Promise((done) => { picture.read = () => done({ name: 'bed.png', data: 'AAAA', mediaType: 'image/png' }) }) }))
vi.mock('@/api/image-upload', async (own) => ({ ...(await own<object>()), uploadImageWithProgress: async () => '/pictures/bed.png' }))
for (const part of ['MentionPalette', 'FileMentionPopup', 'CommandPalette']) vi.doMock(`../../web/src/components/chat/${part}`, () => ({ [part]: () => null }))
vi.mock('@/components/sessions/DraftLaunchBar', () => ({ DraftLaunchBar: () => null }))
vi.mock('@/components/sessions/TaskQuickActions', () => ({ TaskQuickActions: () => null }))
vi.mock('@/contexts/TasksContext', () => ({ useStoreTask: () => null, useTasksContextSafe: () => null, useTaskListSelect: () => null }))
vi.mock('@/hooks/useQuickParse', () => ({ useQuickParseEnabled: () => false, setQuickParseEnabled: () => {}, ensureQuickParseLoaded: async () => {} }))
vi.mock('@/hooks/useSlashCommands', () => ({ useSlashCommands: () => ({ items: [], search: () => [], refresh: () => {}, status: 'ready', onPaletteOpen: () => {} }) }))

const store = localStorage
const page = keyPage()
Object.assign(globalThis, { localStorage: store })
/** What React could not hand to anyone: an error thrown by a key's handler. */
const thrown: unknown[] = []
;(globalThis as unknown as { reportError: (e: unknown) => void }).reportError = (e) => { thrown.push(e) }
const { createRoot } = await import('../../web/node_modules/react-dom/client.js')
const { flushSync } = await import('../../web/node_modules/react-dom/index.js')
const { initDraftSync, writeDraft } = await import('../../web/src/utils/drafts')
const { wrapLocalStorageWrites } = await import('../../web/src/utils/ui-prefs-sync')
const { ChatInput } = await import('../../web/src/components/chat/ChatInput')
const { BoardReplyDock } = await import('../../web/src/components/board/BoardReplyDock')
const { DraftSessionPanel } = await import('../../web/src/components/sessions/DraftSessionPanel')
const { notifyDictationActivity } = await import('../../web/src/hooks/useSendAfterDictation')

let root: { render: (n: unknown) => void; unmount: () => void } | null = null
let drafts = 0
// A write of a draft reaches every box of it, as on the page. The server holds no drafts.
globalThis.fetch = (async () => new Response(JSON.stringify({ drafts: {} }), { status: 200, headers: { 'content-type': 'application/json' } })) as never
;(window as unknown as Record<string, unknown>).localStorage = localStorage
wrapLocalStorageWrites(); await initDraftSync()
afterEach(async () => { if (root) await act(async () => { root!.unmount() }); root = null; page.doc.body.innerHTML = ''; mic.busy = false; vi.restoreAllMocks() })

const draw = (what: unknown) => act(async () => { root!.render(what) })
async function mount(what: unknown): Promise<void> {
  const host = page.doc.createElement('div'); page.doc.body.appendChild(host)
  root = createRoot(host as never) as never
  await draw(what)
  await act(async () => { page.frames() })
}
const box = () => page.doc.querySelector('textarea') as unknown as HTMLTextAreaElement
const $ = <T extends Element = HTMLElement>(sel: string) => page.doc.querySelector(sel) as unknown as T | null
async function say(el: Element, type: string, more: object = {}): Promise<void> {
  const { Event } = page.doc.defaultView as unknown as { Event: typeof globalThis.Event }
  await act(async () => { el.dispatchEvent(Object.assign(new Event(type, { bubbles: true, cancelable: true }), more)) })
}
const typed = async (text: string) => { page.type(box(), text); await say(box(), 'input') }
const enter = () => say(box(), 'keydown', { key: 'Enter', keyCode: 13 })
/**
 * `what`, and what waited for it, on React's own time, as on a page: inside `act` React may draw between the emptied
 * box and the refusal, and the batch this file is about does not form. Turn by turn of the page's tasks till `then`
 * holds: no clock is waited for, and a slow machine takes the same turns.
 */
async function onItsOwnTime(what: () => void, then: () => void): Promise<void> {
  const g = globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  const was = g.IS_REACT_ACT_ENVIRONMENT
  g.IS_REACT_ACT_ENVIRONMENT = false
  try {
    what()
    for (let turn = 0; turn < 100; turn++) { await new Promise((r) => setTimeout(r, 0)); try { then(); return } catch { /* not yet */ } }
    then()
  } finally { g.IS_REACT_ACT_ENVIRONMENT = was }
}
/** Send pressed while a take runs; its words come, and the send that waited for them goes by itself. */
async function sendsAfterMic(then: () => void, words = ''): Promise<void> {
  await act(async () => { mic.busy = true; notifyDictationActivity() })
  await say($('.chat-send-btn-icon')!, 'click')
  if (words) await act(async () => { mic.says(words) })
  await onItsOwnTime(mic.ends, then)
}
async function attach(): Promise<void> {
  const input = $<HTMLInputElement>('[data-testid="composer-file-input"]')!
  Object.defineProperty(input, 'files', { configurable: true, value: [new File(['x'], 'bed.png', { type: 'image/png' })] })
  await say(input, 'change')
}

describe('the owner holds what the box holds', () => {
  const heard: string[] = []
  const owned = (more: object) => h(ChatInput, { draftKey: `draft:garden:told-${drafts++}`, onValueChange: (t: string) => { heard.push(t) }, showCommands: false, ...more } as never)

  it('a send that waited for the mic, refused at once: told the words last', async () => {
    const onSend = vi.fn(() => Promise.resolve(false))
    await mount(owned({ onSend }))
    await typed('water the beds')
    heard.length = 0
    await sendsAfterMic(() => {
      expect(onSend).toHaveBeenCalledTimes(1)
      expect(box().value).toBe('water the beds')
      expect(heard).toEqual(['', 'water the beds'])
    })
  })

  it('Interrupt and send, and Save for later, refused at once after a wait: the same', async () => {
    const no = vi.fn(() => Promise.resolve(false))
    await mount(owned({ onSend: () => {}, onSaveForLater: no, onInterruptSend: no, isStreaming: true, onStop: () => {} }))
    await typed('water the beds')
    for (const [i, item] of ['Interrupt', 'Save for later'].entries()) {
      await act(async () => { mic.busy = true; notifyDictationActivity() })
      await say($('.chat-send-caret')!, 'click')
      const row = [...page.doc.querySelectorAll('.chat-send-menu-item')].find((r) => r.textContent!.includes(item))!
      await say(row, 'click')
      heard.length = 0
      await onItsOwnTime(mic.ends, () => {
        expect(no, item).toHaveBeenCalledTimes(i + 1)
        expect([box().value, heard.at(-1)], item).toEqual(['water the beds', 'water the beds'])
      })
    }
  })

  it('a handler that throws: told empty, as the box is', async () => {
    await mount(owned({ onSend: () => { throw new Error('no garden') } }))
    await typed('water the beds')
    heard.length = 0
    await enter()
    expect(String(thrown.splice(0))).toContain('no garden')
    expect([box().value, heard]).toEqual(['', ['']])
  })

  it('a command of the box itself, dictated and gone in one moment: told empty', async () => {
    const onControlCommand = vi.fn()
    await mount(owned({ onSend: () => {}, onControlCommand, sessionCommands: [], searchSessionCommands: () => [], allowEmptySend: true }))
    heard.length = 0
    await say(box(), 'keydown', { key: 'Process', keyCode: 229 })
    await act(async () => { mic.says('/model') })
    await say($('.chat-send-btn-icon')!, 'click')
    expect(heard).toEqual([])
    await onItsOwnTime(() => { void say(box(), 'keyup', { key: ' ', keyCode: 32 }) }, () => {
      expect(onControlCommand).toHaveBeenCalledWith('model')
      expect([box().value, heard]).toEqual(['', ['/model', '']])
    })
  })
})

describe('words that came from elsewhere are told after the send that brought them', () => {
  const log: string[] = []
  let key = ''
  /** Two boxes on one draft (a card drawn twice), each with an owner that writes down what it hears; the first one's send as it begins. */
  const two = async (words: string, onSend: () => unknown = () => Promise.resolve(true)) => {
    key = `draft:garden:two-${drafts++}`
    if (words) writeDraft(key, words)
    const one = (name: string) => h('div', { key: name, id: name }, h(ChatInput, { draftKey: key, showCommands: false, onValueChange: (t: string) => { log.push(`${name} hears "${t}"`) },
      onSend: () => { log.push(`${name} sends`); return onSend() } } as never))
    await mount(h('div', null, one('first'), one('second')))
    log.length = 0
  }
  const boxOf = (name: string) => $<HTMLTextAreaElement>(`#${name} textarea`)!
  const press = (name: string) => say($(`#${name} .chat-send-btn-icon`)!, 'click')

  it('the words stored: the send begins, then its own owner and the other box\'s hear empty', async () => {
    await two('water the beds')
    await press('first')
    expect(log).toEqual(['first sends', 'first hears ""', 'second hears ""'])
    expect(boxOf('second').value).toBe('')
  })

  it('the last letters typed just before Send, not stored yet: the same', async () => {
    await two('water the')
    page.type(boxOf('first'), 'water the beds'); await say(boxOf('first'), 'input')
    log.length = 0
    await press('first')
    expect(log).toEqual(['first sends', 'first hears ""', 'second hears ""'])
  })

  it('refused: the other box hears empty after the send began, then the words that came back', async () => {
    let answer = (_ok: boolean) => {}
    await two('water the beds', () => new Promise<boolean>((done) => { answer = done }))
    await press('first')
    await act(async () => { answer(false) })
    expect(log).toEqual(['first sends', 'first hears ""', 'second hears ""', 'first hears "water the beds"', 'second hears "water the beds"'])
  })

  it('written elsewhere (another window, another part of the page), twice in a moment: told what the box holds then, once', async () => {
    await two('water the beds')
    await act(async () => { writeDraft(key, 'mulch'); writeDraft(key, 'mulch the roses'); expect(log).toEqual([]) })
    expect(boxOf('first').value).toBe('mulch the roses')
    expect(log).toEqual(['first hears "mulch the roses"', 'second hears "mulch the roses"'])
  })

  it('a send of another tab was taken: the boxes here empty, and their owners hear it once the page is done with the news', async () => {
    await two('water the beds')
    const { Event } = page.doc.defaultView as unknown as { Event: typeof globalThis.Event }
    await act(async () => {
      window.dispatchEvent(Object.assign(new Event('storage'), { key, oldValue: 'water the beds', newValue: null }))
      expect(log).toEqual([])
    })
    expect([boxOf('first').value, boxOf('second').value]).toEqual(['', ''])
    expect(log).toEqual(['first hears ""', 'second hears ""'])
  })

  it('written elsewhere as the box goes: a box that is gone tells nothing', async () => {
    await two('water the beds')
    await act(async () => { writeDraft(key, 'mulch'); flushSync(() => root!.render(h('div'))) })
    expect(log).toEqual([])
  })

  it('the box turned to another draft: told that draft\'s words', async () => {
    writeDraft('draft:garden:other', 'prune the vine')
    const on = (draftKey: string) => h(ChatInput, { draftKey, onSend: () => {}, onValueChange: (t: string) => { log.push(t) } } as never)
    await mount(on(`draft:garden:turn-${drafts++}`))
    log.length = 0
    await draw(on('draft:garden:other'))
    expect([box().value, log]).toEqual(['prune the vine', ['prune the vine']])
  })
})

describe('his words are kept where a refusal used to lose them', () => {
  it('a Board note sent with a picture still being read, refused, then closed: the pane keeps his words for it', async () => {
    // As the pane keeps them, to save as the box closes (useBoardItemSaves.ts keepNoteDraft).
    const unsaved = new Map<string, string>()
    const onSaveNote = vi.fn(async () => null)
    const onClose = vi.fn()
    await mount(h(BoardReplyDock, {
      boardTaskId: 'garden-board', target: { thread: '', mark: 'bed-1', text: 'mulch', title: 'Bed 1' }, focusNonce: 0, anchor: { top: 0, left: 0, width: 400 },
      onSend: async () => null, onSaveNote, onClose, onNoteDraft: (mark: string, text: string | null) => { if (text === null) unsaved.delete(mark); else unsaved.set(mark, text) },
    } as never))
    expect(box().value).toBe('mulch')
    await typed('mulch on Friday')
    await attach()
    await enter()
    // The send goes once he has stopped typing for a moment: that moment is over.
    const now = Date.now()
    vi.spyOn(Date, 'now').mockImplementation(() => now + 60_000)
    await onItsOwnTime(picture.read, () => expect($('[role="alert"]')?.textContent).toMatch(/A note takes text only/))
    expect(onSaveNote).not.toHaveBeenCalled()
    expect(box().value).toBe('mulch on Friday')
    await say(box(), 'keydown', { key: 'Escape', keyCode: 27 })
    expect(onClose).toHaveBeenCalled()
    expect(unsaved.get('bed-1')).toBe('mulch on Friday')
  })

  it('a new session with no folder, sent while he dictates, then turned to Ask Walnut: no suggestion can go over his words', async () => {
    const onStart = vi.fn(async () => true)
    const id = `draft:garden-${drafts++}`
    const panel = (walnut: boolean) => h(DraftSessionPanel, {
      draft: { id, cwd: '', host: null, meta: {}, ...(walnut ? { walnut: true } : {}) }, onStart, onSaveAsTask: () => {}, onClose: () => {},
      onPathChange: () => {}, onProjectChange: () => {}, onMetaChange: () => {}, isKnownProject: () => true,
    } as never)
    const chip = () => $('.draft-walnut-suggests button')
    await mount(panel(false))
    await sendsAfterMic(() => {
      expect($('[data-testid="draft-needs-folder"]')).not.toBeNull()
      expect(box().value).toBe('water the beds')
      expect($<HTMLButtonElement>('[aria-label="Save as task"]')!.disabled).toBe(false)
    }, 'water the beds')
    expect(onStart).not.toHaveBeenCalled()
    await draw(panel(true))
    if (chip()) await say(chip()!, 'click')
    expect(box().value).toBe('water the beds')
    // The chips are there for an empty box, or the test would pass for a panel that has none.
    await typed('')
    expect(chip()).not.toBeNull()
  })
})
