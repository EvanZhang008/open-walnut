/**
 * The full read of a chat just opened leaves the row the reader reads where it is.
 *
 * A chat opens on its first screen (the newest rows, from a snapshot) and its full read comes after.
 * The first screen can start in the middle of a turn: that a person's message opened it is not known
 * then, so a question the agent asked in it waits in a shut fold (fold-rows.ts `afterPerson`). The
 * full read brings that message, and the question stands in the open from the commit that lands it.
 * That commit once held nobody's place, so a reader who
 * had scrolled up a little lost the row by all of their height (380 px in
 * chat-full-read-steps.spec.ts, which is red on it too, and runs in a browser).
 *
 * fold-reader-hold.test.ts checks the rule that tells a row came out (`letOut`); this checks that
 * the chat asks it and the row stays, with no browser.
 *
 * Real: SessionPanel and SessionChatHistory (helpers/panel-rig.ts), over a box laid out here: a
 * message ROW px tall, a fold's line LINE px, the box BOX px.
 */
import { afterAll, beforeAll, expect, it, vi } from 'vitest'

vi.mock('@/api/ws', async () => ({ wsClient: (await import('./helpers/panel-net')).wsClient }))
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))

import { installPanelDom } from './helpers/panel-dom'
import { addSession, net, resetNet, type FakeRow } from './helpers/panel-net'
import { advance, holdTimers, releaseTimers } from './helpers/panel-clock'
import { loadPanelModules, mountPanelRig, STEP_SPAN_MS, type PanelRig } from './helpers/panel-rig'
import { act } from '../../web/node_modules/react/index.js'

vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-04-01T09:29:58.000Z') })
holdTimers(STEP_SPAN_MS)
installPanelDom()
await loadPanelModules()

const TEST_MS = 240_000
const SID = 'sess-garden-first-screen'
const ROW = 100
const LINE = 30
const BOX = 450
const ROWS = 120
/** The first screen: the last 20 rows of the turn row 40 began, and the turn row 100 began. */
const SCREEN = 40
const ASKED = new Set([0, 40, 100])
const at = (k: number) => new Date(Date.parse('2026-04-01T08:00:00.000Z') + k * 1000).toISOString()
const said = (k: number) => ASKED.has(k) ? `What does bed ${k} need?` : `Step ${k}: pull the weeds by hand. ${'and carry them to the heap by the gate '.repeat(12)}`

/** In the turn the first screen starts in, every other row is a question to the person, which they answered. */
const asks = (k: number) => k > 40 && k < 100 && k % 2 === 0
const toolsOf = (k: number): Pick<FakeRow, 'tools'> => asks(k) ? { tools: [{ name: 'AskUserQuestion', toolUseId: `ask-${k}`, result: 'The mint.', input: { questions: [{ question: `What goes in bed ${k}?`, header: 'Bed', multiSelect: false, options: [{ label: 'The mint.', description: '' }, { label: 'The thyme.', description: '' }] }] } }] } : {}

const historyBox = () => rig.panel(`home:${SID}`)?.querySelector<HTMLElement>('.session-history') ?? null
const UNIT = '[data-message-id], [data-row-keys], [data-testid="turn-fold"]'
let scrolled = 0
/** Every row's top and foot from the top of the content, in the order they stand. */
function layout(box: Element): { at: Map<Element, { top: number; bottom: number }>; height: number } {
  const places = new Map<Element, { top: number; bottom: number }>()
  let y = 0
  for (const el of box.querySelectorAll(UNIT)) {
    if (el.parentElement?.closest(UNIT)) continue
    const h = el.matches('[data-testid="turn-fold"]') ? LINE : ROW
    places.set(el, { top: y, bottom: y + h })
    y += h
  }
  return { at: places, height: y }
}
function installLayout(): void {
  const proto = (globalThis as unknown as { window: { Element: { prototype: object } } }).window.Element.prototype
  const isBox = (el: Element) => el.classList?.contains('session-history')
  const plain = (proto as { getBoundingClientRect: () => DOMRect }).getBoundingClientRect
  const rect = (top: number, bottom: number) => ({ x: 0, y: top, left: 0, right: 800, width: 800, top, bottom, height: bottom - top }) as DOMRect
  Object.assign(proto, { getBoundingClientRect(this: Element) {
    if (isBox(this)) return rect(0, BOX)
    const box = this.closest?.('.session-history')
    if (!box) return plain.call(this)
    const { at: places } = layout(box)
    const own = [...places].filter(([el]) => el === this || el.contains(this) || this.contains(el)).map(([, p]) => p)
    return own.length ? rect(own[0]!.top - scrolled, own.at(-1)!.bottom - scrolled) : rect(0, 0)
  } })
  const dim = (name: string, of: (el: Element) => number) => {
    const was = Object.getOwnPropertyDescriptor(proto, name)?.get
    Object.defineProperty(proto, name, { configurable: true, get(this: Element) { return isBox(this) ? of(this) : was?.call(this) ?? 0 } })
  }
  // No line of text has a place here, so the line anchor finds none to keep: it hears resizes, and
  // the rows of one commit are the row hold's to keep (fold-reader-hold.ts).
  Object.assign(globalThis, { NodeFilter: { SHOW_ELEMENT: 1, SHOW_TEXT: 4, FILTER_ACCEPT: 1, FILTER_REJECT: 2, FILTER_SKIP: 3 } })
  Object.assign(document, { createTreeWalker: () => ({ nextNode: () => null }) })
  dim('clientHeight', () => BOX)
  dim('scrollHeight', (el) => Math.max(BOX, layout(el).height))
  Object.defineProperty(proto, 'scrollTop', { configurable: true,
    get(this: Element) { return isBox(this) ? scrolled : 0 },
    set(this: Element, v: number) { if (isBox(this)) scrolled = Math.min(Math.max(0, v), Math.max(BOX, layout(this).height) - BOX) } })
}

let rig: PanelRig
beforeAll(async () => {
  resetNet()
  rig = await mountPanelRig({ columns: [] })
  installLayout()
}, TEST_MS)
afterAll(async () => {
  await rig?.unmount()
  releaseTimers()
  vi.useRealTimers()
})

it('rows the full read lets out of a fold above the reader leave their row where it is', async () => {
  const rows = Array.from({ length: ROWS }, (_, k): FakeRow => ({ role: ASKED.has(k) ? 'user' : 'assistant', msgId: `${SID}-m${k}`, timestamp: at(k), text: asks(k) ? '' : said(k), rawText: asks(k) ? '' : said(k), ...toolsOf(k) }))
  addSession(SID, SID)
  net.histories.set(SID, rows)
  net.long.set(SID, { tail: ROWS, older: 0, screen: rows.slice(-SCREEN) })
  let land!: () => void
  const landed = new Promise<void>((r) => { land = r })
  net.hold = (url) => (/\/history\b/.test(url) && !url.includes('source=streams') ? landed : undefined)
  await rig.setColumns([SID])
  await act(async () => { await advance(1_000) })

  const row = (k: number) => historyBox()!.querySelector(`[data-message-id="${SID}-m${k}"]`)
  const question = (k: number) => historyBox()!.querySelector(`[data-row-keys~="t:ask-${k}"]`)
  const top = (k: number) => row(k)!.getBoundingClientRect().top
  expect(row(110), 'the first screen is drawn').not.toBeNull()
  expect(question(90), 'and the questions of the turn it starts in wait in a fold').toBeNull()

  // He scrolls up in the first screen, away from the end.
  const box = historyBox()!
  const Ev = (globalThis as unknown as { Event: typeof Event }).Event
  await act(async () => {
    box.dispatchEvent(Object.assign(new Ev('wheel', { bubbles: true }), { deltaY: -700 }))
    box.scrollTop = scrolled - 700
    box.dispatchEvent(new Ev('scroll'))
    await advance(1_000)
  })
  // The clock stands still here: his scroll is over, so the older rows may be drawn.
  vi.setSystemTime(Date.now() + 10_000)
  const before = top(110)
  expect(before, 'the row he reads is on screen').toBeGreaterThanOrEqual(0)
  expect(before).toBeLessThan(BOX)

  land()
  const seen: number[] = []
  for (let ms = 0; ms < 3_000 && !row(41); ms++) {
    await act(async () => { await advance(1) })
    if (top(110) !== seen.at(-1)) seen.push(top(110))
  }
  expect(question(90), 'the full read lets those questions out').not.toBeNull()
  expect(row(41), 'and the older rows are drawn').not.toBeNull()
  expect(seen, `row 110 stood ${before} px from the top`).toEqual([before])
}, TEST_MS)
