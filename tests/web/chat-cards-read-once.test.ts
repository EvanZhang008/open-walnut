/**
 * An open reads each reply for its thread cards once (experiment threads_chat_cards): the row that draws the
 * cards and the scan that keeps card rows out of a turn's fold (kept-cards.ts) take the same pieces, and a
 * reply the chat does not draw is not read. 2026-12-25: in a profile of an open the scan read every reply the
 * chat held, and each drawn one was read a second time by its row, in the task that puts the cards on screen.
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

import { installPanelDom } from './helpers/panel-dom'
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
const SID = 'sess-beds'
const TURNS = 100
const T0 = Date.parse('2026-04-01T06:00:00.000Z')
const at = (turn: number, k: number) => new Date(T0 + turn * 60_000 + k * 1000).toISOString()
const bed = (t: number, k: number) => `bed ${t} step ${k}.`
/** A hundred turns of a question and three replies; each reply is a card of one of three threads. */
const garden = (): FakeRow[] => Array.from({ length: TURNS }, (_, t) => [
  { role: 'user', msgId: `ask-${t}`, timestamp: at(t, 0), text: `What does bed ${t} need?` },
  ...[0, 1, 2].map((k) => {
    const id = `th-00000000aa0${k}`
    const words = `**Weeds are out.** The soil of ${bed(t, k)} It is dry a hand deep, so it gets water before the bulbs go in.`
    const open = `<walnut-card open="${id}"/>`, close = `<walnut-card thread="${id}" state="answered" latest="${bed(t, k)}"/>`
    return { role: 'assistant', msgId: `re-${t}-${k}`, timestamp: at(t, k + 1), text: words, hidden: `${open}\n${close}`, rawText: `${open}\n${words}\n\n${close}` }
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

describe('an open of a long chat drawn with thread cards', () => {
  it('reads each reply it draws once, and none it does not draw', async () => {
    const s = addSession(SID, 'long')
    net.histories.set(SID, garden())
    expect(writeView(viewKey(CHAT_CARDS_PAGE, CHAT_CARDS_NAME), s.taskId, 'cards')).toBe(true)
    await rig.setColumns([SID])
    await rig.rest()

    const drawn = new Set([...document.querySelectorAll('[data-message-id]')].map((el) => el.getAttribute('data-message-id')!))
    expect(document.querySelectorAll('[data-testid="chat-thread-card"]').length, 'its replies are drawn as cards').toBeGreaterThan(3)
    expect(drawn.size, 'the chat draws a part of what it holds').toBeLessThan(TURNS * 2)

    const times = new Map<string, number>()
    for (const raw of read.cut) times.set(raw, (times.get(raw) ?? 0) + 1)
    expect.soft([...times].filter(([, n]) => n > 1).map(([raw, n]) => `${n} times: ${/bed \d+ step \d/.exec(raw)?.[0]}`), 'read more than once').toEqual([])

    const readIds = new Set([...read.cut, ...read.lines].flatMap((text) => [...text.matchAll(/bed (\d+) step (\d)\./g)].map((m) => `re-${m[1]}-${m[2]}`)))
    expect(readIds.size).toBeGreaterThan(3)
    expect.soft([...readIds].filter((id) => !drawn.has(id)), 'read and not drawn').toEqual([])
    await rig.setColumns([])
  }, TEST_MS)
})
