/**
 * A stream frame costs the rows it changed, not the whole chat (2026-12-10). On a
 * long session the history panel walks every row on every frame of a stream, and
 * each row's call asked "does this message someone?" by building the send cards in
 * full: tokenizing the command, reading the answer's JSON, each card's fields. On
 * the user's Mac that was about four seconds of every busy minute on the Org page,
 * and the live blocks' reply text (the turn marker, Walnut's own lines) about three
 * more. Both are now read once per command and once per text; this counts the
 * parses across frames, so a new caller that builds the cards per frame shows here.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'

const counts = vi.hoisted(() => ({ findOpCalls: 0, opCardFields: 0, stripTurnMarker: 0 }))

vi.mock('../../src/lib/walnut-op-command', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/lib/walnut-op-command')>()
  return { ...real, findOpCalls: (...a: Parameters<typeof real.findOpCalls>) => { counts.findOpCalls++; return real.findOpCalls(...a) } }
})
vi.mock('../../src/core/op-cards', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/core/op-cards')>()
  return { ...real, opCardFields: (...a: Parameters<typeof real.opCardFields>) => { counts.opCardFields++; return real.opCardFields(...a) } }
})
vi.mock('@/utils/turn-end-marker', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../web/src/utils/turn-end-marker')>()
  return { ...real, stripTurnMarker: (...a: Parameters<typeof real.stripTurnMarker>) => { counts.stripTurnMarker++; return real.stripTurnMarker(...a) } }
})

type Outbound = typeof import('../../web/src/components/sessions/session-outbound')
let outbound: Outbound
let toolMergesIntoRun: typeof import('../../web/src/stream/tool-merge').toolMergesIntoRun
let streamReplyText: typeof import('../../web/src/components/sessions/StreamingBlockView').streamReplyText

beforeAll(async () => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  Object.assign(globalThis, { window: dom.window, document: dom.document })
  outbound = await import('../../web/src/components/sessions/session-outbound')
  ;({ toolMergesIntoRun } = await import('../../web/src/stream/tool-merge'))
  ;({ streamReplyText } = await import('../../web/src/components/sessions/StreamingBlockView'))
})

const SEND = `walnut tools call task_send '${JSON.stringify({ to: 'ab12cd34', message: 'The build is green.' })}'`
const SHAPES: Array<{ name: string; input?: Record<string, unknown>; result?: string }> = [
  { name: 'Bash', input: { command: SEND }, result: JSON.stringify({ delivery: 'queued', targetSessionId: 'ab12cd34' }) },
  { name: 'Bash', input: { command: `walnut tools call thread_update '${JSON.stringify({ id: 'th-1', state: 'answered' })}'` } },
  { name: 'Bash', input: { command: 'walnut tools call task_send @/tmp/args.json' } },
  { name: 'Bash', input: { command: 'walnut tools help task_send' } },
  { name: 'Bash', input: { command: 'echo "walnut tools call task_send {}"' } },
  { name: 'Bash', input: { command: 'ls -la' }, result: 'total 0' },
  { name: 'mcp__walnut__task_send', input: { to: 'ab12cd34', message: 'hi' } },
  { name: 'mcp__walnut__task_list', input: {} },
  { name: 'Read', input: { file_path: '/repo/a.ts' } },
  { name: 'Bash' },
]

describe('a row makes a carded call', () => {
  it('answers what building its cards answers, for every shape', () => {
    for (const t of SHAPES) {
      expect(outbound.hasOutboundCalls(t), JSON.stringify(t)).toBe(outbound.detectOutboundCalls(t as never, t.result).length > 0)
    }
  })
})

describe('a stream frame reads only what changed', () => {
  it('reads each command once and builds no card, however many frames walk the rows', () => {
    // A chat of 40 calls, a quarter of them sends; each frame brings its rows as new objects.
    const rows = Array.from({ length: 40 }, (_, i) => (i % 4 === 0
      ? { name: 'Bash', input: { command: SEND.replace('green', `green ${i}`) }, result: '{"delivery":"queued"}' }
      : { name: 'Bash', input: { command: `grep -n row${i} src/a.ts` }, result: 'ok' }))
    counts.findOpCalls = 0
    counts.opCardFields = 0
    const frame = () => { for (const r of rows) toolMergesIntoRun({ ...r, input: { ...r.input } }) }
    frame()
    const first = counts.findOpCalls
    expect(first).toBeGreaterThan(0)
    expect(first).toBeLessThanOrEqual(rows.length)
    for (let n = 1; n < 30; n++) frame()
    // The 29 frames after the first read no command again, and no frame built a card.
    expect(counts.findOpCalls).toBe(first)
    expect(counts.opCardFields).toBe(0)
  })

  it('reads a live block\'s reply text once per text: a frame reads only the block that grew', () => {
    const done = ['First, I read the logs.', 'Then the build:\n\n- green\n- fast']
    counts.stripTurnMarker = 0
    let growing = 'The'
    for (let frame = 0; frame < 25; frame++) {
      growing += ` word${frame}`
      for (const t of [...done, growing]) streamReplyText(t)
    }
    expect(counts.stripTurnMarker).toBe(done.length + 25)
  })
})
