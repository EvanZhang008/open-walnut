/**
 * His chat message is chat until a line of the node's takes it (experiment threads_chat_first, part 2
 * of threads_agent_files: src/core/org/thread-chat-first.ts). The pure parts, with each switch set
 * as this file needs it:
 *   - forNowMark: `chatOnly` beside `forNow` only with both switches on;
 *   - placeTurn: which thread takes the turn's messages, by the turn's lines alone (design 2.3);
 *   - chatLeftLine: the reminder, at most 4 messages, 40 characters each;
 *   - the per-message note (thread-capture.ts threadHintText): an offer, no placement ask; off, as before;
 *   - the prompt (session-context.ts withAgentFiles): the one-matter card rule swapped, smaller, off byte for byte;
 *   - filesUserAsks: Main and a lead keep his unanswered messages only with the switch on.
 * Made-up garden data (compost, tomato, acme).
 */
import { afterEach, describe, expect, it } from 'vitest'
import { emptyThreads, fileMessage, type OrgThread } from '../../../src/core/org/threads-model.js'
import { chatFirstNow, owesNoLine, setAgentFiles, setChatFirst } from '../../../src/core/org/thread-agent-files.js'
import { chatLeftLine, placementLines, placeTurn } from '../../../src/core/org/thread-chat-first.js'
import { forNowMark, setOneMatter } from '../../../src/core/org/thread-one-matter.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { threadHintText, type ThreadHintState } from '../../../src/core/org/thread-capture.js'
import { AGENT_FILES_TAG_RULE, ONE_MATTER_TAG_RULE, ONE_MATTER_TAG_RULE_JOINS, ONE_MATTER_TAG_RULE_UNDER, ONE_TAG_HEAD_NOTE } from '../../../src/core/org/thread-rules.js'
import { reversioned, THREADS_RULE_VARIANTS, withAgentFiles, withLayers } from '../../../src/core/sessions/session-context.js'
import { setFollowUpJoins, setThreadsLayers } from '../../../src/core/org/thread-layers-switch.js'
import { filesUserAsks } from '../../../src/core/sessions/user-asks.js'
import type { CardTag } from '../../../src/lib/card-tag.js'

const AT = '2026-12-16T09:00:00.000Z'
const both = (on: boolean) => { setAgentFiles(on); setChatFirst(on) }
afterEach(() => { both(false); setOneMatter(false); setReplyTag(false); setThreadsLayers(false); setFollowUpJoins(false) })

const thread = (id: string, more: Partial<OrgThread> = {}): OrgThread => ({ id, title: id, state: 'answered', messages: [], createdAt: AT, updatedAt: AT, by: 'task:garden', ...more })
const line = (thread: string, more: Partial<CardTag> = {}): CardTag => ({ thread, state: 'answered', ...more })

describe('forNowMark: chat only with both switches on', () => {
  it('marks a new thread of his chat words chat only with one matter, card lines, agent files and chat first on', () => {
    setOneMatter(true); setReplyTag(true)
    expect(forNowMark({ via: 'chat' }, AT)).toEqual({ forNow: AT })
    setChatFirst(true)
    expect(chatFirstNow(), 'threads_chat_first alone is not in force').toBe(false)
    expect(forNowMark({ via: 'chat' }, AT)).toEqual({ forNow: AT })
    setAgentFiles(true)
    expect(forNowMark({ via: 'chat', asksLines: true }, AT)).toEqual({ forNow: AT, chatOnly: AT })
    // A session asked no card lines (Main or a lead without threads_kept_by_walnut): no end would settle the mark, so none is set (review N3).
    expect(forNowMark({ via: 'chat' }, AT)).toEqual({ forNow: AT })
    // His Follow up names its thread, and a letter is no chat: never marked.
    expect(forNowMark({ via: 'chat', threadId: 'th-compost', asksLines: true }, AT)).toEqual({})
    expect(forNowMark({ via: 'letter', asksLines: true }, AT)).toEqual({})
    setReplyTag(false)
    expect(forNowMark({ via: 'chat', asksLines: true }, AT)).toEqual({})
  })

  it('the filing itself makes a chat-only thread, and the Stop check owes no line for it', () => {
    setOneMatter(true); setReplyTag(true); both(true)
    const r = fileMessage(emptyThreads('garden'), { text: 'Which compost suits the tomato beds?', via: 'chat', at: AT, sid: 's1', asksLines: true })
    expect(r.created).toBe(true)
    expect(r.thread).toMatchObject({ forNow: AT, chatOnly: AT })
    expect(owesNoLine(r.thread)).toBe(true)
    both(false)
    expect(owesNoLine(r.thread)).toBe(false)
  })
})

describe('placeTurn: the turn\'s lines alone place his messages', () => {
  const compost = thread('th-compost', { state: 'working' })
  const acme = thread('th-acme')
  const p1 = thread('th-p1', { state: 'new' })
  const p2 = thread('th-p2', { state: 'new' })
  const all = [compost, acme, p1, p2]
  const place = (lines: CardTag[], marked = [p1, p2]) => Object.fromEntries(placeTurn(all, lines, marked))

  it('one line for th-compost: both unplaced messages join it', () => {
    expect(place([line('th-compost')])).toEqual({ 'th-p1': { how: 'join', into: 'th-compost' }, 'th-p2': { how: 'join', into: 'th-compost' } })
  })

  it('a line titling P1 and nothing for P2: P1 opened, P2 joins P1', () => {
    expect(place([line('th-p1', { title: 'Tomato label' })])).toEqual({ 'th-p1': { how: 'opened' }, 'th-p2': { how: 'join', into: 'th-p1' } })
  })

  it('lines for two threads and none for P: chat; a merge line on P puts it on its target', () => {
    expect(place([line('th-compost'), line('th-acme')], [p1])).toEqual({ 'th-p1': { how: 'chat' } })
    expect(place([line('th-compost'), line('th-acme'), { thread: 'th-p1', merge: 'th-acme' }], [p1])).toEqual({ 'th-p1': { how: 'opened' } })
  })

  it('a merge line writes its target only: with it the one thread written, P joins that target', () => {
    expect(place([{ thread: 'th-p1', merge: 'th-compost' }], [p1, p2])).toEqual({ 'th-p1': { how: 'opened' }, 'th-p2': { how: 'join', into: 'th-compost' } })
  })

  it('no line: chat', () => {
    expect(place([])).toEqual({ 'th-p1': { how: 'chat' }, 'th-p2': { how: 'chat' } })
  })

  it('the one thread written waits on his decision, or is closed: chat, never a join', () => {
    const needs = thread('th-acme-order', { state: 'needs', options: ['Order now', 'Wait'] })
    expect(Object.fromEntries(placeTurn([...all, needs], [line('th-acme-order', { state: 'needs' })], [p1]))).toEqual({ 'th-p1': { how: 'chat' } })
    const closed = thread('th-old', { closed: { at: AT, by: 'human' } })
    expect(Object.fromEntries(placeTurn([...all, closed], [line('th-old')], [p1]))).toEqual({ 'th-p1': { how: 'chat' } })
  })
})

describe('chatLeftLine: the reminder', () => {
  it('names each message by number and words, 40 characters each, at most 4', () => {
    expect(chatLeftLine([])).toBe('')
    expect(chatLeftLine([{ req: 12, text: 'fix the tomato label' }])).toBe('- On no thread, kept as chat: #12 "fix the tomato label". To track one: thread_file with his words.')
    const long = 'thanks, and how is the weather looking for the compost turning on Saturday?'
    const text = chatLeftLine([1, 2, 3, 4, 5, 6].map((n) => ({ req: n, text: `${long} ${n}` })))
    expect(text.match(/#\d+ "/g)).toHaveLength(4)
    expect(text).toContain(' and 2 more.')
    for (const q of text.match(/"[^"]*"/g)!) expect(JSON.parse(q).length).toBeLessThanOrEqual(40)
    // Without a number (threads_requests off): the words alone; unicode kept.
    expect(chatLeftLine([{ text: 'tomate à la ferme' }])).toContain('"tomate à la ferme"')
  })

  it('names the messages a join put on a thread too, each part with the same caps (review F4)', () => {
    expect(chatLeftLine([], new Map([['th-compost', [{ req: 12, text: 'also book the dentist for Friday' }]]]))).toBe('- Put on th-compost: #12 "also book the dentist for Friday".')
    const both = chatLeftLine([{ req: 14, text: 'thanks' }], new Map([['th-compost', [{ req: 12, text: 'and the acme order' }, { req: 13, text: 'x'.repeat(60) }]]]))
    expect(both).toBe(`- Put on th-compost: #12 "and the acme order"; #13 "${'x'.repeat(39)}\u2026". On no thread, kept as chat: #14 "thanks". To track one: thread_file with his words.`)
    const many = chatLeftLine([], new Map([['th-compost', [1, 2, 3, 4, 5].map((n) => ({ req: n, text: `acme ${n}` }))]]))
    expect(many.match(/#\d+ "/g)).toHaveLength(4)
    expect(many).toContain(' and 1 more.')
  })
})

describe('placementLines: the turn\'s lines as the placement reads them (review F2)', () => {
  it('a merge the store already made still writes its target; one not made yet stays a merge; an id merged away names where it went', () => {
    const file = { threads: [thread('th-compost', { was: ['th-p1'] }), thread('th-p1', { state: 'new', closed: { at: AT, by: 'task:garden', how: 'acked' }, mergedInto: { id: 'th-compost', title: 'th-compost', at: AT, by: 'task:garden' } }), thread('th-p2', { state: 'new' })] }
    const lines = placementLines(file, [{ cards: [{ thread: 'th-p1', merge: 'th-compost' }] }, { cards: [{ thread: 'th-p2', merge: 'th-acme' }] }])
    expect(lines).toEqual([{ thread: 'th-compost', named: 'th-p1' }, { thread: 'th-p2', merge: 'th-acme' }])
    // With the first alone, the turn's one thread is compost: an unplaced message joins it.
    const p3 = thread('th-p3', { state: 'new' })
    expect(Object.fromEntries(placeTurn([...file.threads, p3], placementLines(file, [{ cards: [{ thread: 'th-p1', merge: 'th-compost' }] }]), [p3]))).toEqual({ 'th-p3': { how: 'join', into: 'th-compost' } })
  })
})

describe('the note on his message', () => {
  const base: ThreadHintState = { threadId: 'th-p1', title: 'compost', created: true, duplicate: false, followUp: false, open: [{ id: 'th-acme', title: 'Acme order', state: 'answered' }], closed: [], card: true, said: { req: 12 } }

  it('a chat-only thread: an offer of its id, no placement ask, no open list', () => {
    setOneMatter(true)
    const text = threadHintText({ ...base, chatNote: true })
    expect(text).toBe('his message (#12) is chat until a thread takes it; th-p1 if you open one for it.')
    expect(text).not.toContain('End with')
    expect(text).not.toContain('Open:')
  })

  it('a chat-only note still names a decision waiting on him and the threads closed since (review F6)', () => {
    setOneMatter(true)
    const text = threadHintText({ ...base, chatNote: true, open: [...base.open, { id: 'th-venue', title: 'Venue', state: 'needs' }], closed: [{ id: 'th-old', title: 'Old', how: 'acked', by: 'human' }] } as ThreadHintState)
    expect(text).toBe('his message (#12) is chat until a thread takes it; th-p1 if you open one for it. th-venue waits on him: if this answers it, say so there. Closed since: th-old (by him).')
  })

  it('off (no chat-only mark): the words of before, byte for byte', () => {
    setOneMatter(true)
    const text = threadHintText(base)
    expect(text).toBe(threadHintText({ ...base, chatNote: undefined }))
    expect(text).toMatch(/^filed as new thread th-p1 for now \(#12\)\. Open: th-acme "Acme order"\. End with: /)
  })
})

describe('the prompt: the one-matter card rule gives way', () => {
  const variants = () => [THREADS_RULE_VARIANTS.task.one.tag, THREADS_RULE_VARIANTS.org.one.tagOn, THREADS_RULE_VARIANTS.org.one.tagOff]
  const bytes = (s: string) => Buffer.byteLength(s, 'utf8')

  it('on: the new rule in, none of the three forms and no note clause, and shorter', () => {
    both(true)
    for (const layers of [false, true]) {
      for (const joins of [false, true]) {
        setThreadsLayers(layers); setFollowUpJoins(joins)
        for (const v of variants()) {
          const was = withLayers(v, true)
          const now = withAgentFiles(was)
          expect(now).toContain(AGENT_FILES_TAG_RULE)
          for (const r of [ONE_MATTER_TAG_RULE, ONE_MATTER_TAG_RULE_UNDER, ONE_MATTER_TAG_RULE_JOINS, ONE_TAG_HEAD_NOTE]) expect(now).not.toContain(r)
          expect(bytes(now)).toBeLessThan(bytes(was))
        }
      }
    }
    // It replaces a form and the note clause together: smaller than the two, and than the largest form alone (design 2.8).
    for (const r of [ONE_MATTER_TAG_RULE, ONE_MATTER_TAG_RULE_UNDER, ONE_MATTER_TAG_RULE_JOINS]) expect(bytes(AGENT_FILES_TAG_RULE)).toBeLessThan(bytes(r) + bytes(ONE_TAG_HEAD_NOTE))
    expect(bytes(AGENT_FILES_TAG_RULE)).toBeLessThan(bytes(ONE_MATTER_TAG_RULE_JOINS))
  })

  it('off, or threads_agent_files off: byte for byte the text of part 1', () => {
    for (const v of variants()) expect(withAgentFiles(v)).toBe(v)
    setChatFirst(true)
    for (const v of variants()) expect(withAgentFiles(v), 'chat first alone is not in force').toBe(v)
  })

  it('a rule text with no card-line form is left alone', () => {
    both(true)
    expect(withAgentFiles(THREADS_RULE_VARIANTS.task.one.kept)).toBe(THREADS_RULE_VARIANTS.task.one.kept)
  })

  it('the task block is reversioned, so a running session hears the new words', () => {
    both(true)
    const block = THREADS_RULE_VARIANTS.task.one.tag
    const next = reversioned(block, withAgentFiles(block))
    const version = (s: string) => /\((v[0-9a-f]{8})\)/.exec(s.slice(0, s.indexOf('\n')))?.[1]
    expect(version(block)).toBeTruthy()
    expect(version(next)).not.toBe(version(block))
  })
})

describe('filesUserAsks: Main and a lead keep his unanswered messages only with the switch on', () => {
  it('main and lead only where the chat-only mark is set (both switches, one matter, card lines); other tasks always; a plugin task never', () => {
    for (const role of ['main', 'lead'] as const) expect(filesUserAsks({ org_role: role })).toBe(false)
    expect(filesUserAsks({})).toBe(true)
    both(true)
    // Review F7: the same condition as forNowMark's, so a node whose messages each still get a card keeps no second record.
    for (const role of ['main', 'lead'] as const) expect(filesUserAsks({ org_role: role })).toBe(false)
    setOneMatter(true); setReplyTag(true)
    for (const role of ['main', 'lead'] as const) expect(filesUserAsks({ org_role: role })).toBe(true)
    expect(filesUserAsks({ plugin_only: true })).toBe(false)
    expect(filesUserAsks(null)).toBe(false)
  })
})
