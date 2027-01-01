/**
 * A running chat opened again is drawn with the reply so far, in the commit that first draws its rows.
 *
 * The rows come from the copy the page holds, in the first draw (tests/web/history-first-draw.test.ts).
 * The live reply came one commit after them, from an effect of the stream hook
 * (web/src/hooks/useSessionStream.ts). What a chat decides once, when its rows first show, then read
 * "no reply yet" and took the reply for one that had just arrived: a phone opened a running chat at
 * the end of a long reply, not at the question it answers. The hook starts from the page's copy of the
 * stream now, by the rules its subscribe effect takes that copy by:
 *  - what its first draw says is what it says once the effect took the copy, and nothing draws for it;
 *  - the session's status says whether a turn runs, as it does after the mount;
 *  - the next word goes on from the reply held.
 * Where the phone lands is for a browser: tests/e2e/browser/chat-opened-from-memory-place.spec.ts.
 */
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'

vi.mock('@/api/ws', async () => ({ wsClient: (await import('./helpers/panel-net')).wsClient }))
const said = vi.hoisted(() => ({ lines: [] as Array<{ line: string; why?: string }> }))
vi.mock('@/utils/log', () => ({ log: {
  debug: () => {}, warn: () => {}, error: () => {},
  info: (_from: string, line: string, more?: { why?: string }) => { said.lines.push({ line, why: more?.why }) },
} }))

import { hearCommits } from './helpers/commit-read'
import { installPanelDom, setMedia } from './helpers/panel-dom'
import { addSession, emit, net, resetNet } from './helpers/panel-net'
import { holdTimers, releaseTimers } from './helpers/panel-clock'
import type { PanelRig } from './helpers/panel-rig'

const HOME = 'sess-pond-home'
const NODE = 'sess-pond-node'
const SO_FAR = 'The pond is half full so far.'

vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-17T10:29:58.000Z') })
// Before react-dom is imported, which the rig's own file does (helpers/commit-read.ts).
let onCommit: (() => void) | null = null
const stopHearing = hearCommits(() => onCommit?.())
const { loadPanelModules, mountPanelRig, STEP_SPAN_MS } = await import('./helpers/panel-rig')
holdTimers(STEP_SPAN_MS)
installPanelDom()
await loadPanelModules()
const { useSessionStream } = await import('../../web/src/hooks/useSessionStream')
const { __resetForTesting, initStreamState } = await import('../../web/src/cache/session-cache')
const { seedSessionStatus } = await import('../../web/src/stores/session-status-store')
const { PHONE_LAYOUT_QUERY } = await import('../../web/src/hooks/usePhoneLayout')
const { act, createElement, useLayoutEffect } = await import('../../web/node_modules/react/index.js')
const { createRoot } = await import('../../web/node_modules/react-dom/client.js')

const text = (content: string) => ({ type: 'text' as const, content, msgId: 'live-1' })

beforeAll(async () => {
  resetNet()
  net.experimental = { hidden_page_rests: true }
  // The switches are read by the first chat that mounts, which draws again for them: not one of these tests' draws.
  await (await mount('sess-pond-first')).end()
})
afterAll(() => { stopHearing(); releaseTimers(); vi.useRealTimers() })
beforeEach(() => { __resetForTesting(); said.lines = [] })

/** A chat of the hook alone: what each of its commits said. */
async function mount(sid: string) {
  const commits: Array<{ blocks: readonly unknown[]; isStreaming: boolean; completedLen: number; takenUp: number }> = []
  function Chat() {
    const { blocks, isStreaming, completedLen, takenUp } = useSessionStream(sid)
    useLayoutEffect(() => { commits.push({ blocks, isStreaming, completedLen, takenUp }) })
    return null
  }
  const root = createRoot(document.createElement('div'))
  await act(async () => { root.render(createElement(Chat)) })
  return { commits, end: () => act(async () => { root.unmount() }) }
}

it.each([
  ['a running turn', 'running', [text(SO_FAR)], 0, { isStreaming: true, completedLen: 0 }],
  ['a turn that was stopped, whose end the copy never heard', 'stopped', [text(SO_FAR)], 0, { isStreaming: false, completedLen: 1 }],
  ['a running turn below the last one', 'running', [{ ...text('The pond was empty.'), msgId: 'done-1' }, text(SO_FAR)], 1, { isStreaming: true, completedLen: 1 }],
] as const)('the first draw has the reply the page holds: %s', async (_name, status, blocks, completedLen, want) => {
  const sid = `sess-pond-${status}-${completedLen}`
  seedSessionStatus({ claudeSessionId: sid, process_status: status } as never, 'rest:session')
  initStreamState(sid, blocks.map((b) => ({ ...b })), true, completedLen)
  const chat = await mount(sid)
  expect(chat.commits[0], 'the commit that mounts the chat').toMatchObject({ ...want, blocks })
  expect(chat.commits.at(-1), 'after the effect took the copy').toMatchObject({ ...want, blocks })
  if (status === 'running') expect(chat.commits.length, 'draws of the chat').toBe(1)
  await chat.end()
})

/** The page hides or shows, and nothing runs after it but what the page runs before its next frame: no later task. */
async function pageTurns(state: 'hidden' | 'visible') {
  const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  const was = env.IS_REACT_ACT_ENVIRONMENT
  env.IS_REACT_ACT_ENVIRONMENT = false
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
  document.dispatchEvent(new Event('visibilitychange'))
  for (let i = 0; i < 20; i++) await Promise.resolve()
  env.IS_REACT_ACT_ENVIRONMENT = was
}

it.each([
  ['a turn that ended', 'stopped', false],
  ['a turn still running', 'running', true],
] as const)('what streamed in while the page was hidden is drawn as the page shows, before a later task: %s', async (_name, status, isStreaming) => {
  const sid = `sess-pond-away-${status}`
  seedSessionStatus({ claudeSessionId: sid, process_status: status } as never, 'rest:session')
  const chat = await mount(sid)
  try {
    await pageTurns('hidden')
    await act(async () => {})
    const before = chat.commits.length, taken = chat.commits.at(-1)!.takenUp
    initStreamState(sid, [text(SO_FAR)], true, 0)
    await act(async () => {})
    expect(chat.commits.slice(before), 'a hidden page draws none of it').toEqual([])
    await pageTurns('visible')
    expect(chat.commits.at(-1), 'by the next frame').toMatchObject({ blocks: [text(SO_FAR)], isStreaming, takenUp: taken + 1 })
    await act(async () => {})
    expect(chat.commits.at(-1), 'and nothing more is taken up after it').toMatchObject({ blocks: [text(SO_FAR)], isStreaming, takenUp: taken + 1 })
    // Away and back with nothing new: no reply is taken up.
    await pageTurns('hidden')
    await act(async () => {})
    await pageTurns('visible')
    await act(async () => {})
    expect(chat.commits.at(-1)!.takenUp).toBe(taken + 1)
  } finally {
    await pageTurns('visible')
    await chat.end()
  }
})

it('the next word goes on from the reply the page holds', async () => {
  const sid = 'sess-pond-next'
  seedSessionStatus({ claudeSessionId: sid, process_status: 'running' } as never, 'rest:session')
  initStreamState(sid, [text(SO_FAR)], true, 0)
  const chat = await mount(sid)
  await act(async () => {
    emit('session:text-delta', { sessionId: sid, msgId: 'live-1', delta: ' It fills by noon.' })
    emit('session:tool-use', { sessionId: sid, toolName: 'Bash', toolUseId: 'tu-1', input: {}, msgId: 'live-1' })
  })
  expect((chat.commits.at(-1)!.blocks[0] as { content: string }).content).toBe(`${SO_FAR} It fills by noon.`)
  await chat.end()
})

it('a running chat opened again: its rows and the reply so far come in one commit, and a phone takes that reply for none that just arrived', async () => {
  addSession(HOME, 'reed')
  const node = addSession(NODE, 'lily')
  node.record = { process_status: 'running', work_status: 'in_progress' }
  // The running turn's question is the last row: a reply below a question not read yet waits for it.
  net.histories.set(NODE, ['Is the pond full?', 'It was empty this morning.', 'And now?'].map((words, i) => ({
    role: i % 2 ? 'assistant' : 'user', msgId: `${NODE}-m${i}`, timestamp: new Date(Date.UTC(2026, 11, 17, 10, 20 + i)).toISOString(), text: words,
  })))
  const rig: PanelRig = await mountPanelRig({ columns: [HOME] })
  setMedia(PHONE_LAYOUT_QUERY, true)
  try {
    await rig.go(`/org?node=${NODE}`)
    await rig.go('/')
    // What the page heard of the reply while the chat was away.
    initStreamState(NODE, [text(SO_FAR)], true, 0)

    said.lines = []
    let first: string | null = null
    onCommit = () => { const panel = rig.panel(`org:${NODE}`); if (first === null && panel?.querySelector('.session-msg')) first = panel.textContent ?? '' }
    await rig.go(`/org?node=${NODE}`)
    onCommit = null
    expect(first, 'the commit that first draws a row of the chat').toContain(SO_FAR)
    expect(said.lines.filter((l) => l.line.startsWith('phone turn start')).map((l) => l.why ?? 'applied'), 'the landing takes no reply for one that just arrived').not.toContain('arrived')
  } finally { onCommit = null; setMedia(PHONE_LAYOUT_QUERY, false); await rig.unmount() }
}, 120_000)
