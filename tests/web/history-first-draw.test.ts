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
 * The chat's box and what stands in it then mount in ONE commit, so a part inside the box cannot
 * read the box's ref in its layout effect: the last test holds the question map to that.
 */
import { afterAll, beforeAll, expect, it, vi } from 'vitest'

vi.mock('@/api/ws', async () => ({ wsClient: (await import('./helpers/panel-net')).wsClient }))
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))

import { hearCommits } from './helpers/commit-read'
import { installPanelDom } from './helpers/panel-dom'
import { addSession, net, resetNet } from './helpers/panel-net'
import { holdTimers, releaseTimers } from './helpers/panel-clock'
import type { PanelRig } from './helpers/panel-rig'

const HOME = 'sess-garden-home'
const NODE = 'sess-garden-node'
const LONG = 'sess-garden-long'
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

it('the question map measures the chat box when both mount in one commit', async () => {
  const { act, createElement, useRef } = await import('../../web/node_modules/react/index.js')
  const { createRoot } = await import('../../web/node_modules/react-dom/client.js')
  const { useVisibleHeight } = await import('../../web/src/components/sessions/ThreadMap')
  let height = -1
  function Map() {
    const own = useRef(null)
    height = useVisibleHeight(own)
    return createElement('nav', { ref: own })
  }
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  await act(async () => { root.render(createElement('div', { className: 'session-history' }, createElement(Map))) })
  await act(async () => { root.unmount() })
  host.remove()
  // The DOM here lays nothing out, so the height is the floor of the measure; 0 is never measured.
  expect(height, 'the height the map fits its rows in').toBeGreaterThan(0)
})
