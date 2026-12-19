/**
 * What a chat's raw read keeps for the next chat of the same session (web/src/components/sessions/
 * written-replies.tsx, web/src/cache/written-replies-kept.ts; experiments chat_hidden_parts and
 * threads_chat_cards), on the hook alone: the open's own reads, through a real chat, are
 * written-replies-open-reads.test.ts.
 *
 * Review 2026-12-19 (task 9bceb9f2) of the kept read:
 *  - F6: a chat took the kept marks when it came to the session, and the kept replies only at its
 *    first settle; the kept read gone in between (other sessions kept since), the chat started
 *    from nothing while its marks said those rows were read, so they drew with no written text
 *    and were never read again. The two are taken together now.
 *  - F9: the kept reads were bounded by their count alone (ten sessions), not by what they hold.
 *  - and the rows a failed read gave up are asked again by the next open.
 *
 * Invented garden data, real React on a DOM, fake clocks, the history read faked.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

const tailRead = vi.fn()
const pageRead = vi.fn()
vi.mock('../../web/src/api/sessions', () => ({ fetchSessionHistory: (...a: unknown[]) => tailRead(...a), fetchSessionHistoryBefore: (...a: unknown[]) => pageRead(...a) }))
vi.mock('../../web/src/hooks/useExperimental', () => ({ useExperimental: (id: string) => id === 'chat_hidden_parts', useExperimentalFlags: () => ({}), experimentalOn: () => false }))
vi.mock('../../web/src/hooks/useHiddenPartsEngine', () => ({ useHiddenPartsEngine: () => false }))
vi.mock('../../web/src/components/sessions/chat-cards-mode', () => ({ useChatCardsOn: () => false }))
vi.mock('../../web/src/utils/log', () => ({ log: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } }))

const { useWrittenReplies, __resetWrittenRepliesForTesting } = await import('../../web/src/components/sessions/written-replies')
const { KEPT_CHARS, KEPT_SESSIONS } = await import('../../web/src/cache/written-replies-kept')
const { windowFromId } = await import('../../web/src/components/sessions/written-replies-model')
type Row = import('../../web/src/components/sessions/written-replies-model').WrittenRow
type Replies = NonNullable<ReturnType<typeof useWrittenReplies>>

const T0 = Date.parse('2026-04-01T08:00:00.000Z')
const at = (n: number, s = 0) => new Date(T0 + n * 60_000 + s * 1000).toISOString()
const chat = (from: number, to: number): Row[] => Array.from({ length: to - from }, (_, k) => [
  { role: 'user', text: `ask ${from + k}`, msgId: `ask_${from + k}`, timestamp: at(from + k) },
  { role: 'assistant', msgId: `msg_${from + k}`, text: `reply ${from + k}`, timestamp: at(from + k, 1) },
]).flat()
const served = (rows: Row[], written = (m: Row) => `Bed ${m.msgId!.slice(4)} is weeded.`) => rows.map((m) => (m.role === 'assistant' ? { ...m, rawText: written(m) } : m))

/** One chat per session, each on its own root; what each hook answered last. */
const roots = new Map<string, { render: (n: unknown) => void; unmount: () => void }>()
const out = new Map<string, Replies | null>()
function Harness({ sid, rows }: { sid: string; rows: Row[] }) {
  // The chat's window drawn whole (its first row): the open's own window is the other file's.
  out.set(sid, useWrittenReplies(sid, rows, 'Claude Code', true, { sid, id: windowFromId(rows, 0) }))
  return null
}
async function advance(ms: number) {
  for (let left = ms; left > 0; left -= 50) await act(async () => { await vi.advanceTimersByTimeAsync(Math.min(50, left)) })
}
async function open(sid: string, rows: Row[], settle = 2000) {
  const root = createRoot(document.createElement('div'))
  roots.set(sid, root)
  await act(async () => { root.render(createElement(Harness, { sid, rows })) })
  await advance(settle)
}
async function close(sid: string) {
  const root = roots.get(sid)
  roots.delete(sid)
  if (root) await act(async () => { root.unmount() })
}

beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.Node = dom.window.Node
  g.IS_REACT_ACT_ENVIRONMENT = true
})
beforeEach(() => {
  vi.useFakeTimers({ now: T0 })
  tailRead.mockReset()
  pageRead.mockReset()
  __resetWrittenRepliesForTesting()
  out.clear()
})
afterEach(async () => {
  for (const sid of [...roots.keys()]) await close(sid)
  vi.useRealTimers()
})

describe("what a chat's raw read keeps for the next chat of the session", () => {
  it('a kept read gone before the next chat of it first settles: what that chat took of it stays drawn, its rows with their replies', async () => {
    let rows = chat(0, 30)
    const others = Array.from({ length: KEPT_SESSIONS }, (_, i) => `s-bed-${i}`)
    // Each session answers its own rows; the orchard's next read waits until the test lets it go.
    let held: (() => void) | null = null
    tailRead.mockImplementation(async (sid: string, o: { tail: number }) => {
      const answer = served((sid === 's-orchard' ? rows : chat(0, 3)).slice(-o.tail))
      if (sid === 's-orchard' && held === null && tailRead.mock.calls.length > 1) await new Promise<void>((go) => { held = go })
      return { messages: answer }
    })
    await open('s-orchard', rows)
    expect(out.get('s-orchard')!.byId.get('msg_5')).toBe('Bed 5 is weeded.')
    await close('s-orchard')
    // Two turns came in meanwhile: the next chat of it reads the rows at the end, and waits.
    rows = [...rows, ...chat(30, 32)]
    await open('s-orchard', rows, 400)
    expect(held, 'its read is on its way').not.toBeNull()
    // Every other session kept since: the orchard's kept read is gone.
    for (const sid of others) await open(sid, chat(0, 3))
    const orchard = () => out.get('s-orchard')!
    expect(orchard().byId.get('msg_5'), 'still drawn as it was taken').toBe('Bed 5 is weeded.')
    const release = held as unknown as () => void
    await act(async () => { release() })
    await advance(500)
    expect(orchard().byId.get('msg_31')).toBe('Bed 31 is weeded.')
    expect(orchard().byId.get('msg_5'), 'a row its read did not cover keeps what was read of it').toBe('Bed 5 is weeded.')
    expect(orchard().read.has('msg_5')).toBe(true)
  })

  it('the kept reads are bounded by what they hold: past the bound the oldest is not kept, and its next chat reads it all again', async () => {
    // Two sessions whose replies as written hold more than the bound together.
    const long = 'x'.repeat(Math.ceil(KEPT_CHARS / 2 / 10) + 1)
    const rowsOf = () => chat(0, 10)
    tailRead.mockImplementation(async (_sid: string, o: { tail: number }) => ({ messages: served(rowsOf().slice(-o.tail), (m) => `${m.msgId} ${long}`) }))
    await open('s-melon', rowsOf())
    await close('s-melon')
    await open('s-squash', rowsOf())
    await close('s-squash')
    tailRead.mockClear()
    // The squash, kept last, shows its replies at once; the melon, kept first, no more.
    await open('s-squash', rowsOf(), 0)
    expect(out.get('s-squash')!.byId.get('msg_3')).toBe(`msg_3 ${long}`)
    await open('s-melon', rowsOf(), 0)
    expect(out.get('s-melon')!.byId.size, 'the melon starts from nothing').toBe(0)
    await advance(2000)
    const melonReads = tailRead.mock.calls.filter(([sid]) => sid === 's-melon').map(([, o]) => (o as { tail: number }).tail)
    expect(melonReads, 'it reads every row again').toEqual([20])
  })

  it('a read larger than the bound by itself is not kept', async () => {
    const long = 'x'.repeat(Math.ceil(KEPT_CHARS / 5) + 1)
    tailRead.mockImplementation(async (_sid: string, o: { tail: number }) => ({ messages: served(chat(0, 10).slice(-o.tail), (m) => `${m.msgId} ${long}`) }))
    await open('s-pumpkin', chat(0, 10))
    expect(out.get('s-pumpkin')!.byId.size).toBe(10)
    await close('s-pumpkin')
    await open('s-pumpkin', chat(0, 10), 0)
    expect(out.get('s-pumpkin')!.byId.size).toBe(0)
  })

  it('rows a failed read gave up are asked again by the next open', async () => {
    const rows = chat(0, 30)
    tailRead.mockRejectedValue(new Error('host away'))
    await open('s-orchard', rows)
    await advance(60_000)
    const failed = tailRead.mock.calls.length
    expect(out.get('s-orchard')!.read.has('msg_29')).toBe(true)
    await close('s-orchard')
    tailRead.mockReset()
    tailRead.mockImplementation(async (_sid: string, o: { tail: number }) => ({ messages: served(rows.slice(-o.tail)) }))
    await open('s-orchard', rows)
    expect(failed).toBeGreaterThan(1)
    expect(tailRead).toHaveBeenCalledTimes(1)
    expect(out.get('s-orchard')!.byId.get('msg_29')).toBe('Bed 29 is weeded.')
  })
})
