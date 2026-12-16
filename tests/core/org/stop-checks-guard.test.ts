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
 *            thread_update, and the reason ends by asking for the lines and no other words.
 *   quiet    a turn Walnut's thread reminder alone started (experiment threads_reminder_quiet):
 *            its one note asks for the threads' own writes (a call or the line) and then the
 *            agent-ack line alone, so nothing it asks for is words in his chat; held once.
 *   rewrite  a reply that holds the agent's own thread list (experiment threads_list_hidden): its one
 *            note is hidden, takes the reply out of every chat, and asks for the same reply again
 *            without the list, so the rewrite takes its place; held once a turn.
 * The flow on a server is tests/e2e/reply-card-stop-quiet.test.ts.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import { ALIKE_NUDGES, CARD_STOP_CALLS, CARD_STOP_LINES, CARD_STOP_MAYBE, CARD_STOP_NO_HOLD, SAID_NUDGES, asksNoLine, cardStopEnd, cardStopReason, saidNudgeKey } from '../../../src/core/org/reply-card-stop.js'
import { answeredBeforeHimReason, staleSummaryReason } from '../../../src/core/org/thread-summary-stop.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import { REMINDER_QUIET_REASON } from '../../../src/core/sessions/reminder-quiet.js'
import { HIDDEN_FROM_CHAT_MARK, SENT_BACK_FOR_THREAD_LIST, SENT_BACK_FOR_THREADS, sentBackReply } from '../../../src/lib/hidden-from-chat.js'
import { THREAD_LIST_BARE_REASON, THREAD_LIST_REASON } from '../../../src/core/sessions/thread-list-stop.js'
import { ACK_LINE_ONLY, WRITE_STILL_FAILS } from '../../../src/lib/turn-end-marker.js'

const ROUTE = 'src/web/routes/api-v1.ts'

type Kind = 'answers' | 'off' | 'lines' | 'quiet' | 'rewrite'
/** Every check the Stop hook runs, in the route's order, with the file that holds its texts. */
const CHECKS: Record<string, { file: string; kind: Kind }> = {
  unansweredAtStop: { file: 'src/core/sessions/unanswered-at-stop.ts', kind: 'answers' },
  askUnansweredAtStop: { file: 'src/core/sessions/ask-unanswered.ts', kind: 'answers' },
  owedAtStop: { file: 'src/core/sessions/user-asks.ts', kind: 'answers' },
  staleSummariesAtStop: { file: 'src/core/org/thread-summary-stop.ts', kind: 'off' },
  cardLinesAtStop: { file: 'src/core/org/reply-card-stop.ts', kind: 'lines' },
  replyLanguageAtStop: { file: 'src/core/sessions/reply-language-stop.ts', kind: 'answers' },
  // His own words the turn took, answered with the agent-ack line alone (2026-12-03).
  ackOnPersonAtStop: { file: 'src/core/sessions/ack-on-person.ts', kind: 'answers' },
  // A turn the threads reminder alone started that ends in words on no thread (2026-12-13).
  reminderQuietAtStop: { file: 'src/core/sessions/reminder-quiet.ts', kind: 'quiet' },
  // A reply that holds the agent's own list of thread ids and states (2026-12-14).
  threadListAtStop: { file: 'src/core/sessions/thread-list-stop.ts', kind: 'rewrite' },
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
  return src.slice(start, src.indexOf('const { collectOpenItems }', start))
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
    expect(joined.split(',').map((x) => x.trim())).toEqual(['hidden', 'ack?.reason', 'requests?.reason', 'asks?.reason', 'owed?.reason', 'summaries?.reason', 'cards?.reason'])
  })
})

describe('a check that asks for an answer names no thread write', () => {
  for (const [name, c] of Object.entries(CHECKS).filter(([, x]) => x.kind === 'answers')) {
    it(`${name} (${c.file})`, () => {
      expect(codeOf(c.file)).not.toMatch(THREAD_WRITE)
    })
  }
})

describe('the summaries check is never run for a session that writes card lines', () => {
  const src = fs.readFileSync(CHECKS.staleSummariesAtStop.file, 'utf8')
  const fn = src.slice(src.indexOf('export async function staleSummariesAtStop('))

  it('its texts ask for thread_update, which is why it is off there (the words stay for a session with the tag off)', () => {
    const t = thread('th-0000000000a1', 'Orchard fence')
    expect(staleSummaryReason([t])).toMatch(THREAD_WRITE)
    expect(answeredBeforeHimReason([t], { at: '2026-11-25T11:00:00.000Z', thread: thread('th-0000000000a2', 'Seed order') })).toMatch(THREAD_WRITE)
  })

  it('it answers nothing for such a session before it reads a thread or builds a text', () => {
    const gate = fn.indexOf('.tagsReplies(task)) return null')
    expect(gate, 'the gate').toBeGreaterThan(0)
    for (const later of ['readThreads(taskId)', 'staleSummaryReason(', 'answeredBeforeHimReason(', 'markChecked(']) {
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
    expect(src).toContain('reason: due.length ? cardStopReason(due.map((x) => x.line), due.filter((x) => asksNoLine(x.kind)).length) : null')
    for (const n of [1, 2, 5]) {
      const lines = Array.from({ length: n }, (_, i) => `line ${i + 1}.`)
      expect(cardStopReason(lines).endsWith(cardStopEnd(n)), `${n} lines`).toBe(true)
      expect(cardStopEnd(n)).toMatch(/^Write only (?:this line|these lines) now, .*no other words about (?:it|them): anything else you add is shown to him as chat\.$/)
    }
  })

  it('a thing that asks for a call is named in one list, and its reason asks for the call and no words', () => {
    // The table's entries whose text names a thread_update call are the ones that ask for a call.
    const table = src.slice(src.indexOf('export const CARD_STOP_LINES'), src.indexOf('} as const;', src.indexOf('export const CARD_STOP_LINES')))
    const asking = [...table.matchAll(/^\s{2}(\w+): \(.*thread_update \{/gm)].map((m) => m[1])
    expect(asking.sort()).toEqual([...CARD_STOP_CALLS].sort())
    for (const n of [1, 2, 5]) {
      const lines = Array.from({ length: n }, (_, i) => `line ${i + 1}.`)
      for (let calls = 1; calls <= n; calls++) {
        const end = cardStopEnd(n, calls)
        expect(cardStopReason(lines, calls).endsWith(end), `${n} things, ${calls} calls`).toBe(true)
        expect(end).toMatch(calls === n
          ? /^Do that now and write no words about it: anything you add is shown to him as chat\.$/
          : /^Write only the lines asked for now, .*do what the rest name, and no other words about them: anything else you add is shown to him as chat\.$/)
      }
    }
  })

  it('no text of the table names a thread write: each names the line', () => {
    const t = { id: 'th-0000000000a1', title: 'Orchard fence' }
    const texts: Record<keyof typeof CARD_STOP_LINES, string> = {
      unread: CARD_STOP_LINES.unread(`${t.id}: state is working, waiting, answered, done, needs, not "finished"`),
      gone: CARD_STOP_LINES.gone(`${t.id} is closed: a new ask about it is a new thread, which Walnut files and names to you`),
      unnamed: CARD_STOP_LINES.unnamed('th-placeholder'),
      merge: CARD_STOP_LINES.merge(t.id, 'A thread cannot be merged into itself'),
      close: CARD_STOP_LINES.close(t.id, 'The user_words you quoted are not in a message of his in this thread written after everything said in it'),
      needs: CARD_STOP_LINES.needs(t.id, 'A question reaches the user only when it is theirs: name its user_kind'),
      missing: CARD_STOP_LINES.missing(t),
      returned: CARD_STOP_LINES.returned(t.id, ['since', 'decision']),
      nothing: CARD_STOP_LINES.nothing(t.id, 'handed'),
      said: CARD_STOP_LINES.said({ thread: t.id, what: 'continues', attr: 'continues="#9"', why: `#9 is no request of ${t.id}; its requests: #1, #2` }),
      alike: CARD_STOP_LINES.alike(t.id, { id: 'ask-0000000a1', ask: 'Larch or oak for the orchard fence posts?', on: 'th-0000000000b2' }),
    }
    for (const [kind, text] of Object.entries(texts)) expect(text, kind).not.toMatch(THREAD_WRITE)
    // The store's fields in a decision's refusal are given as the line's own attributes.
    expect(texts.needs).toContain('In a card line user_kind is kind="..." and user_kind_why is why="...".')
    expect(texts.missing).toContain(`<walnut-card thread="${t.id}" state="answered"/>`)
    // A close the store refused comes back as a line to write again, with the store's field under the line's name.
    expect(texts.close).toContain('In a card line user_words is words="...".')
    expect(texts.close).toMatch(/its line again with words="\.\.\." quoting him exactly\.$/)
    // A refused place names the line's attribute and the thread's numbers, and asks for the line again.
    expect(texts.said).toContain(`continues="#9" (#9 is no request of ${t.id}; its requests: #1, #2). Its line again with continues="..."`)
  })

  it('a decision line alike the task\'s open ask (ask-alike.ts) is asked once, and its reason ends as a call\'s: its answer may be no line', () => {
    expect(ALIKE_NUDGES).toBe(1)
    expect([...CARD_STOP_MAYBE]).toEqual(['alike'])
    expect(asksNoLine('alike')).toBe(true)
    expect(asksNoLine('waits')).toBe(true)
    expect(asksNoLine('missing')).toBe(false)
    const line = CARD_STOP_LINES.alike('th-0000000000a1', { id: 'ask-0000000a1', ask: 'Larch or oak for the orchard fence posts?', on: 'th-0000000000b2' })
    expect(line).toBe('the decision on th-0000000000a1 looks like the open "Larch or oak for the orchard fence posts?" on th-0000000000b2: if it is that one, its line again with decision="ask-0000000a1"; else write nothing.')
    expect(cardStopReason([line], 1)).toBe(`Walnut: ${line} ${cardStopEnd(1, 1)}`)
    // Its cost when sent (a send-back is rare, but its words go to the model): under 300 bytes for this ask.
    expect(Buffer.byteLength(cardStopReason([line], 1))).toBeLessThan(300)
    // Held once each pair, the line written all the same: both decisions show until the session says which.
    expect(src).toContain("(nudged.get(`${taskId}:${key}`) ?? 0) < ALIKE_NUDGES) things.push({ key, kind: 'alike'")
  })

  it('a place the turn end would refuse (threads_reply_said) holds a turn once; a stop that follows a hold runs no card check', () => {
    expect(SAID_NUDGES).toBe(1)
    // A line held for its apart split is tried on the split made on a copy, and keyed as the session wrote it (reply-card-apart.ts apartAtStop).
    expect(src).toContain('placeRefusedAtStop(on, c).map((r) => ({ ...r, thread: as })).filter((r) => (nudged.get(`${taskId}:${saidNudgeKey(r)}`) ?? 0) < SAID_NUDGES)')
    // Keyed on the value written, as every other hold: the same wrong value is held once, a new one once more.
    expect(saidNudgeKey({ thread: 'th-a', what: 'continues', attr: 'continues="#9"' })).not.toBe(saidNudgeKey({ thread: 'th-a', what: 'continues', attr: 'continues="#8"' }))
    // A held line is still held for the turn's end, at both spots: an end that cannot see it writes it all the same.
    expect(src.match(/if \(placeHeld\(tried\.card, tried\.file, c\.thread\) \|\| apartHeld\) \{ good\.push\(c\); continue; \}/g)?.length).toBe(2)
    expect(src).not.toMatch(/if \(placeHeld\(c\)\) continue;/)
    // The check is validateSaid itself, on the threads as they stand (thread-requests-said.ts saidRefusedNow), never a copy.
    expect(src).toContain('saidRefusedNow(file.threads, said)')
    expect(src).not.toMatch(/\bvalidateSaid\(/)
    // The hook's second stop of a turn (stop_hook_active) asks the route with again=true: only the language check runs there.
    const branch = stopBranch()
    const again = branch.slice(branch.indexOf("if (req.query.again === 'true') {"), branch.indexOf('const { checksWithin }'))
    expect(again).toContain('replyLanguageAtStop(')
    expect(again).not.toContain('cardLinesAtStop(')
  })

  it('a line that names no open thread, or no thread at all, holds no turn by itself: there is nothing to write in its place', () => {
    expect(src).toContain('open.some((x) => !CARD_STOP_NO_HOLD.includes(x.kind)) ? open : []')
    expect([...CARD_STOP_NO_HOLD].sort()).toEqual(['gone', 'unnamed'])
    // Each of them says so: no line is asked for in its place.
    const said: Record<string, string> = { gone: CARD_STOP_LINES.gone('th-0000000000a1 is closed'), unnamed: CARD_STOP_LINES.unnamed('none') }
    for (const kind of CARD_STOP_NO_HOLD) expect(said[kind], kind).toMatch(/That line is not written; give no line for it\.$/)
  })
})

describe('the threads reminder\'s hold asks for no words in his chat, once a turn', () => {
  it('its one note is hidden from every chat, takes the reply before it out, and ends on the ack line alone', () => {
    expect(REMINDER_QUIET_REASON.startsWith(HIDDEN_FROM_CHAT_MARK)).toBe(true)
    expect(REMINDER_QUIET_REASON).toContain(SENT_BACK_FOR_THREADS)
    expect(sentBackReply(`Stop hook feedback:\n${REMINDER_QUIET_REASON}`)).toBe(true)
    // Both ways a thread is written, then the ack line: what it asks for is never words to him.
    expect(REMINDER_QUIET_REASON).toMatch(/thread_update/)
    expect(REMINDER_QUIET_REASON).toMatch(/the thread's line in your reply/)
    expect(REMINDER_QUIET_REASON).toContain(`Then ${ACK_LINE_ONLY}`)
  })

  it('it never asks away the one report of a write that still fails after its fix', () => {
    expect(REMINDER_QUIET_REASON).toContain(WRITE_STILL_FAILS)
  })

  it('a stop that follows a hold (again) never runs it, and the route takes its held reply out of the live chat', () => {
    const branch = stopBranch()
    const again = branch.slice(branch.indexOf("if (req.query.again === 'true') {"), branch.indexOf('const { checksWithin }'))
    expect(again).not.toMatch(/reminderQuietAtStop|quiet/)
    expect(branch).toMatch(/if \(\(language \|\| quiet \|\| list\) && sid\) await sendReplyBackLive\(/)
    // One hidden note leads: the reminder's when it holds (the reply leaves every chat, so no translation of it is asked), then the thread list's, else the language one.
    expect(branch).toMatch(/const hidden = quiet\?\.reason \?\? list\?\.reason \?\? language\?\.reason\n/)
  })
})

describe('the thread list\'s hold asks for the reply again without the list, once a turn', () => {
  it('its one note is hidden from every chat, takes the reply before it out, and names no thread write', () => {
    expect(THREAD_LIST_REASON.startsWith(HIDDEN_FROM_CHAT_MARK)).toBe(true)
    expect(THREAD_LIST_REASON).toContain(SENT_BACK_FOR_THREAD_LIST)
    expect(sentBackReply(`Stop hook feedback:\n${THREAD_LIST_REASON}`)).toBe(true)
    expect(codeOf(CHECKS.threadListAtStop.file)).not.toMatch(THREAD_WRITE)
    expect(THREAD_LIST_REASON).toMatch(/Write the reply again whole/)
    expect(THREAD_LIST_REASON).toMatch(/Write no word about this note\.$/)
  })

  it('its short note for a reply of only ids and states: the same mark and words, one line, few bytes', () => {
    expect(THREAD_LIST_BARE_REASON.startsWith(HIDDEN_FROM_CHAT_MARK)).toBe(true)
    expect(THREAD_LIST_BARE_REASON).toContain(SENT_BACK_FOR_THREAD_LIST)
    expect(sentBackReply(`Stop hook feedback:\n${THREAD_LIST_BARE_REASON}`)).toBe(true)
    expect(THREAD_LIST_BARE_REASON).toMatch(/only thread ids and states\. Say in words what each one is/)
    expect(THREAD_LIST_BARE_REASON).not.toContain('\n')
    expect(Buffer.byteLength(THREAD_LIST_BARE_REASON, 'utf8')).toBeLessThanOrEqual(240)
    expect(THREAD_LIST_BARE_REASON).toMatch(/Write no word about this note\.$/)
  })

  it('a stop that follows a hold (again) never runs it', () => {
    const branch = stopBranch()
    const again = branch.slice(branch.indexOf("if (req.query.again === 'true') {"), branch.indexOf('const { checksWithin }'))
    expect(again).not.toMatch(/threadListAtStop|list/)
  })
})
