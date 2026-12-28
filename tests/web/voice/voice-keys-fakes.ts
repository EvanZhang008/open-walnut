/**
 * The fake page the tests of the voice keys' watcher run on (web/src/voice/voice-keys-seen.ts):
 * voice-keys-seen.test.ts (the hit test, its timing, what it costs) and voice-keys-under.test.ts
 * (a notice of the corner over the keys, a layer of the phone).
 *
 * Boxes and what lies at a point are what each test says. The timing runs on the test's clock, a
 * frame being a 16 ms timer. Invented garden data.
 */
import { afterEach, beforeEach, vi } from 'vitest'

const store = () => {
  const fns = new Set<() => void>()
  return { fns, subscribe: (fn: () => void) => { fns.add(fn); return () => { fns.delete(fn) } }, changed: () => { for (const fn of [...fns]) fn() } }
}
/** What is full screen (hooks/fullscreen-owner.ts): `changed` tells the watcher. */
export const fullscreen = store()
/** The phone's layers (hooks/usePhoneOverlayHistory.ts): their ids, bottom first, and the top one's element when it hands one over. */
export const phoneLayers = Object.assign(store(), { ids: [] as string[], top: null as unknown })
/** The dialogs and viewers open (hooks/useModalOverlay.ts), and whether the window is laid out as a phone's. */
export const modals = Object.assign(store(), { count: 0 })
export const layout = { phone: false }
/** A press being served (utils/press-served.ts): what asks to run waits until `release`. */
export const served = {
  held: false,
  waiting: new Map<unknown, () => void>(),
  asked: [] as string[],
  release() { served.held = false; const due = [...served.waiting.values()]; served.waiting.clear(); for (const run of due) run() },
}

/** The window and the document, as far as the watcher asks them. */
export const win = Object.assign(new EventTarget(), { innerWidth: 1440, innerHeight: 900 })
export const doc = Object.assign(new EventTarget(), {
  visibilityState: 'visible' as 'visible' | 'hidden',
  /** What lies at a point, top-most first, and how often it was asked. */
  at: [] as unknown[],
  hitTests: 0,
  elementsFromPoint(_x: number, _y: number) { doc.hitTests++; return doc.at },
})
Object.assign(globalThis, {
  window: win, document: doc,
  requestAnimationFrame: (fn: () => void) => setTimeout(fn, 16),
  cancelAnimationFrame: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
})

/**
 * The watcher, loaded on the fakes above. Called while a test file is collected, where no hook
 * limit applies (before-all-cold-import-ratchet.test.ts).
 */
export async function loadWatcher() {
  vi.doMock('@/hooks/fullscreen-owner', () => ({ subscribeFullscreen: fullscreen.subscribe }))
  vi.doMock('@/hooks/usePhoneOverlayHistory', () => ({
    subscribePhoneOverlays: phoneLayers.subscribe,
    phoneOverlayIds: () => phoneLayers.ids,
    topPhoneOverlayElement: () => phoneLayers.top,
  }))
  vi.doMock('@/hooks/useModalOverlay', () => ({ subscribeModalOverlays: modals.subscribe, modalOverlayCount: () => modals.count }))
  vi.doMock('@/hooks/usePhoneLayout', () => ({ isPhoneLayout: () => layout.phone }))
  // The page's second clock (utils/working-clock.ts), as a plain timer on the test's clock.
  vi.doMock('@/utils/working-clock', () => ({
    subscribeWorkingSecond: (_start: number, told: () => void) => {
      const timer = setInterval(told, 1_000)
      return () => clearInterval(timer)
    },
  }))
  vi.doMock('@/utils/press-served', () => ({
    whenPressServed: (pass: string, key: unknown, run: () => void) => {
      served.asked.push(pass)
      if (served.held) served.waiting.set(key, run)
      else run()
    },
  }))
  return import('../../../web/src/voice/voice-keys-seen')
}

export interface Fake { name: string; closest: (sel: string) => unknown; matches: (sel: string) => boolean; contains: (other: unknown) => boolean }
/** Anything on the page that is no part of the corner stack: a sheet, a mask, a menu. */
export function thing(name: string): Fake {
  const el: Fake = { name, closest: () => null, matches: () => false, contains: (other) => other === el }
  return el
}
/** The corner stack's own box: it holds the slots and draws nothing. */
export const stackBox: Fake = { ...thing('the corner stack'), matches: (sel) => sel === '.corner-stack, .corner-slot' }
/** One kind's slot in the stack (`voice`: the voice card's own), whether it draws a notice now, and what it holds. */
export function slotOf(kind: 'voice' | 'toasts' | 'waiting', shows = true) {
  const holds = new Set<unknown>()
  const slot = {
    ...thing(`the ${kind} slot`),
    isConnected: true,
    offsetHeight: shows ? 64 : 0,
    holds,
    matches: (sel: string) => sel === '.corner-stack, .corner-slot',
    closest: (sel: string): unknown => (sel === '.corner-slot' || (sel === '.corner-slot-voice' && kind === 'voice') ? slot : null),
    contains: (other: unknown) => other === slot || holds.has(other),
  }
  return slot
}
/** A notice in a slot: the voice card in the voice slot, a card that waits for an answer, a toast. */
export function notice(name: string, slot: ReturnType<typeof slotOf>): Fake {
  const el: Fake = { ...thing(name), closest: (sel) => slot.closest(sel) }
  slot.holds.add(el)
  return el
}
/** A part of a notice: one of its keys (a button: Later, Deny), or a field its words are typed into. */
export function partOf(slot: ReturnType<typeof slotOf>, kind: 'key' | 'field'): Fake {
  const el: Fake = {
    ...thing(`a ${kind} of ${slot.name}`),
    closest: (sel) => (kind === 'key' && sel.split(', ').includes('button') ? el : slot.closest(sel)),
  }
  slot.holds.add(el)
  return el
}

/** The composer's voice keys: a box, a close key inside, and whether they are on the page. */
export function voiceKeys(box = { left: 1200, top: 840, width: 120, height: 32 }) {
  const close = { ...thing('voice-close'), focused: 0, focus() { close.focused++ } }
  const orb = thing('voice-orb')
  const keys = {
    ...thing('voice-keys'),
    isConnected: true,
    box,
    reads: 0,
    ownerDocument: doc,
    getBoundingClientRect() { keys.reads++; return { ...keys.box, right: keys.box.left + keys.box.width, bottom: keys.box.top + keys.box.height } },
    contains: (other: unknown) => other === keys || other === close || other === orb,
    querySelector: (sel: string) => (sel === '[data-testid="voice-close"]' ? close : null),
  }
  return { keys, el: keys as unknown as HTMLElement, close, orb }
}

/** A press that ends on `target` (the window hears it first, as on the page); `click` is what a key makes of one. */
export function press(target: unknown = null, type: 'pointerup' | 'keyup' | 'click' = 'pointerup'): void {
  const event = new Event(type)
  Object.defineProperty(event, 'target', { value: target })
  win.dispatchEvent(event)
}

export const pass = (ms: number) => vi.advanceTimersByTime(ms)

type Watcher = Awaited<ReturnType<typeof loadWatcher>>
let disarm: Array<() => void> = []
/**
 * A panel's watcher, armed as an open conversation arms it: what it said, in order (`said`), and
 * with each whether a notice of the corner alone lay over the keys (`under`).
 */
export function armed(watchVoiceKeys: Watcher['watchVoiceKeys'], el: HTMLElement | null) {
  const said: boolean[] = []
  const under: boolean[] = []
  const w = watchVoiceKeys((seen, underNotice) => { said.push(seen); under.push(underNotice) })
  w.ref(el)
  w.arm(true)
  disarm.push(() => w.arm(false))
  return { w, said, under }
}

/** The test's clock and a clean page for each test of the file that calls it. */
export function onFakePage(): void {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance', 'Date'] })
    Object.assign(win, { innerWidth: 1440, innerHeight: 900 })
    Object.assign(doc, { visibilityState: 'visible', at: [], hitTests: 0 })
    Object.assign(served, { held: false, asked: [] })
    Object.assign(phoneLayers, { ids: [], top: null })
    modals.count = 0
    layout.phone = false
    served.waiting.clear()
  })
  afterEach(() => {
    for (const off of disarm) off()
    disarm = []
    vi.useRealTimers()
  })
}
