/**
 * A budget measure over its budget says what ran on the main thread while it waited
 * (web/src/utils/frame-cause.ts): the traced phases running or ended in its span, the callbacks
 * of 30 ms and over that ended in it, the components that drew and the DOM mutations since it
 * began. 2026-12-15: in the two minutes after a wake, 28 `[budget] key over budget` lines carried
 * only `ms` and `budget`, so nothing in the log said what held those keys.
 *
 * Both the shared budgets (client-budgets.ts: key, send, Cmd+N, page switch) and every click
 * (click-latency.ts) take it from that one module.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createClientBudgets } from '../../web/src/utils/client-budgets'
import { frameCause, markFrameCause } from '../../web/src/utils/frame-cause'
import { endPhase, startPhase } from '../../web/src/utils/phase-registry'
import { countRender } from '../../web/src/utils/render-count'
import { installCallbackTracing, slowCallbacksSince } from '../../web/src/utils/trace-dispatchers'

let clock = 5_000_000
afterEach(() => { vi.restoreAllMocks() })

function harness() {
  vi.spyOn(performance, 'now').mockImplementation(() => clock)
  const frames: Array<() => void> = []
  const tasks: Array<() => void> = []
  const notes: Array<{ message: string; data: Record<string, unknown> }> = []
  const b = createClientBudgets({
    note: (message, data) => { notes.push({ message, data }) },
    now: () => clock,
    raf: (cb) => { frames.push(cb) },
    task: (cb) => { tasks.push(cb) },
    hidden: () => false,
    send: () => {},
  })
  const frame = (at: number) => {
    clock = at
    for (const cb of frames.splice(0)) cb()
    clock = at + 4
    for (const cb of tasks.splice(0)) cb()
  }
  return { b, notes, frame }
}

describe('a budget line over its budget names what ran', () => {
  it('a key held by a history merge and the chats it drew says so', () => {
    clock += 10_000
    const h = harness()
    const keyAt = clock
    const m = h.b.start('key', keyAt)
    m.done()
    // Before the key's frame: a merge of a chat's history read runs, and two chats draw.
    startPhase('history-apply:chat-a')
    clock += 70
    endPhase('history-apply:chat-a')
    countRender('SessionChatHistory')
    countRender('SessionChatHistory')
    countRender('SessionPanelBody')
    h.frame(clock + 2)
    expect(h.notes).toHaveLength(1)
    expect(h.notes[0]!.message).toBe('key over budget')
    expect(h.notes[0]!.data).toMatchObject({
      ms: 76,
      budget: 50,
      endedPhases: ['history-apply:chat-a(70ms)'],
      draws: 'SessionChatHistory:2 SessionPanelBody:1',
    })
  })

  it('a key within its budget writes no line, and a line names only what ran in its own span', () => {
    clock += 10_000
    startPhase('earlier-work')
    clock += 80
    endPhase('earlier-work')
    countRender('TodoPanel')
    clock += 1_000
    const h = harness()
    const m = h.b.start('key', clock)
    m.done()
    h.frame(clock + 10)
    expect(h.notes).toEqual([])
    const late = h.b.start('key', clock)
    late.done()
    h.frame(clock + 60)
    expect(h.notes).toHaveLength(1)
    // Neither the phase nor the draw before the key is in its line.
    expect(h.notes[0]!.data).not.toHaveProperty('endedPhases')
    expect(h.notes[0]!.data).not.toHaveProperty('draws')
  })

  it('a phase still running when the frame comes is named with its age', () => {
    clock += 10_000
    vi.spyOn(performance, 'now').mockImplementation(() => clock)
    const mark = markFrameCause(clock)
    startPhase('history-apply:chat-b')
    clock += 40
    expect(frameCause(mark)).toMatchObject({ activePhases: ['history-apply:chat-b(+40ms)'] })
    endPhase('history-apply:chat-b')
  })

  it('callbacks under the block threshold are kept for the budget lines, the tracer keeps its own floor', async () => {
    clock += 10_000
    vi.spyOn(performance, 'now').mockImplementation(() => clock)
    // A page's dispatchers, patched (stand-ins for the platform prototypes the patch also wraps).
    vi.stubGlobal('window', { setTimeout: globalThis.setTimeout, setInterval: globalThis.setInterval, requestAnimationFrame: () => 0 })
    vi.stubGlobal('MessagePort', class {})
    vi.stubGlobal('WebSocket', class {})
    try {
      installCallbackTracing()
      const since = clock
      const ran = (ms: number) => new Promise<void>((resolve) => { (window.setTimeout as (cb: () => void, d: number) => void)(function renderSlice() { clock += ms; resolve() }, 0) })
      await ran(40)
      await ran(120)
      expect(slowCallbacksSince(since)).toEqual(['timeout(0) renderSlice (120ms)'])
      expect(slowCallbacksSince(since, 30)).toEqual(['timeout(0) renderSlice (40ms)', 'timeout(0) renderSlice (120ms)'])
      const mark = markFrameCause(since)
      expect(frameCause(mark)).toMatchObject({ slowCallbacks: ['timeout(0) renderSlice (40ms)', 'timeout(0) renderSlice (120ms)'] })
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('a click whose first handler waited', () => {
  it('says how long the click waited before the page ran its first handler; a mark taken later says nothing of it', () => {
    let clock = 5_000
    vi.spyOn(performance, 'now').mockImplementation(() => clock)
    // The click happened at 4,600; the document's capture listener ran (and marked) at 5,000.
    const mark = markFrameCause(4_600, true)
    clock += 10
    expect(frameCause(mark)).toMatchObject({ queuedMs: 400 })
    expect(frameCause(markFrameCause(clock - 5, true))).not.toHaveProperty('queuedMs')
    // A key's mark (on its input event, after its keydown handlers) carries none.
    expect(frameCause(markFrameCause(4_600))).not.toHaveProperty('queuedMs')
  })
})
