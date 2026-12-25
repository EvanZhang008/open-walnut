/**
 * An open reads each reply for its thread cards once (experiment threads_chat_cards): the row that draws the
 * cards and the scan that keeps card rows out of a turn's fold (kept-cards.ts) take the same pieces, and a
 * reply the chat does not draw is not read. 2026-12-25: in a profile of an open the scan read every reply the
 * chat held, and each drawn one was read a second time by its row, in the task that puts the cards on screen.
 * The same as the reader goes up: rows opened above are read once each, and those drawn before not again.
 *
 * What is counted is the reading of a text, never a time. Real: SessionPanel, SessionChatHistory and their
 * hooks. Stand-in: the server (helpers/panel-net.ts). Invented garden data.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

/** Every text cut into its cards, in order; every text whose card lines were read for the scan. */
const read = vi.hoisted(() => ({ cut: [] as string[], lines: [] as string[] }))
vi.mock('@/api/ws', async () => ({ wsClient: (await import('./helpers/panel-net')).wsClient }))
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))
vi.mock('../../src/lib/card-chat-pieces', async (orig) => {
  const real = await orig<typeof import('../../src/lib/card-chat-pieces')>()
  return { ...real, chatCards: (raw: string, streaming?: boolean) => { read.cut.push(raw); return real.chatCards(raw, streaming) } }
})
vi.mock('../../src/lib/card-tag', async (orig) => {
  const real = await orig<typeof import('../../src/lib/card-tag')>()
  return { ...real, readCardTags: (...a: Parameters<typeof real.readCardTags>) => { read.lines.push(a[0]); return real.readCardTags(...a) } }
})

import { click, installPanelDom } from './helpers/panel-dom'
import { addSession, net, resetNet, type FakeRow } from './helpers/panel-net'
import { holdTimers, releaseTimers } from './helpers/panel-clock'
import { STEP_SPAN_MS, type PanelRig } from './helpers/panel-rig'

vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-04-01T09:29:58.000Z') })
holdTimers(STEP_SPAN_MS)
installPanelDom()
const { loadPanelModules, mountPanelRig } = await import('./helpers/panel-rig')
await loadPanelModules()
const { CHAT_CARDS_NAME, CHAT_CARDS_PAGE } = await import('../../web/src/components/sessions/chat-cards-mode')
const { viewKey, writeView } = await import('../../web/src/utils/view-memory')

const TEST_MS = 240_000
const TURNS = 100
const T0 = Date.parse('2026-04-01T06:00:00.000Z')
const at = (turn: number, k: number) => new Date(T0 + turn * 60_000 + k * 1000).toISOString()
const bed = (t: number, k: number) => `bed ${t} step ${k}.`
/** A hundred turns of a question and three replies, on the beds from `first` on; each reply is a card of one of three threads. */
const garden = (first: number): FakeRow[] => Array.from({ length: TURNS }, (_, n) => first + n).map((t) => [
  { role: 'user', msgId: `ask-${t}`, timestamp: at(t - first, 0), text: `What does bed ${t} need?` },
  ...[0, 1, 2].map((k) => {
    const id = `th-00000000aa0${k}`
    const words = `**Weeds are out.** The soil of ${bed(t, k)} It is dry a hand deep, so it gets water before the bulbs go in.`
    const open = `<walnut-card open="${id}"/>`, close = `<walnut-card thread="${id}" state="answered" latest="${bed(t, k)}"/>`
    return { role: 'assistant', msgId: `re-${t}-${k}`, timestamp: at(t - first, k + 1), text: words, hidden: `${open}\n${close}`, rawText: `${open}\n${words}\n\n${close}` }
  }),
]).flat()

let rig: PanelRig
beforeAll(async () => {
  resetNet()
  net.experimental = { threads: true, threads_chat_cards: true, chat_hidden_parts: false }
  rig = await mountPanelRig({ columns: [] })
}, TEST_MS)
afterAll(async () => {
  await rig?.unmount()
  releaseTimers()
  vi.useRealTimers()
})

/** A chat of its own beds, so no text of it was read before, opened and at rest. */
async function open(sid: string, first: number): Promise<void> {
  const s = addSession(sid, 'long')
  net.histories.set(sid, garden(first))
  expect(writeView(viewKey(CHAT_CARDS_PAGE, CHAT_CARDS_NAME), s.taskId, 'cards')).toBe(true)
  read.cut.length = 0; read.lines.length = 0
  await rig.setColumns([sid])
  await rig.rest()
}
const drawnIds = () => new Set([...document.querySelectorAll('[data-message-id]')].map((el) => el.getAttribute('data-message-id')!))
const cardsDrawn = () => document.querySelectorAll('[data-testid="chat-thread-card"]').length
/** The replies these texts are of, one entry a text. */
const repliesOf = (texts: string[]) => texts.flatMap((text) => [...text.matchAll(/bed (\d+) step (\d)\./g)].slice(0, 1).map((m) => `re-${m[1]}-${m[2]}`))
const moreThanOnce = (ids: string[]) => [...new Set(ids.filter((id, i) => ids.indexOf(id) !== i))]

describe('a long chat drawn with thread cards', () => {
  it('its open reads each reply it draws once, and none it does not draw', async () => {
    await open('sess-beds', 0)
    const drawn = drawnIds()
    expect(cardsDrawn(), 'its replies are drawn as cards').toBeGreaterThan(3)
    expect(drawn.size, 'the chat draws a part of what it holds').toBeLessThan(TURNS * 2)

    expect(repliesOf(read.cut).length).toBeGreaterThan(3)
    expect.soft(moreThanOnce(repliesOf(read.cut)), 'read more than once').toEqual([])
    expect.soft([...new Set(repliesOf([...read.cut, ...read.lines]))].filter((id) => !drawn.has(id)), 'read and not drawn').toEqual([])
    await rig.setColumns([])
  }, TEST_MS)

  it('rows opened above are read once each, and the replies drawn before are not read again', async () => {
    await open('sess-more-beds', TURNS)
    const before = drawnIds()
    const cards = cardsDrawn()
    read.cut.length = 0; read.lines.length = 0

    // As a reader does: up to the top of the rows drawn, then the key there that opens the ones above.
    const box = document.querySelector('.session-history')!
    const key = [...box.querySelectorAll('button')].find((b) => b.textContent === 'Load earlier turns')!
    await rig.run(() => { box.dispatchEvent(Object.assign(new Event('wheel', { bubbles: true }), { deltaY: -400 })); click(key) })

    const drawn = drawnIds()
    const opened = [...drawn].filter((id) => id.startsWith('re-') && !before.has(id))
    expect(opened.length, 'the window grew by some turns').toBeGreaterThan(3)
    expect([...before].filter((id) => !drawn.has(id)), 'the rows drawn before are still drawn').toEqual([])
    expect(cardsDrawn() - cards, 'the replies opened above are cards').toBe(opened.length)
    expect.soft(repliesOf(read.cut).sort(), 'each reply opened above, once, and no other').toEqual(opened.sort())
    expect.soft(repliesOf(read.lines).filter((id) => !opened.includes(id)), 'card lines read again').toEqual([])
    await rig.setColumns([])
  }, TEST_MS)
})
