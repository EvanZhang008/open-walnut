/**
 * Guard: with threads_reply_tag on, no check of the Stop hook sends a turn back for something a
 * card line can say (GET /api/v1/me/open?hook=stop, src/web/routes/api-v1.ts).
 *
 * 2026-11-25, a live session: his message on a new subject made the summaries check send the turn
 * back ("the user wrote to you after these answers ... thread_update merge_into / close: acked /
 * known: all"), and the session then wrote him a closing chat message, "I've left those three
 * threads as they are ... so I haven't marked any of them as read". Thread bookkeeping in his chat
 * is what the card line is there to remove: whatever a session writes after a hook is a message to
 * him, so a hook may only ask for card lines, which Walnut hides.
 *
 * The checks are read from the route's own source, so one added there fails here until it is
 * classified:
 *   answers  it asks for an answer someone waits for (a request, an Ask here question, his own
 *            message): its texts name no thread write at all;
 *   off      about threads, and never run for a session that writes card lines;
 *   lines    about threads: every text is in one table, names the line to write and no
 *            thread_update, and the reason ends by asking for the lines and no other words. Two
 *            things go back and no third (2026-12-23): a line that cannot be read, and a message of
 *            his that no line takes; the check writes nothing.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import { CARD_STOP_LINES, cardStopEnd, cardStopReason } from '../../../src/core/org/reply-card-stop.js'
import { unrepliedReason } from '../../../src/core/org/thread-summary-stop.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'

const ROUTE = 'src/web/routes/api-v1.ts'

type Kind = 'answers' | 'off' | 'lines'
/** Every check the Stop hook runs, in the route's order, with the file that holds its texts. */
const CHECKS: Record<string, { file: string; kind: Kind }> = {
  unansweredAtStop: { file: 'src/core/sessions/unanswered-at-stop.ts', kind: 'answers' },
  askUnansweredAtStop: { file: 'src/core/sessions/ask-unanswered.ts', kind: 'answers' },
  owedAtStop: { file: 'src/core/sessions/user-asks.ts', kind: 'answers' },
  unrepliedAtStop: { file: 'src/core/org/thread-summary-stop.ts', kind: 'off' },
  cardLinesAtStop: { file: 'src/core/org/reply-card-stop.ts', kind: 'lines' },
  replyLanguageAtStop: { file: 'src/core/sessions/reply-language-stop.ts', kind: 'answers' },
  // His own words the turn took, answered with the agent-ack line alone (2026-12-03).
  ackOnPersonAtStop: { file: 'src/core/sessions/ack-on-person.ts', kind: 'answers' },
}

/** A write on a thread, as an op or one of its arguments. */
const THREAD_WRITE = /thread_(?:update|create|split|move|file)|merge_into|close: acked|known: "all"/

/** The code of a file without its comments (a text in a comment is sent to no one). */
function codeOf(file: string): string {
  return fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/(?<=[\s;,{}()])\/\/ .*$/gm, '')
}

/** The body of the route's hook=stop branch. */
function stopBranch(): string {
  const src = fs.readFileSync(ROUTE, 'utf8')
  const start = src.indexOf("if (req.query.hook === 'stop') {")
  expect(start, 'the hook=stop branch').toBeGreaterThan(0)
  const end = src.indexOf('const { collectOpenItems', start)
  expect(end, 'the read after the branch').toBeGreaterThan(start)
  return src.slice(start, end)
}

/**
 * The checks the route runs, in order: each entry of its checksWithin, which answers every one within
 * its deadline (core/sessions/hook-checks-within.ts). A check run outside it (a bare Promise.all, an
 * await of its own) fails here: one slow check would hold the whole answer past the hook's timeout.
 */
function routeChecks(): string[] {
  const branch = stopBranch()
  expect(branch.includes('Promise.all('), 'no check runs outside checksWithin').toBe(false)
  const open = branch.indexOf("await checksWithin('open items at stop', {")
  expect(open, 'the checks run together, each within its deadline').toBeGreaterThan(0)
  const body = branch.slice(open, branch.indexOf('}, STOP_CHECKS_MS)', open)).replace(/^\s*\/\/.*$/gm, '')
  return [...body.matchAll(/^\s*\w+: \(\) => ([A-Za-z_$][\w$]*)\(/gm)].map((m) => m[1])
}

const thread = (id: string, title: string): OrgThread => ({ id, title, titled: true, state: 'answered', reply: 'Two metres.', messages: [{ id: 'm1', text: 'How tall?', via: 'chat', at: '2026-11-25T10:00:00.000Z' }], createdAt: '2026-11-25T10:00:00.000Z', updatedAt: '2026-11-25T10:01:00.000Z' } as OrgThread)

describe('every check of the Stop hook is classified', () => {
  it('the route runs exactly the checks listed here, in this order', () => {
    expect(routeChecks()).toEqual(Object.keys(CHECKS))
  })

  it('every reason the route sends back comes from one of them', () => {
    const joined = /const reason = \[([^\]]+)\]/.exec(stopBranch())?.[1] ?? ''
    expect(joined.split(',').map((x) => x.trim())).toEqual(['language?.reason', 'ack?.reason', 'requests?.reason', 'asks?.reason', 'owed?.reason', 'summaries?.reason', 'cards?.reason'])
  })
})

describe('a check that asks for an answer names no thread write', () => {
  for (const [name, c] of Object.entries(CHECKS).filter(([, x]) => x.kind === 'answers')) {
    it(`${name} (${c.file})`, () => {
      expect(codeOf(c.file)).not.toMatch(THREAD_WRITE)
    })
  }
})

describe('the no-reply check is never run for a session that writes card lines', () => {
  const src = fs.readFileSync(CHECKS.unrepliedAtStop.file, 'utf8')
  const fn = src.slice(src.indexOf('export async function unrepliedAtStop('))

  it('its texts ask for thread_update, which is why it is off there (the words stay for a session with the tag off)', () => {
    const t = thread('th-0000000000a1', 'Orchard fence')
    expect(unrepliedReason([t])).toMatch(THREAD_WRITE)
  })

  it('it answers nothing for such a session before it reads a thread or builds a text', () => {
    const gate = fn.indexOf('.tagsReplies(task)) return null')
    expect(gate, 'the gate').toBeGreaterThan(0)
    for (const later of ['readThreads(taskId)', 'unrepliedReason(']) {
      expect(fn.indexOf(later), later).toBeGreaterThan(gate)
    }
  })
})

describe('the card line check sends back only lines to write', () => {
  const src = codeOf(CHECKS.cardLinesAtStop.file)

  it('every text it sends is built from the one table, and every entry of the table is used', () => {
    const lines = [...src.matchAll(/\bline: (?!string\b)([^,}]+)/g)].map((m) => m[1].trim())
    expect(lines.length).toBeGreaterThan(0)
    const kinds = lines.map((l) => /^CARD_STOP_LINES\.(\w+)\(/.exec(l)?.[1] ?? `not from the table: ${l}`)
    expect([...new Set(kinds)].sort()).toEqual(Object.keys(CARD_STOP_LINES).sort())
  })

  it('the reason is built in one place, which ends it with the words that ask for lines alone', () => {
    expect([...src.matchAll(/\breason: (?!string\b)/g)]).toHaveLength(1)
    expect(src).toContain('reason: due.length ? cardStopReason(due.map((x) => x.line)) : null')
    for (const n of [1, 2, 5]) {
      const lines = Array.from({ length: n }, (_, i) => `line ${i + 1}.`)
      expect(cardStopReason(lines).endsWith(cardStopEnd(n)), `${n} lines`).toBe(true)
      expect(cardStopEnd(n)).toMatch(/^Write only (?:this line|these lines) now, .*no other words about (?:it|them): anything else you add is shown to him as chat\.$/)
    }
  })

  it('two things go back, each naming the line to write and no thread write', () => {
    const t = { id: 'th-0000000000a1', title: 'Orchard fence' }
    const texts: Record<keyof typeof CARD_STOP_LINES, string> = {
      unread: CARD_STOP_LINES.unread(`${t.id}: state is working, waiting, answered, done, needs, not "finished"`),
      missing: CARD_STOP_LINES.missing(t),
    }
    for (const [kind, text] of Object.entries(texts)) expect(text, kind).not.toMatch(THREAD_WRITE)
    expect(texts.missing).toContain(`<walnut-card thread="${t.id}" state="answered"/>`)
  })

  it('the check writes nothing: no store write, no decision, no close, no model read', () => {
    expect(src).not.toMatch(/\b(?:applyNeedsCard|applyCloseCard|patchThread|mergeThread|writeThreads\w*|mutateThreads|judge\w+|startDoneRead)\(/)
  })

  it('the hook\'s second stop of a turn (stop_hook_active) runs no card check', () => {
    const branch = stopBranch()
    const again = branch.slice(branch.indexOf("if (req.query.again === 'true') {"), branch.indexOf('const { checksWithin }'))
    expect(again).toContain('replyLanguageAtStop(')
    expect(again).not.toContain('cardLinesAtStop(')
  })
})
