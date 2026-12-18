/**
 * The person is typing (web/src/utils/typing-now.ts): from a key pressed in a text box until they
 * pause or leave the text, with a bound. What the task list shows of the server's writes waits for
 * it (tests/web/typing-holds-list-writes.test.ts), so each rule here decides when a held list shows.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'

vi.mock('@/utils/log', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))

import { PRESS_HELD_MAX_MS, TYPING_HOLD_MAX_MS, TYPING_QUIET_MS, askedKind, keyKind, laterWhenNotTyping, leftText, onTyping, pressOver, pressed, resetTypingForTests, typed, typingBeganAt, typingNow, whenNotTyping, type TypingNews } from '../../web/src/utils/typing-now'

const FRAME_MS = 16
/** Between two keys of a burst that never pauses. */
const STEP_MS = TYPING_QUIET_MS / 2
let doc: Document

beforeAll(() => {
  const dom = parseHTML('<html><body><textarea id="box"></textarea><input id="line"><input id="tick" type="checkbox"><select id="pick"></select><div id="rich" contenteditable="true"></div><div id="note" class="tiptap ProseMirror" contenteditable="true"><p id="note-line"></p></div><div class="cm-editor"><div id="code" class="cm-content" contenteditable="true"></div></div><button id="go"></button></body></html>')
  doc = dom.document as unknown as Document
  // linkedom has no isContentEditable: the page's engines do.
  for (const id of ['rich', 'note', 'code']) Object.defineProperty(doc.getElementById(id), 'isContentEditable', { value: true })
})

let news: TypingNews[]
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] })
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(performance.now()), FRAME_MS) as unknown as number)
  news = []
  onTyping((n) => { news.push(n) })
})
afterEach(() => {
  resetTypingForTests()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const key = (id: string, over: Partial<KeyboardEvent> = {}) => ({ isTrusted: true, key: 'a', target: doc.getElementById(id), shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, isComposing: false, keyCode: 65, defaultPrevented: false, ...over }) as unknown as KeyboardEvent

describe('which keys are typing', () => {
  it('a key in a box that takes text is typed; a modifier alone is nothing; a key anywhere else leaves the text', () => {
    for (const id of ['box', 'line', 'rich']) expect(keyKind(key(id)), id).toBe('typed')
    expect(keyKind(key('box', { key: 'Backspace' }))).toBe('typed')
    expect(keyKind(key('box', { key: 'ArrowLeft' }))).toBe('typed')
    for (const k of ['Shift', 'Meta', 'Control', 'Alt', 'CapsLock']) expect(keyKind(key('box', { key: k })), k).toBe(null)
    for (const id of ['tick', 'pick', 'go']) expect(keyKind(key(id)), id).toBe('left')
    expect(keyKind(key('box', { isTrusted: false })), 'a key code made').toBe(null)
  })

  it('Escape and Tab leave the text, and Enter in a box of one line; a new line and an input method\'s keys are text', () => {
    for (const k of ['Escape', 'Tab']) for (const id of ['box', 'line', 'rich']) expect(keyKind(key(id, { key: k })), `${k} in ${id}`).toBe('left')
    expect(keyKind(key('line', { key: 'Enter' })), 'Enter can add no line there').toBe('left')
    expect(keyKind(key('box', { key: 'Enter', shiftKey: true }))).toBe('typed')
    expect(keyKind(key('box', { key: 'Enter', altKey: true }))).toBe('typed')
    expect(keyKind(key('box', { key: 'Enter', isComposing: true })), 'Enter picks a candidate').toBe('typed')
    expect(keyKind(key('box', { key: 'Process', keyCode: 229 }))).toBe('typed')
  })

  // Review r1 N9: Enter counted as leaving in every box, so each new line of a note let go of
  // what was held and the next key waited behind its draw.
  it('Enter in a box of several lines, and a key with Ctrl or Cmd, are the page\'s to take: text unless it did', () => {
    for (const id of ['box', 'rich']) expect(keyKind(key(id, { key: 'Enter' })), `Enter in ${id}`).toBe('asked')
    expect(keyKind(key('box', { key: 'v', metaKey: true })), 'Cmd+V').toBe('asked')
    expect(keyKind(key('line', { key: 'n', ctrlKey: true })), 'Ctrl+N').toBe('asked')
    expect(keyKind(key('box', { key: 'Enter', metaKey: true })), 'Cmd+Enter').toBe('asked')
    expect(askedKind({ defaultPrevented: false }), 'it reached the box: a new line, a paste').toBe('typed')
    expect(askedKind({ defaultPrevented: true }), 'the page took it: a send, a shortcut').toBe('left')
  })

  // Review r2 R2-4: the note editor (TipTap, on ProseMirror) and the source editor (CodeMirror) run
  // Enter through a keymap of their own and prevent its default (prosemirror-view's keydown handler,
  // @codemirror/view's runHandlers), so asked like a plain box's Enter it read as a key the page
  // took: every new line of a note let go of what waited. Their boxes carry these classes.
  it('a plain Enter in an editor with a keymap of its own is typed, whatever the editor did with its default', () => {
    expect(keyKind(key('note', { key: 'Enter' })), 'the note editor').toBe('typed')
    expect(keyKind(key('code', { key: 'Enter' })), 'the source editor').toBe('typed')
    // Other keys there are as in any box.
    expect(keyKind(key('note', { key: 'Escape' }))).toBe('left')
    expect(keyKind(key('note', { key: 'b', metaKey: true })), 'a shortcut is still asked').toBe('asked')
    expect(keyKind(key('rich', { key: 'Enter' })), 'a bare box of several lines is still asked').toBe('asked')
  })
})

/**
 * The two numbers are decisions, each with a price the person pays, so a change of either is a
 * change someone decided on, not a tidy-up (review r1; the reasons are at the constants):
 *  - 1 s of quiet ends a burst: once he stops, another task's row follows up to a second later.
 *  - 30 s is the longest a burst holds: typing that never stops for a second, a row can be 30 s
 *    old, and what waited is then drawn in one go between two keys.
 */
describe('the two decisions', () => {
  it('a burst ends after 1 s without a key', () => { expect(TYPING_QUIET_MS).toBe(1_000) })
  it('a burst holds for 30 s at the longest', () => { expect(TYPING_HOLD_MAX_MS).toBe(30_000) })
  // A third, for a press whose end the page never hears (review r2 R2-1; the reason is at the constant).
  it('a press that never ends keeps a burst for 10 s at the longest', () => { expect(PRESS_HELD_MAX_MS).toBe(10_000) })
})

describe('when typing ends', () => {
  it('goes on while keys come closer than the quiet gap, and ends once none came for it', async () => {
    expect(typingNow()).toBe(false)
    typed()
    expect(typingNow()).toBe(true)
    for (let i = 0; i < 8; i++) { await wait(TYPING_QUIET_MS - 50); typed() }
    expect(typingNow(), 'eight keys, each just inside the gap').toBe(true)
    expect(news.filter((n) => n !== 'typing')).toEqual([])
    expect(news.length, 'every key is told, not only the first').toBe(9)
    await wait(TYPING_QUIET_MS - 1)
    expect(typingNow()).toBe(true)
    await wait(2)
    expect(typingNow()).toBe(false)
    expect(news.at(-1)).toBe('paused')
  })

  // The late-draw line of a list write reads it (useTasks.ts): how long a write waited before a burst took it over.
  it('says when the burst under way, or the last one, began: no later key moves it, a new burst does', async () => {
    expect(typingBeganAt(), 'no burst yet').toBe(0)
    await wait(40)
    typed()
    const began = typingBeganAt()
    expect(began).toBeGreaterThan(0)
    await wait(300)
    typed()
    expect(typingBeganAt(), 'a later key of the same burst').toBe(began)
    await wait(TYPING_QUIET_MS + 1)
    expect(typingNow()).toBe(false)
    expect(typingBeganAt(), 'the last burst, once it is over').toBe(began)
    typed()
    expect(typingBeganAt(), 'a new burst').toBeGreaterThan(began)
  })

  it('leaving the text ends it after the frame that follows, not in the frame of the press', async () => {
    typed()
    leftText()
    expect(typingNow(), 'still typing in the press\'s own frame').toBe(true)
    await wait(FRAME_MS + 1)
    expect(typingNow()).toBe(false)
    expect(news).toEqual(['typing', 'paused'])
  })

  it('a key typed before that frame goes on typing', async () => {
    typed()
    leftText()
    await wait(FRAME_MS - 6)
    typed()
    await wait(FRAME_MS + 10)
    expect(typingNow()).toBe(true)
    expect(news).toEqual(['typing', 'typing'])
  })

  // Review r1 N1: what waited was drawn one frame after the pointer went down, so between a press
  // and its click: the row under the pointer changed, and a toggle meant for it undid the server.
  it('a press of the pointer leaves the text only once the press is over, then after the frame that follows', async () => {
    typed()
    pressed()
    await wait(FRAME_MS * 6)
    expect(typingNow(), 'still down: nothing shows under the pointer').toBe(true)
    expect(news).toEqual(['typing'])
    pressOver()
    expect(typingNow(), 'the click\'s own frame').toBe(true)
    await wait(FRAME_MS + 1)
    expect(typingNow()).toBe(false)
    expect(news).toEqual(['typing', 'paused'])
  })

  it('the box losing the caret during a press waits for the press as well', async () => {
    typed()
    pressed()
    leftText()
    await wait(FRAME_MS * 3)
    expect(typingNow()).toBe(true)
    pressOver()
    await wait(FRAME_MS + 1)
    expect(typingNow()).toBe(false)
  })

  // Review r2 R2-1: the quiet gap was also the longest a press kept the burst, so a row held down
  // for more than a second (a drag, a long press) had what waited drawn under the pointer.
  it('a press held longer than the quiet gap keeps the burst until it is over', async () => {
    typed()
    await wait(TYPING_QUIET_MS - 100)
    pressed()
    await wait(TYPING_QUIET_MS * 1.5)
    expect(typingNow(), 'still down, a second and a half on').toBe(true)
    expect(news).toEqual(['typing'])
    pressOver()
    expect(typingNow(), 'the frame of the release').toBe(true)
    await wait(FRAME_MS + 1)
    expect(typingNow()).toBe(false)
    expect(news).toEqual(['typing', 'paused'])
  })

  it('a press whose end is never heard ends the burst at its own limit, not before', async () => {
    typed()
    await wait(TYPING_QUIET_MS - 100)
    pressed()
    await wait(PRESS_HELD_MAX_MS - 1)
    expect(typingNow(), 'the press holds it up to the limit').toBe(true)
    await wait(2)
    expect(typingNow(), 'and no longer').toBe(false)
    expect(news.at(-1)).toBe('paused')
  })

  it('a key typed while the pointer is down goes on typing after it comes up, for the quiet gap from that key', async () => {
    typed()
    pressed()
    await wait(300)
    typed()
    pressOver()
    await wait(FRAME_MS * 3)
    expect(typingNow()).toBe(true)
    await wait(TYPING_QUIET_MS - FRAME_MS * 3 - 1)
    expect(typingNow(), 'just short of a second after the key').toBe(true)
    await wait(2)
    expect(typingNow(), 'the gap from the key, not the limit of the press').toBe(false)
  })

  it('leaving while not typing tells nothing', async () => {
    pressed()
    pressOver()
    leftText()
    await wait(300)
    expect(news).toEqual([])
  })

  it('a burst at its bound tells it once, after the frame of the key that reached it, and goes on', async () => {
    typed()
    // A key every half gap: never a pause.
    const keys = Math.ceil(TYPING_HOLD_MAX_MS / STEP_MS)
    for (let i = 0; i < keys - 1; i++) { await wait(STEP_MS); typed() }
    expect(news.includes('bound'), 'not before the bound').toBe(false)
    await wait(STEP_MS)
    typed()
    expect(news.at(-1), 'not in the key\'s own frame').toBe('typing')
    await wait(FRAME_MS + 1)
    expect(news.at(-1)).toBe('bound')
    expect(typingNow(), 'the burst goes on').toBe(true)
    // The next bound is a whole bound later.
    for (let i = 0; i < 20; i++) { await wait(STEP_MS); typed() }
    expect(news.filter((n) => n === 'bound')).toHaveLength(1)
    await wait(TYPING_QUIET_MS + 1)
    expect(news.at(-1)).toBe('paused')
  })

  it('a listener that throws keeps the news from no other', () => {
    const seen: TypingNews[] = []
    resetTypingForTests()
    onTyping(() => { throw new Error('listener failed') })
    onTyping((n) => { seen.push(n) })
    typed()
    expect(seen).toEqual(['typing'])
  })
})

/**
 * What a timer sets is drawn when the timer is due, whatever he is doing then. 2026-12-18, the
 * typing spec's rounds in a browser: the task list's new order is set 3 s after a change of order
 * (TodoPanel.tsx), the list held for the typing is let go a second after the last key, and the
 * order then landed 0.9 s into the next burst: the whole list drawn between two keys. Such a timer
 * lands through laterWhenNotTyping; which timers do is in tests/web/key-draws-registry.json.
 */
describe('what a timer brings never lands between two keys', () => {
  it('due while nobody types, it lands when it is due, as a plain timer does', async () => {
    let landed = 0
    laterWhenNotTyping(() => { landed++ }, 3_000)
    await wait(2_999)
    expect(landed).toBe(0)
    await wait(1)
    expect(landed).toBe(1)
    expect(news, 'and the typing was told nothing').toEqual([])
  })

  it('due inside a burst, it waits for the burst to end, and lands once', async () => {
    let landed = 0
    laterWhenNotTyping(() => { landed++ }, 3_000)
    await wait(2_500)
    // He begins to type half a second before it is due, and types on for three seconds past it.
    for (let i = 0; i < 7; i++) { typed(); await wait(STEP_MS) }
    expect(typingNow()).toBe(true)
    expect(landed, 'due three seconds ago, and he is typing: not drawn between two keys').toBe(0)
    // He stops. The burst ends a quiet gap after his last key, and it lands with that.
    await wait(TYPING_QUIET_MS)
    expect(typingNow()).toBe(false)
    expect(landed).toBe(1)
    // Once: the next burst and its end bring nothing more.
    typed()
    await wait(TYPING_QUIET_MS + 1)
    expect(landed).toBe(1)
  })

  it('he leaves the text: it lands after the frame that follows, with what else waited', async () => {
    let landed = 0
    typed()
    laterWhenNotTyping(() => { landed++ }, 100)
    await wait(200)
    expect(landed).toBe(0)
    leftText()
    expect(landed, 'not in the frame of the press that left').toBe(0)
    await wait(FRAME_MS + 1)
    expect(landed).toBe(1)
  })

  it('a burst that never pauses lets it land at its bound, as everything that waits does', async () => {
    let landed = 0
    typed()
    laterWhenNotTyping(() => { landed++ }, 3_000)
    const keys = Math.ceil(TYPING_HOLD_MAX_MS / STEP_MS)
    for (let i = 0; i < keys - 1; i++) { await wait(STEP_MS); typed() }
    expect(landed, 'not before the bound').toBe(0)
    await wait(STEP_MS)
    typed()
    await wait(FRAME_MS + 1)
    expect(news.at(-1)).toBe('bound')
    expect(landed).toBe(1)
  })

  it('dropped, it never lands: before it is due, and while it waits for the typing', async () => {
    let landed = 0
    const early = laterWhenNotTyping(() => { landed++ }, 3_000)
    await wait(1_000)
    early()
    await wait(5_000)
    expect(landed, 'dropped before it was due').toBe(0)
    typed()
    const waiting = laterWhenNotTyping(() => { landed++ }, 100)
    await wait(200)
    waiting()
    await wait(TYPING_QUIET_MS + 1)
    expect(typingNow()).toBe(false)
    expect(landed, 'dropped while it waited').toBe(0)
  })

  // Review r4 B1. The news is told to a copy of the listeners, and one that an earlier listener
  // took off was called all the same. In the page that earlier listener is the hold's release: at
  // the bound it draws at once, the draw runs an effect's cleanup, and the cleanup drops what the
  // effect had left waiting here. The task list's old order then landed, one more draw of the
  // whole list between two keys (mounted: tests/web/typing-dropped-lander.test.ts).
  it('dropped by an earlier listener of the very news that would land it, it never lands: at the pause', async () => {
    let landed = 0
    let drop = () => {}
    // Hears the news before what waits does, as the hold's release does, and drops what waits.
    onTyping((n) => { if (n !== 'typing') drop() })
    typed()
    drop = whenNotTyping(() => { landed++ })
    await wait(TYPING_QUIET_MS + 1)
    expect(typingNow()).toBe(false)
    expect(landed, 'dropped as the pause was told').toBe(0)
    // Nothing lands late either: not with the next burst, not with its end.
    typed()
    await wait(TYPING_QUIET_MS + 1)
    expect(landed).toBe(0)
  })

  it('the same at the bound, for a timer that came due inside the burst', async () => {
    let landed = 0
    let drop = () => {}
    onTyping((n) => { if (n === 'bound') drop() })
    typed()
    drop = laterWhenNotTyping(() => { landed++ }, 100)
    const keys = Math.ceil(TYPING_HOLD_MAX_MS / STEP_MS)
    for (let i = 0; i < keys; i++) { await wait(STEP_MS); typed() }
    await wait(FRAME_MS + 1)
    expect(news.at(-1)).toBe('bound')
    expect(landed, 'dropped as the bound was told').toBe(0)
    await wait(TYPING_QUIET_MS + 1)
    expect(typingNow()).toBe(false)
    expect(landed, 'and not with the pause that follows').toBe(0)
  })

  it('a listener taken off by an earlier one while the news is told hears nothing of it', async () => {
    const heard: TypingNews[] = []
    let off = () => {}
    onTyping((n) => { if (n === 'paused') off() })
    off = onTyping((n) => { heard.push(n) })
    // One added while the news is told hears the next news, not this one.
    const late: TypingNews[] = []
    let added = false
    onTyping(() => { if (!added) { added = true; onTyping((n) => { late.push(n) }) } })
    typed()
    expect(heard).toEqual(['typing'])
    expect(late).toEqual([])
    await wait(TYPING_QUIET_MS + 1)
    expect(news.at(-1)).toBe('paused')
    expect(heard, 'taken off by the listener before it, in the same news').toEqual(['typing'])
    expect(late).toEqual(['paused'])
  })

  it('whenNotTyping runs at once when nobody types, and with the burst\'s end when someone does', async () => {
    let ran = 0
    whenNotTyping(() => { ran++ })
    expect(ran).toBe(1)
    typed()
    whenNotTyping(() => { ran++ })
    typed()
    expect(ran, 'a key of the burst is not its end').toBe(1)
    await wait(TYPING_QUIET_MS + 1)
    expect(ran).toBe(2)
  })
})

describe('the page\'s own events', () => {
  /** A page whose listeners the test calls itself, with the typing watch installed on it. */
  async function watched() {
    vi.resetModules()
    const heard = new Map<string, { fn: (e: unknown) => void; capture: unknown }>()
    const page = { hidden: false, activeElement: null as Element | null, addEventListener: (type: string, fn: (e: unknown) => void, capture?: unknown) => { heard.set(type, { fn, capture }) } }
    vi.stubGlobal('document', page)
    const watch = await import('../../web/src/utils/typing-now')
    const told: TypingNews[] = []
    watch.onTyping((n) => { told.push(n) })
    watch.installTypingWatch()
    return { watch, told, page, heard, send: (type: string, e: unknown) => heard.get(type)!.fn(e) }
  }

  it('a typed key starts it; Enter in a one-line box, a key elsewhere, the pointer, the box losing the caret and the page hidden leave the text', async () => {
    const { watch, told, page, heard, send } = await watched()
    expect([...heard.keys()].sort()).toEqual(['contextmenu', 'focusout', 'keydown', 'pointercancel', 'pointerdown', 'pointerup', 'visibilitychange'])
    // Capture: the watch hears each before a handler of the app can stop it on its way.
    for (const type of ['contextmenu', 'focusout', 'keydown', 'pointercancel', 'pointerdown', 'pointerup']) expect(heard.get(type)!.capture, type).toBe(true)
    const box = doc.getElementById('box')
    const leaves: Array<[string, () => void]> = [
      ['Enter in a one-line box', () => send('keydown', key('line', { key: 'Enter' }))],
      ['a key outside every box', () => send('keydown', key('go'))],
      ['the pointer, down and up', () => { send('pointerdown', { isTrusted: true, target: doc.getElementById('go') }); send('pointerup', { isTrusted: true }) }],
      ['the pointer, down and taken away', () => { send('pointerdown', { isTrusted: true, target: doc.getElementById('go') }); send('pointercancel', { isTrusted: true }) }],
      // A right press outside the text on macOS: the system's menu takes the release, and no pointerup comes (review r3).
      ['the pointer, down, and the menu that took its release', () => { send('pointerdown', { isTrusted: true, target: doc.getElementById('go') }); send('contextmenu', { isTrusted: true }) }],
      ['the box losing the caret', () => send('focusout', { isTrusted: true, target: box })],
      ['the page hidden', () => { page.hidden = true; send('visibilitychange', {}) }],
    ]
    for (const [how, leave] of leaves) {
      send('keydown', key('box'))
      expect(watch.typingNow(), `typing before ${how}`).toBe(true)
      leave()
      await wait(FRAME_MS + 1)
      expect(watch.typingNow(), `after ${how}`).toBe(false)
    }
    expect(told).toEqual(leaves.flatMap(() => ['typing', 'paused']))
    // A press code made, and one while the page is on show, leave nothing.
    send('keydown', key('box'))
    send('pointerdown', { isTrusted: false, target: doc.getElementById('go') })
    send('pointerup', { isTrusted: false })
    send('contextmenu', { isTrusted: false })
    page.hidden = false
    send('visibilitychange', {})
    await wait(FRAME_MS + 1)
    expect(watch.typingNow()).toBe(true)
    watch.resetTypingForTests()
  })

  // Review r1 N9, the two cases that brought back a draw behind the next key.
  it('Enter that adds a line goes on typing; Enter the page took (a send) leaves, each known once its handlers ran', async () => {
    const { watch, told, send } = await watched()
    send('keydown', key('box'))
    const line = key('box', { key: 'Enter' })
    send('keydown', line)
    await wait(FRAME_MS * 3)
    expect(watch.typingNow(), 'a new line in a note').toBe(true)
    expect(told, 'told as a key, after its handlers').toEqual(['typing', 'typing'])
    // The chat box's handler takes it: the same key, its default prevented by the time it is asked.
    const sent = key('box', { key: 'Enter' }) as { defaultPrevented: boolean }
    send('keydown', sent)
    sent.defaultPrevented = true
    await wait(FRAME_MS + 2)
    expect(watch.typingNow(), 'a send').toBe(false)
    // A shortcut the page took leaves too; a paste is text.
    send('keydown', key('box'))
    send('keydown', key('box', { key: 'v', metaKey: true }))
    await wait(FRAME_MS * 3)
    expect(watch.typingNow(), 'Cmd+V').toBe(true)
    const shortcut = key('box', { key: 'n', metaKey: true }) as { defaultPrevented: boolean }
    send('keydown', shortcut)
    shortcut.defaultPrevented = true
    await wait(FRAME_MS + 2)
    expect(watch.typingNow(), 'Cmd+N').toBe(false)
    watch.resetTypingForTests()
  })

  it('a press in the box that has the caret goes on typing; a press anywhere else leaves', async () => {
    const { watch, page, send } = await watched()
    const box = doc.getElementById('box')!
    const rich = doc.getElementById('rich')!
    const word = doc.createElement('b')
    rich.appendChild(word)
    for (const [where, caret, target] of [['the box itself', box, box], ['a word inside a rich box', rich, word]] as const) {
      page.activeElement = caret
      send('keydown', key(caret.id))
      send('pointerdown', { isTrusted: true, target })
      send('pointerup', { isTrusted: true })
      await wait(FRAME_MS * 3)
      expect(watch.typingNow(), `placing the caret in ${where}`).toBe(true)
    }
    // The caret in one box, the press in another.
    page.activeElement = box
    send('pointerdown', { isTrusted: true, target: doc.getElementById('line') })
    send('pointerup', { isTrusted: true })
    await wait(FRAME_MS + 1)
    expect(watch.typingNow(), 'a press in another box').toBe(false)
    watch.resetTypingForTests()
  })
})
