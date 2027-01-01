/**
 * A chat whose messages the page holds is drawn with them: each message row draws in the commit
 * that mounts the chat, and never again for the open.
 *
 * A page switch mounts the chats of the page it shows anew. Their messages are in the memory cache
 * (web/src/cache/session-cache.ts), and the history hook used to hand them over from an effect:
 * the switch committed each chat empty, then drew the whole history and every row in one piece
 * after it, before the first frame. A budget of "rows drawn after the mount"
 * (tests/e2e/browser/page-switch-working-draws.ts) then counted how many rows the chats show, and
 * went red when a change of the folds left more of them on screen, with no row drawn twice.
 * The hook now starts from the cached copy (web/src/hooks/useSessionHistory.ts).
 *
 * Held by counts, on the rig of tests/web/session-panel-draws.test.ts (real React, the app's own
 * providers, a fake server), for whatever number of rows a chat shows:
 *  - the commit that mounts the chat drew every row it shows, once each;
 *  - no row draws in any commit after it: not for the hook's load, not for the server's answer that
 *    says the same, not for what the panel measures or reads once it is mounted.
 *
 * The rows are drawn with their load still on its way (tests/web/history-first-draw-load.test.ts), and
 * what the open decides once waits for it:
 *  - a reading place kept above the rows the page holds has the older rows asked for;
 *  - a phone lands by the rows the server answers with, not by the copy it opened from. Where it
 *    lands is for a browser (tests/e2e/browser/chat-opened-from-memory-place.spec.ts).
 *
 * The chat's box and what stands in it then mount in ONE commit, so a part inside the box cannot
 * read the box's ref in its layout effect: the last test holds the question map to that (before the
 * change it is red only because the map did not hand out that measure).
 */
import { afterAll, beforeAll, expect, it, vi } from 'vitest'

vi.mock('@/api/ws', async () => ({ wsClient: (await import('./helpers/panel-net')).wsClient }))
const said = vi.hoisted(() => ({ hear: null as ((line: string) => void) | null }))
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: (_from: string, line: string) => { said.hear?.(line) }, warn: () => {}, error: () => {} } }))

import { hearCommits } from './helpers/commit-read'
import { installPanelDom, resize, setBox, setMedia } from './helpers/panel-dom'
import { addSession, net, resetNet } from './helpers/panel-net'
import { holdTimers, releaseTimers } from './helpers/panel-clock'
import type { PanelRig } from './helpers/panel-rig'

const HOME = 'sess-garden-home'
const NODE = 'sess-garden-node'
const LONG = 'sess-garden-long'
const ABOVE = 'sess-garden-above'
const PHONE = 'sess-garden-phone'
const ROWS = `SessionMessageBubble@`

vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-17T10:29:58.000Z') })
// Before react-dom is imported, which the rig's own file does (helpers/commit-read.ts).
let onCommit: (() => void) | null = null
const stopHearing = hearCommits(() => onCommit?.())
const { loadPanelModules, mountPanelRig, STEP_SPAN_MS } = await import('./helpers/panel-rig')
holdTimers(STEP_SPAN_MS)
installPanelDom()
await loadPanelModules()

let rig: PanelRig

beforeAll(async () => {
  resetNet()
  addSession(HOME, 'tomato'); addSession(NODE, 'leek'); addSession(LONG, 'chard')
  // A chat of another length: the rule is not about one number of rows.
  net.histories.set(LONG, Array.from({ length: 16 }, (_, i) => ({
    role: i % 2 ? 'assistant' : 'user', msgId: `${LONG}-m${i}`, timestamp: new Date(Date.UTC(2026, 11, 17, 8, i)).toISOString(),
    text: i % 2 ? `Bed ${i} is watered.` : `Is bed ${i + 1} watered?`,
  })))
  rig = await mountPanelRig({ columns: [HOME] })
})

afterAll(async () => {
  onCommit = null
  await rig?.unmount()
  stopHearing()
  releaseTimers()
  vi.useRealTimers()
})

/** The rows of one chat drawn so far, by the counter the rows keep (render-count.ts). */
const drawn = (sid: string) => (globalThis as unknown as { __walnutRenderCounts: Record<string, number> }).__walnutRenderCounts[`${ROWS}${sid}`] ?? 0

/** Opens a chat on the Org page and reads its row draws: up to the commit that mounts it, and from there until the page rests. */
async function open(sid: string): Promise<{ toMount: number; after: number; shown: number }> {
  rig.take()
  let toMount = -1
  onCommit = () => { if (toMount < 0 && rig.panel(`org:${sid}`)) toMount = drawn(sid) }
  await rig.go(`/org?node=${sid}`)
  onCommit = null
  expect(toMount, 'the commit that mounts the chat was heard').toBeGreaterThanOrEqual(0)
  return { toMount, after: drawn(sid) - toMount, shown: rig.panel(`org:${sid}`)!.querySelectorAll('.session-msg').length }
}

it.each([NODE, LONG])('a chat the page holds is mounted with its rows, and no row draws after that commit (%s)', async (sid) => {
  // The first visit reads the history from the server, which leaves it in the memory cache.
  await open(sid)
  await rig.go('/')
  expect(rig.panel(`org:${sid}`), 'the chat left the page').toBeNull()

  const again = await open(sid)
  console.log(`FIRST-DRAW ${sid} ${JSON.stringify(again)}`)
  expect(again.shown, 'the chat shows its messages').toBeGreaterThan(3)
  expect(again.toMount, 'rows drawn by the commit that mounts the chat: each one it shows, once').toBe(again.shown)
  expect(again.after, 'rows drawn in the commits after it').toBe(0)
}, 120_000)

/** A chat of `n` short rows on the server. */
const chatOf = (sid: string, n: number) => Array.from({ length: n }, (_, i) => ({
  role: i % 2 ? 'assistant' : 'user', msgId: `${sid}-m${i}`, timestamp: new Date(Date.UTC(2026, 11, 17, 8, i)).toISOString(),
  text: i % 2 ? `Row ${i} is weeded.` : `Is row ${i} weeded?`,
}))

it('a reading place kept above the rows the page holds: the older rows are asked for', async () => {
  const { setPlace } = await import('../../web/src/components/sessions/reading-place')
  const { setHistoryCache } = await import('../../web/src/cache/session-cache')
  addSession(ABOVE, 'sorrel')
  const all = chatOf(ABOVE, 60)
  net.histories.set(ABOVE, all)
  // A read that names a tail brings the last 20 rows and the whole count, as the server's lazy tail does.
  const real = globalThis.fetch
  const wholeReads: string[] = []
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, 'http://localhost')
    if (!url.pathname.endsWith(`/${ABOVE}/history`) || url.searchParams.has('raw')) return real(input, init)
    if (!url.searchParams.has('tail')) { wholeReads.push(url.search); return real(input, init) }
    return new Response(JSON.stringify({ messages: all.slice(-20), total: 60, cursor: 60 }), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  try {
    setPlace(ABOVE, '', { rows: [{ id: `${ABOVE}-m5`, top: 10, height: 40 }], width: 0, atBottom: false, at: Date.now() })
    setHistoryCache(ABOVE, { messages: all.slice(-20).map((m) => ({ ...m })) as never, msgCount: 60, baseOffset: 40 })
    await rig.go(`/org?node=${ABOVE}`)
    expect(wholeReads.length, 'reads of the whole history, for the row the reader was on').toBe(1)
    await rig.go('/')
  } finally { globalThis.fetch = real }
}, 120_000)

it('a phone never decides where the chat lands on the copy it opened from, which lacks the newest turn', async () => {
  const { setHistoryCache, getHistoryCache } = await import('../../web/src/cache/session-cache')
  const { isPhoneLayout, PHONE_LAYOUT_QUERY } = await import('../../web/src/hooks/usePhoneLayout')
  addSession(PHONE, 'fennel')
  const all = chatOf(PHONE, 8)
  net.histories.set(PHONE, all)
  setMedia(PHONE_LAYOUT_QUERY, true)
  expect(isPhoneLayout()).toBe(true)
  // The rows held at each decision. Nothing is laid out here, so a landing that waits for the answer finds no turn
  // taller than the screen and decides nothing.
  const heldAt: number[] = []
  said.hear = (line) => { if (line.startsWith('phone turn start')) heldAt.push(getHistoryCache(PHONE)?.messages.length ?? 0) }
  try {
    // The copy lacks the newest question and its answer.
    setHistoryCache(PHONE, { messages: all.slice(0, 6).map((m) => ({ ...m })) as never, msgCount: 6, baseOffset: 0 })
    await rig.go(`/org?node=${PHONE}`)
    expect(getHistoryCache(PHONE)?.messages.length, 'the answer came').toBe(all.length)
    expect(heldAt.filter((n) => n < all.length), 'decisions made on fewer rows than the answer has').toEqual([])
    await rig.go('/')
  } finally { said.hear = null; setMedia(PHONE_LAYOUT_QUERY, false) }
}, 120_000)

it('the question map measures the chat box when both mount in one commit', async () => {
  const { act, createElement, useRef } = await import('../../web/node_modules/react/index.js')
  const { createRoot } = await import('../../web/node_modules/react-dom/client.js')
  const { useVisibleHeight } = await import('../../web/src/components/sessions/ThreadMap')
  let drawn: number[] = []
  function Map() {
    const own = useRef(null)
    drawn.push(useVisibleHeight(own))
    return createElement('nav', { ref: own })
  }
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  const chat = (key: string) => createElement('div', { key, className: 'session-history' }, createElement(Map))
  await act(async () => { root.render(chat('first')) })
  expect(drawn, 'no height known yet: no limit, so no row is left out').toEqual([Infinity])
  // The frame is laid out: the browser hands the box's observers its size.
  setBox(host.firstElementChild!, 600, 408)
  await act(async () => { resize(host) })
  expect(drawn.at(-1), 'the height the map fits its rows in').toBe(400)
  setBox(host.firstElementChild!, 0, 0)
  await act(async () => { resize(host) })
  expect(drawn.at(-1), 'out of sight it keeps its height').toBe(400)

  drawn = []
  await act(async () => { root.render(chat('second')) })
  expect(drawn, 'the next map starts from the last height handed to one').toEqual([400])
  await act(async () => { root.unmount() })
  host.remove()
})
