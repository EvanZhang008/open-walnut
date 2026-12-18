/**
 * The wire from a key the person pressed to the held list, end to end, in the quick tier: the
 * listeners `installTypingWatch` puts on the document, the store's hold, and the app installing
 * the watch as it boots. Every other test of the hold tells the watch by hand (`typing.typed()`),
 * so with only those, taking the install out of main.tsx left every tier green and the list never
 * held again (review r1 B3).
 *
 * Also here, because they are about the same wire: a reader of the typing that mounts while a
 * burst ends (review r1 B1), and how often the provider's own body runs for a key and for a write
 * (review r1 N7, N8).
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadTypingStore, row, stamp, type FakeServer, type TypingStore } from '../helpers/typing-list-store'

const m = vi.hoisted(() => ({ server: { rows: [], ids: 0 } as FakeServer, handlers: new Map<string, (data: unknown) => void>() }))
vi.mock('@/api/ws', () => ({ wsClient: { state: 'connected', onConnectionChange: () => {}, offConnectionChange: () => {} } }))
vi.mock('@/hooks/useWebSocket', () => ({ useEvent: (name: string, fn: (data: unknown) => void) => { m.handlers.set(name, fn) } }))
vi.mock('@/utils/log', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('@/api/test-run', () => ({ forThisWindow: <T,>(t: T) => t }))
vi.mock('@/api/write-retry', () => ({ withWriteRetry: <T,>(fn: (opId: string) => Promise<T>) => fn('op') }))
vi.mock('@/components/org/handed-work-feed', () => ({ useHandedWorkFeed: () => {} }))
vi.mock('@/utils/task-pill-status', () => ({ startTaskPillStatus: () => ({ stop: () => {}, refresh: () => {} }) }))
vi.mock('@/stores/entity-label-store', () => ({ setTaskLabelFetcher: () => {}, syncTasks: () => {} }))
vi.mock('@/api/tasks', async () => (await import('../helpers/typing-list-store')).tasksApiMock(m))

const ROOT = join(import.meta.dirname, '..', '..')
const FRAME_MS = 16
let s: TypingStore
const titleOf = (id: string) => s.shown().find((t) => t.id === id)?.title
const write = (n: number, id = 't-3') => s.emit('task:updated', { task: row(id, { title: `step ${n}`, updated_at: stamp(n) }) })
const wait = (ms: number) => s.act(() => vi.advanceTimersByTimeAsync(ms).then(() => {}))

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] })
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(performance.now()), FRAME_MS) as unknown as number)
  m.server.rows = Array.from({ length: 12 }, (_, i) => row(`t-${i}`))
  m.server.ids = 0
  m.server.hold = null
  s = await loadTypingStore(m)
})
afterEach(async () => { await s.unmount(); vi.unstubAllGlobals(); vi.useRealTimers() })

describe('from a pressed key to the held list', () => {
  it('a keydown through the document holds the list only once the watch is installed', async () => {
    // Nothing installed: the key reaches the box, and nobody is told he types.
    await s.act(() => { s.realKey() })
    expect(s.boxText(), 'the box took the key').toBe('x')
    expect(s.typing.typingNow()).toBe(false)
    await s.act(() => { write(1) })
    expect(titleOf('t-3'), 'not held: nobody heard the key').toBe('step 1')

    s.typing.installTypingWatch()
    await s.act(() => { s.realKey() })
    expect(s.typing.typingNow(), 'the installed listener heard the key').toBe(true)
    const before = { ...s.draws }
    await s.act(() => { write(2) })
    expect(titleOf('t-3'), 'held while he types').toBe('step 1')
    expect({ page: s.draws.page - before.page, list: s.draws.list - before.list }).toEqual({ page: 0, list: 0 })
    await wait(s.typing.TYPING_QUIET_MS + 1)
    expect(titleOf('t-3'), 'shown once he paused').toBe('step 2')
  })

  // What the watch listens for is a case of its own: the one above is about a key reaching the
  // list, and was red on older sources only because this list was shorter then (review r2).
  it('the watch listens for keys, for the pointer going down, up and away, for the menu a press opens, and for the caret leaving, each in capture', () => {
    const ofTheWatch = () => s.docListeners().filter((l) => ['keydown', 'pointerdown', 'pointerup', 'pointercancel', 'contextmenu', 'focusout'].includes(l.type))
    expect(ofTheWatch(), 'nothing before it is installed').toEqual([])
    s.typing.installTypingWatch()
    const heard = ofTheWatch()
    expect(heard.map((l) => l.type).sort()).toEqual(['contextmenu', 'focusout', 'keydown', 'pointercancel', 'pointerdown', 'pointerup'])
    // Capture: the watch hears each before a handler of the app can stop it on its way.
    expect(heard.filter((l) => !l.capture), 'listeners that do not capture').toEqual([])
  })

  it('a key the page made itself, and a key outside every box, hold nothing', async () => {
    s.typing.installTypingWatch()
    await s.act(() => { s.realKey({ isTrusted: false }) })
    expect(s.typing.typingNow(), 'a key event made by code').toBe(false)
    await s.act(() => { s.realKey({ key: 'Shift' }) })
    expect(s.typing.typingNow(), 'a modifier alone').toBe(false)
  })

  it('the app installs the watch as it boots, before anything that can return early', () => {
    const main = readFileSync(join(ROOT, 'web/src/main.tsx'), 'utf8')
    const boot = main.slice(main.indexOf('function bootApp('))
    const at = boot.search(/^ {2}installTypingWatch\(\);$/m)
    expect(at, 'main.tsx: bootApp calls installTypingWatch() as a statement of its own, behind no condition').toBeGreaterThan(0)
    const early = boot.slice(0, at).split('\n').filter((line) => /^ {2}(if\b.*\breturn\b|return\b)/.test(line))
    expect(early, 'a return in bootApp ahead of installTypingWatch(): the watch must be installed on every boot').toEqual([])
  })
})

// Review r2 R2-1 and R2-4, through the page's own events.
describe('a press held down, and a new line in an editor', () => {
  it('a row held down for a second and a half stays as he pressed it while the server writes; what waited lands a frame after the release', async () => {
    s.typing.installTypingWatch()
    await s.act(() => { s.realKey() })
    await s.act(() => { s.realPointer('pointerdown') })
    await s.act(() => { write(1) })
    await wait(1_500)
    expect(s.typing.typingNow(), 'the pointer is still down').toBe(true)
    expect(titleOf('t-3'), 'nothing moved under it').toBe('T-3')
    await s.act(() => { s.realPointer('pointerup') })
    expect(titleOf('t-3'), 'the frame of the release: its click or drop is handled on the rows he pressed').toBe('T-3')
    await wait(FRAME_MS + 1)
    expect(titleOf('t-3'), 'one frame later').toBe('step 1')
  })

  // Review r3: a right press outside the text on macOS opens the system's menu, which takes the
  // release. No pointerup comes, and the list waited for the press's limit, ten seconds.
  it('a right press whose release the system\'s menu took lets what waited land a frame after the menu opened', async () => {
    s.typing.installTypingWatch()
    await s.act(() => { s.realKey() })
    await s.act(() => { write(1) })
    await s.act(() => { s.realPointer('pointerdown') })
    await s.act(() => { s.realPointer('contextmenu') })
    expect(titleOf('t-3'), 'the frame of the press: the menu is for the row he pressed').toBe('T-3')
    await wait(FRAME_MS + 1)
    expect(s.typing.typingNow()).toBe(false)
    expect(titleOf('t-3'), 'one frame later').toBe('step 1')
  })

  it('a new line in the note editor goes on holding, though the editor prevented the key\'s default', async () => {
    const note = s.doc.createElement('div')
    note.className = 'tiptap ProseMirror'
    Object.defineProperty(note, 'isContentEditable', { value: true })
    s.doc.body.appendChild(note)
    s.typing.installTypingWatch()
    await s.act(() => { s.realKey({ target: note }) })
    await s.act(() => { write(1) })
    await s.act(() => { s.realKey({ target: note, key: 'Enter', keyCode: 13, defaultPrevented: true }) })
    await wait(FRAME_MS * 3)
    expect(s.typing.typingNow(), 'he types on').toBe(true)
    expect(titleOf('t-3'), 'held through the new line').toBe('T-3')
    // Enter in a box of one line leaves, as before.
    await s.act(() => { s.realKey({ key: 'Enter', keyCode: 13, defaultPrevented: true }) })
    await wait(FRAME_MS + 2)
    expect(s.typing.typingNow()).toBe(false)
    expect(titleOf('t-3')).toBe('step 1')
  })
})

describe('the provider\'s own body', () => {
  it('runs once for the key that starts a burst and not at all for the keys after it, a write waiting or not', async () => {
    const first = s.draws.provider
    await s.act(() => { s.key() })
    expect(s.draws.provider - first, 'the first key: the provider learns he types').toBe(1)
    const quiet = s.draws.provider
    for (let i = 0; i < 4; i++) { await s.act(() => { s.key() }); await wait(60) }
    expect(s.draws.provider - quiet, 'four more keys, nothing waiting').toBe(0)
    await s.act(() => { write(1) })
    const waiting = s.draws.provider
    for (let i = 0; i < 4; i++) { await s.act(() => { s.key() }); await wait(60) }
    expect(s.draws.provider - waiting, 'four keys with a write held').toBe(0)
    expect(titleOf('t-3')).toBe('T-3')
    await wait(s.typing.TYPING_QUIET_MS + 1)
    expect(titleOf('t-3')).toBe('step 1')
  })

  it('runs once for a list write when nobody types', async () => {
    const before = s.draws.provider
    await s.act(() => { write(1) })
    expect(titleOf('t-3')).toBe('step 1')
    expect(s.draws.provider - before, 'one write, one run of the provider').toBe(1)
  })
})

/**
 * `socket task write drawn late` is the line real use is read by to find list writes the page was
 * slow to draw. A write the typing held on purpose is not one. Until 2026-12-18 any key that came
 * after a write made it count as held, so a write that had already waited over a second with
 * nobody typing said nothing once he typed (review r1 N10). Whether the typing held it is what he
 * was doing the moment it came; its lateness is how long it then waited with nobody typing.
 */
describe('the line for a list write drawn late', () => {
  // The mocked log is one object for the whole file: each case starts with none of an earlier case's lines.
  const warned = async () => vi.mocked((await import('../../web/src/utils/log')).log.warn)
  const lateLines = async () => (await warned()).mock.calls.filter((call) => call[1] === 'socket task write drawn late').map((call) => (call[2] as { lateMs: number }).lateMs)
  beforeEach(async () => {
    (await warned()).mockClear()
    Object.defineProperty(s.doc, 'visibilityState', { value: 'visible', configurable: true })
    // The page has been open a moment: no write of a real page comes at the clock's zero, where "no key yet" is also 0.
    await wait(40)
  })
  const typeFor = async (ms: number) => { for (let t = 0; t < ms; t += 300) { await wait(300); await s.act(() => { s.key() }) } }

  it('a write that waited over a second with nobody typing says so, though a key came before it was drawn', async () => {
    // The write waits undrawn for 1.2 s (the page was busy), then he starts to type and it is held from there.
    await s.act(async () => { write(1); await vi.advanceTimersByTimeAsync(1_200); s.key() })
    expect(titleOf('t-3'), 'held by the typing that began after it').toBe('T-3')
    await wait(s.typing.TYPING_QUIET_MS + 1)
    expect(titleOf('t-3')).toBe('step 1')
    const lines = await lateLines()
    expect(lines.length, 'one line for the write').toBe(1)
    expect(lines[0], 'how long it waited before he typed, not how long the typing then held it').toBeGreaterThanOrEqual(1_200)
    expect(lines[0]).toBeLessThan(1_300)
  })

  it('a write drawn late with no key at all says how late', async () => {
    await s.act(async () => { write(1); await vi.advanceTimersByTimeAsync(1_500) })
    expect(titleOf('t-3')).toBe('step 1')
    const lines = await lateLines()
    expect(lines.length).toBe(1)
    expect(lines[0]).toBeGreaterThanOrEqual(1_500)
  })

  it('no line for a write that came while he typed, nor for one a burst took over within the second', async () => {
    await s.act(() => { s.key() })
    await s.act(() => { write(1) })
    await typeFor(1_800)
    await wait(s.typing.TYPING_QUIET_MS + 1)
    expect(titleOf('t-3'), 'held for the burst, then shown').toBe('step 1')
    // With nobody typing, 100 ms before a burst of two seconds: it waited 100 ms, the typing held the rest.
    await s.act(async () => { write(2); await vi.advanceTimersByTimeAsync(100); s.key() })
    await typeFor(1_800)
    await wait(s.typing.TYPING_QUIET_MS + 1)
    expect(titleOf('t-3')).toBe('step 2')
    expect(await lateLines()).toEqual([])
  })
})

/**
 * A reader of the typing (the provider, Home's own hold) can mount at any moment of a burst. Its
 * first draw reads whether he types, its effect joins the readers later, and the burst can end in
 * between: such a reader, told of nothing, stayed "typing" until some later burst ended, and held
 * everything with it. Each seed mounts readers at chosen moments of chosen bursts; in the end
 * every reader says what the watch says.
 */
describe('a reader that mounts at any moment of a burst', () => {
  const rnd = (seed: number) => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32 }
  const SEEDS = process.env.TYPING_SEED ? [Number(process.env.TYPING_SEED)] : Array.from({ length: 16 }, (_, i) => i + 1)

  async function mountReader(during: () => void) {
    const { createElement, act, useLayoutEffect } = s.React
    const { createRoot } = await import('../../web/node_modules/react-dom/client.js')
    const { useTyping } = await import('../../web/src/hooks/useHeldWhileTyping')
    const says = { typing: null as boolean | null }
    function Reader() {
      const typing = useTyping()
      // What it committed, and, between its draw and the effect that joins it to the readers
      // (a layout effect runs before every passive one), what the test does to the burst.
      useLayoutEffect(() => { says.typing = typing })
      useLayoutEffect(() => { during() }, [])
      return null
    }
    const host = s.doc.createElement('div')
    s.doc.body.appendChild(host)
    const root = createRoot(host as unknown as Element)
    await act(async () => { root.render(createElement(Reader)) })
    return { says, unmount: () => act(async () => { root.unmount() }) }
  }

  it('a burst that ends between a reader\'s first draw and its effect leaves it not typing', async () => {
    await s.act(() => { s.key() })
    const reader = await mountReader(() => { vi.advanceTimersByTime(s.typing.TYPING_QUIET_MS + 1) })
    await wait(FRAME_MS + 1)
    expect(s.typing.typingNow()).toBe(false)
    expect(reader.says.typing, 'drawn typing, and the burst ended before it joined the readers').toBe(false)
    await reader.unmount()
  })

  it.each(SEEDS)('seed %i: every reader ends up saying what the watch says', async (seed) => {
    const next = rnd(seed)
    const readers: Array<Awaited<ReturnType<typeof mountReader>>> = []
    for (let step = 0; step < 12; step++) {
      const roll = next()
      if (roll < 0.35) await s.act(() => { s.key() })
      else if (roll < 0.5) await s.act(() => { s.typing.leftText() })
      else if (roll < 0.75) {
        // Mount: nothing, a key, or the burst's end falls between its draw and its effect.
        const between = next()
        readers.push(await mountReader(() => {
          if (between < 0.34) return
          if (between < 0.67) s.typing.typed()
          else vi.advanceTimersByTime(s.typing.TYPING_QUIET_MS + 1)
        }))
      } else await wait(Math.floor(next() * (s.typing.TYPING_QUIET_MS + 400)))
      for (const [i, r] of readers.entries()) {
        // A release is a transition a key may take back; what must hold at every step is the end state below.
        if (!s.typing.typingNow()) continue
        expect(r.says.typing, `seed ${seed}, step ${step}: reader ${i} while he types`).toBe(true)
      }
    }
    await wait(s.typing.TYPING_QUIET_MS + FRAME_MS + 2)
    expect(s.typing.typingNow()).toBe(false)
    for (const [i, r] of readers.entries()) expect(r.says.typing, `seed ${seed}: reader ${i} once the typing ended (TYPING_SEED=${seed} runs it alone)`).toBe(false)
    for (const r of readers) await r.unmount()
  })
})
