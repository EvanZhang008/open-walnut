/**
 * The readback check's number holds and a number passed on with its source named (src/lib/readback-kinds.ts
 * NUMBER_SOURCE_ID, NUMBER_SOURCE_READER, NUMBER_SOURCE_PLACE, NUMBER_SOURCE_ALL; unsourced() of
 * src/providers/readback-guard-hook.ts), run for real through the hook's own commands.
 *
 * 2026-12-15: a lead that only leads opened 51 notes one night with every number of the note listed as "not read
 * by me" and why it could not read them, thresholds and its own counts too: the hold's words asked "whose word it
 * is and why you cannot read it now" of each number it met. The class: a session that passes on numbers someone
 * else read says so in one sentence that names the source, in a turn the person started and in one a notice
 * started. That sentence speaks for the numbers in it, for the list it opens, and for every number of the text
 * when it says so. What the check holds stays held: a number in a sentence with no source, a cause, a thing told
 * as done that nothing read.
 *
 * Class guard: every entry of the source lists has a sentence here that passes, and the same sentence with that
 * entry's words taken out is held (a new entry with no sentence fails, and so does one that passes for another
 * reason). The texts a review found passing wrongly (a sourced sentence beside one told from memory, "dashboard",
 * "per" and "from" in a sentence about a price, a word shaped like an id, Chinese words that end another word)
 * are held. Every example is made up.
 */
import { describe, it, expect, afterAll, afterEach } from 'vitest'
import { SHELLS, removeReadbackRoot, session, listEntries } from './readback-session.js'
import {
  NUMBER_SOURCE_ID, NUMBER_SOURCE_READER, NUMBER_SOURCE_READER_SAYS, NUMBER_SOURCE_PLACE, NUMBER_SOURCE_ALL, NUMBER_SOURCE_ASK,
} from '../../src/lib/readback-kinds.js'

// Every hook run is a spawnSync: a macrotask between tests lets the worker answer vitest (readback-guard-hook.test.ts).
afterEach(() => new Promise<void>((done) => setImmediate(done)))
afterAll(removeReadbackRoot)

/** A notice that starts a turn and carries one share. */
const NOTE = '<walnut-message kind="peer-note" from="Greenhouse task">Bed 4 is at 61% moisture.</walnut-message>'
const trigger = (body: string) => `<walnut-message kind="trigger" from="Trigger: greenhouse watch">${body}</walnut-message>`
const NUMBER_HOLD = /gives a number \("[^"]+"\)/
const NOT_CARRIED = /gives a number \("[^"]+"\) the message it answers did not carry/
/** A fleet report: a timestamp and two shares of their own per bed. */
const fleet = (beds: number) => Array.from({ length: beds }, (_, i) =>
  `2026-12-15T12:${String(i % 60).padStart(2, '0')}:07Z bed-${i + 1} moisture ${(10 + i * 0.1).toFixed(1)}% shade ${(50 + i * 0.1).toFixed(1)}%`).join('\n')

/** The reply a turn a notice started ends on: held (its reason) or let go (undefined). */
const afterNote = (text: string): string | undefined => {
  const s = session()
  s.ask(NOTE)
  return s.stop(text)?.reason
}

/** A task or session by its id: enough alone. Chinese: "task 4b19f203: 40% of the beds are dry", "session 0a1b2c3d's numbers: 40%". */
const BY_ID: string[] = [
  'Task mszd2bes-d426: 40% of the beds are dry, 85% in the north row.',
  'Bed 3 is at 40% (worker 4b19f203).',
  '<task-ref id="65238747" label="Greenhouse"/> has 40% of the beds dry.',
  '\u4efb\u52a1 4b19f203\uff1a40% \u7684\u82d7\u5e8a\u662f\u5e72\u7684\u3002',
  '\u4f1a\u8bdd 0a1b2c3d \u7684\u6570\uff1a40%\u3002',
]
/** A reader, one per entry, each with "reported". Chinese: script, trigger, cron job, subagent, board, monitoring + "reported 40%". */
const BY_READER: string[] = [
  'The watch script reported 40% dry.',
  'The trigger reported 40% dry.',
  'The cron job reported 40% dry.',
  'The subagent reported 40% dry.',
  'The dashboard reported 40% dry.',
  '\u811a\u672c\u62a5\u6765 40%\u3002', '\u89e6\u53d1\u5668\u62a5\u6765 40%\u3002', '\u5b9a\u65f6\u4efb\u52a1\u62a5\u6765 40%\u3002', '\u5b50\u4ee3\u7406\u62a5\u6765 40%\u3002', '\u770b\u677f\u62a5\u6765 40%\u3002', '\u76d1\u63a7\u62a5\u6765 40%\u3002',
]
/**
 * What makes the reader the source, one per entry, each with the script. Chinese: "40% is what the script read",
 * "the script read 40%", "the script read out 40%", "40% is what the script reported", "the script reported 40%",
 * "the script's report: 40%", "40% is what the script gave", "the script gave 40%", "the script measured 40%",
 * "the script measured out 40%", "the script found 40%", "the script counted: 40%", "the script worked out 40%",
 * "40% comes from the script", "40% is taken from the script", "the source is the script: 40%", "by the script, 40%",
 * "going by the script, 40%", "passing on the script: 40%", "the script's reading: 40%".
 */
const READER_SAYS: string[] = [
  'The 40% was read by the script.',
  'The script reads 40% dry.',
  'The script reported 40% dry.',
  'The script reports 40% dry.',
  'The script measured 40% dry.',
  'The script counted 40% dry.',
  'The script says 40% are dry.',
  'The script said 40% are dry.',
  'The script gave 40% dry.',
  'The script gives 40% dry.',
  'According to the script, 40% are dry.',
  '40% are dry, per the watch script.',
  'The watch script\'s readings: 40% dry.',
  // "40% is what the script found" (a reader with cha de right after it)
  '40% \u662f\u811a\u672c\u67e5\u7684\u3002',
  '40% \u662f\u811a\u672c\u8bfb\u7684\u3002', '\u811a\u672c\u8bfb\u5230 40%\u3002', '\u811a\u672c\u8bfb\u51fa 40%\u3002', '40% \u662f\u811a\u672c\u62a5\u7684\u3002', '\u811a\u672c\u62a5\u6765 40%\u3002', '\u811a\u672c\u62a5\u544a\uff1a40%\u3002',
  '40% \u662f\u811a\u672c\u7ed9\u7684\u3002', '\u811a\u672c\u7ed9\u51fa 40%\u3002', '\u811a\u672c\u6d4b\u5230 40%\u3002', '\u811a\u672c\u6d4b\u51fa 40%\u3002', '\u811a\u672c\u67e5\u5230 40%\u3002', '\u811a\u672c\u7edf\u8ba1\uff1a40%\u3002',
  '\u811a\u672c\u7b97\u51fa 40%\u3002', '40% \u6765\u81ea\u811a\u672c\u3002', '40% \u51fa\u81ea\u811a\u672c\u3002', '\u6765\u6e90\u662f\u811a\u672c\uff1a40%\u3002', '\u6839\u636e\u811a\u672c\uff0c40%\u3002', '\u4f9d\u636e\u811a\u672c\uff0c40%\u3002',
  '\u8f6c\u8ff0\u811a\u672c\uff1a40%\u3002', '\u811a\u672c\u7684\u8bfb\u6570\uff1a40%\u3002',
]
/** A file or a link named as the source. Chinese: "the original is in ...", "see ...". */
const BY_PLACE: string[] = [
  'From /home/u/greenhouse/readings.json: 40% of the beds are dry.',
  'The source is `~/greenhouse/readings.json`: 40% dry.',
  '40% dry, see logs/watch.csv.',
  '40% dry, per https://greenhouse.example/readings.',
  'Recorded in ./notes/readings.md: 40% dry.',
  '\u539f\u6587\u5728 /home/u/greenhouse/readings.json\uff1a40% \u662f\u5e72\u7684\u3002',
  '40% \u662f\u5e72\u7684\uff0c\u89c1 logs/watch.csv\u3002',
]
/**
 * A source sentence that speaks for the numbers of the whole text, one per entry, each beside numbers in sentences
 * of their own. Chinese: "all the numbers / each number below / these numbers / the numbers below / the numbers
 * above / all the figures / the figures of this note / the readings / the numbers here ... are what the script read".
 */
const REST = ' Bed 1 is at 40%. The lines are 55% and 85%.'
const REST_ZH = '\u82d7\u5e8a 1 \u662f 40%\u3002\u7ebf\u662f 55% \u548c 85%\u3002'
const FOR_ALL: string[] = [
  `All the numbers here are from the watch script.${REST}`,
  `The numbers below are from the watch script.${REST}`,
  `These readings are from the watch script.${REST}`,
  `\u6240\u6709\u6570\u90fd\u662f\u811a\u672c\u8bfb\u7684\u3002${REST_ZH}`, `\u4e0b\u9762\u6bcf\u4e2a\u6570\u90fd\u662f\u811a\u672c\u8bfb\u7684\u3002${REST_ZH}`, `\u8fd9\u4e9b\u6570\u662f\u811a\u672c\u8bfb\u7684\u3002${REST_ZH}`,
  `\u4ee5\u4e0b\u6570\u5b57\u662f\u811a\u672c\u8bfb\u7684\u3002${REST_ZH}`, `\u4ee5\u4e0b\u7684\u6570\u662f\u811a\u672c\u8bfb\u7684\u3002${REST_ZH}`, `\u4e0b\u9762\u7684\u6570\u662f\u811a\u672c\u8bfb\u7684\u3002${REST_ZH}`,
  `${REST_ZH}\u4e0a\u9762\u7684\u6570\u662f\u811a\u672c\u8bfb\u7684\u3002`, `${REST_ZH}\u4ee5\u4e0a\u6570\u5b57\u662f\u811a\u672c\u8bfb\u7684\u3002`, `${REST_ZH}\u4ee5\u4e0a\u7684\u6570\u662f\u811a\u672c\u8bfb\u7684\u3002`,
  `\u5168\u90e8\u6570\u5b57\u662f\u811a\u672c\u8bfb\u7684\u3002${REST_ZH}`, `\u672c\u6761\u6570\u5b57\u90fd\u662f\u811a\u672c\u8bfb\u7684\u3002${REST_ZH}`, `\u8bfb\u6570\u90fd\u662f\u811a\u672c\u8bfb\u7684\u3002${REST_ZH}`, `\u8fd9\u91cc\u7684\u6570\u90fd\u662f\u811a\u672c\u8bfb\u7684\u3002${REST_ZH}`,
]

/** One sourced sentence speaks for no other (review 2026-12-15). */
const MIXED = 'The script gave 61% dry. The new pump costs $40 and lasts 3 years.'
/** A number in a sentence that names no source a reader can go to: each is held. */
const UNSOURCED: string[] = [
  'About 40% of the beds are dry.',
  'Someone said 40% of the beds are dry.',
  'The report says 40% of the beds are dry.',
  'The vendor says about 40% less than last year.',
  'From what I remember, 40% of the beds are dry.',
  MIXED,
  'The new pump costs $40 and lasts 3 years. The script gave 61% dry.',
  'Task mszd2bes-d426 reported 61% moisture. Fixing it costs $120, about 30% more than last year.',
  // The source at its sentence's end speaks for nothing after it.
  'These come from the script. The new pump costs $40.',
  'These come from the script\nThe new pump costs $40.',
  // The reader's word alone, with "per" or "from" about something else.
  'The dashboard plan costs $40 per seat.',
  'About 30% of users open the dashboard from their phone.',
  'The new tariff triggered a 20% price rise from last year.',
  'Hosted cron costs $15 per month.',
  'The script is 40% faster now.',
  // A word shaped like an id.
  'Since december-2026 the plan costs $40 a month.',
  'The baseline-2025 plan is 40% cheaper.',
  'Run 20261215-1200 shows 40% dry.',
  // A path that is no source.
  'The fix in src/core/pump.ts makes it 40% faster.',
  // Source words in two sentences, a source inside fenced code, a question about a source.
  'I looked at the script. From here it seems 40% of the beds are dry.',
  '```\n# from the script\n```\n40% of the beds are dry.',
  'Is that from the script? 40% of the beds are dry.',
  // Speaking for all the numbers with no source named.
  'All the numbers here are right. Bed 1 is at 40%.',
  // The list a source sentence opens ends at the empty line.
  'Readings from the watch script:\n- bed 1 at 61%\n- bed 2 at 61%\n\nThe new pump costs $40.',
  // "40% of the beds are dry"; "it is said that 40% are dry"; "the forecast growth is 30%, the monitoring sees it so
  // too"; "30% of the monitoring cost is storage"; "a certain share is 40%, the script too"
  '40% \u7684\u82d7\u5e8a\u662f\u5e72\u7684\u3002',
  '\u636e\u8bf4 40% \u662f\u5e72\u7684\u3002',
  '\u9884\u6d4b\u7684\u589e\u957f\u662f 30%\uff0c\u76d1\u63a7\u4e5f\u8fd9\u4e48\u770b\u3002',
  '\u76d1\u63a7\u8d39\u7528\u7684 30% \u662f\u5b58\u50a8\u3002',
  '\u4e00\u5b9a\u7684\u6bd4\u4f8b\u662f 40%\uff0c\u811a\u672c\u4e5f\u4e00\u6837\u3002',
]

describe('readback check: a number passed on with its source named (class guard)', () => {
  const lists: Array<[string, string, string[]]> = [
    ['NUMBER_SOURCE_ID', NUMBER_SOURCE_ID, BY_ID],
    ['NUMBER_SOURCE_READER', NUMBER_SOURCE_READER, BY_READER],
    ['NUMBER_SOURCE_READER_SAYS', NUMBER_SOURCE_READER_SAYS, READER_SAYS],
    ['NUMBER_SOURCE_PLACE', NUMBER_SOURCE_PLACE, BY_PLACE],
    ['NUMBER_SOURCE_ALL', NUMBER_SOURCE_ALL, FOR_ALL],
  ]

  // One test per entry and per text: a long loop of hook runs in one test passes the test time limit on a loaded host.
  const entries = lists.flatMap(([name, list, examples]) => listEntries(list).map((e) => [name, String(e), e, examples.map((t) => t.toLowerCase())] as const))
  it.each(entries)('%s %s has a sentence that passes, and is held with the entry\'s words taken out', (_name, _entry, e, low) => {
    const text = low.find((t) => e.test(t))
    expect(text, String(e)).toBeDefined()
    expect(afterNote(text!), text).toBeUndefined()
    const without = text!.replace(e, ' it ')
    expect(afterNote(without), `${String(e)}: ${without}`).toMatch(NOT_CARRIED)
  })

  it.each([...BY_ID, ...BY_READER, ...READER_SAYS, ...BY_PLACE, ...FOR_ALL])('passes in a turn a notice started, to the chat and to a report op, and in a turn the person started: %s', (text) => {
    expect(afterNote(text), text).toBeUndefined()
    const p = session()
    p.ask(NOTE)
    expect(p.pre('mcp__walnut__task_send', { to: 'Main', text })?.permissionDecision, text).toBeUndefined()
    const s = session()
    s.ask('how dry are the beds?')
    expect(s.stop(text), text).toBeNull()
  })

  it.each(UNSOURCED)('a number in a sentence with no source named is held in both kinds of turn, once: %s', (text) => {
    const s = session()
    s.ask(NOTE)
    expect(s.stop(text)?.reason, text).toMatch(NOT_CARRIED)
    expect(s.stop(text, { active: true }), text).toBeNull()
    const p = session()
    p.ask('how dry are the beds?')
    expect(p.stop(text)?.reason, text).toMatch(NUMBER_HOLD)
    const q = session()
    q.ask(NOTE)
    expect(q.pre('mcp__walnut__task_send', { to: 'Main', text })?.permissionDecision, text).toBe('deny')
  })

  it('the number a mixed text is held for is the one with no source', () => {
    expect(afterNote('The script gave 40% dry. The new pump costs $45 and lasts 3 years.')).toMatch(/gives a number \("\$45"\)/)
    expect(afterNote('Readings from the watch script:\n- bed 1 at 40%\n- bed 2 at 85%\n\nThe new pump costs $45.')).toMatch(/gives a number \("\$45"\)/)
    expect(afterNote('Readings from the watch script:\n- bed 1 at 40%\n- bed 2 at 85%')).toBeUndefined()
  })

  it('the hold asks for one sentence on the source, for no list of the numbers and no reason; a phone number keeps its words', () => {
    const r = afterNote(UNSOURCED[0]!) ?? ''
    expect(r).toContain(`or ${NUMBER_SOURCE_ASK}. Asked once.`)
    expect(r).not.toContain('why you cannot read it now')
    expect(NUMBER_SOURCE_ASK).toContain('in one sentence')
    expect(NUMBER_SOURCE_ASK).toContain('List no number one by one')
    const p = session()
    p.ask('how dry are the beds?')
    expect(p.stop(UNSOURCED[0]!)?.reason).toContain(`or ${NUMBER_SOURCE_ASK}. Asked once.`)
    const t = session()
    t.ask('who do I call?')
    expect(t.stop('Call the lab at (206) 555-0142 to book.')?.reason).toContain('or say whose word it is, and which task reads it at its source and how, or what you tried and how it failed. Asked once.')
  })

  it('a source sentence lets no cause through, no phone number, and no thing told as done that nothing read', () => {
    const cause = 'Task mszd2bes-d426 reported 40% of the beds are dry. The pump stopped because the fuse blew.'
    const s = session()
    s.ask('why did the pump stop?')
    expect(s.stop(cause)?.reason).toMatch(/gives a cause/)
    expect(afterNote(cause)).toMatch(/gives a cause/)
    expect(afterNote('Task mszd2bes-d426 reports it is fixed and live in 1d5de8164e, and 40% faster.')).toMatch(/passes on or reports 1d5de8164e as done/)
    const t = session()
    t.ask('who do I call?')
    expect(t.stop('The script gave 40% dry. Call the lab at (206) 555-0142 to book.')?.reason).toMatch(/gives a phone number/)
  })

  it('the made-up twin of the real note: a lead passes on a watch script\'s readings with one sentence, no list', () => {
    const s = session()
    s.ask(trigger('greenhouse watch, run of 12:52 UTC: 12 of 28 beds over the line, bed 4 at 80%, 68.9 L left of 85.8 L.'))
    // The readings the notice carried go as they are; the script's lines it did not carry go with the one sentence.
    const text = 'All the numbers here are from the watch script\'s 12:52 run. Bed 4 is at 80%, 68.9 L left of 85.8 L, 12 of 28 beds over the line. Its lines are 55% and 85%.'
    expect(s.pre('mcp__walnut__task_send', { to: 'Main', text })?.permissionDecision).toBeUndefined()
    expect(s.stop(text)).toBeNull()
    // Without the sentence, a line the notice did not carry is still asked once.
    const t = session()
    t.ask(trigger('greenhouse watch, run of 12:52 UTC: bed 4 at 80%.'))
    expect(t.pre('mcp__walnut__task_send', { to: 'Main', text: 'Bed 4 is at 80%; the lines are 55% and 85%.' })?.permissionDecisionReason).toMatch(/gives a number \("55%"\) the message it answers did not carry/)
  })
})

describe('readback check: the numbers a notice carried', () => {
  it('every share of a long report is carried, its last as its first (was: the first 60 numbers)', () => {
    const beds = 300
    const s = session()
    s.ask(trigger(fleet(beds)))
    expect(s.stop(`Bed 1 is at 10.0%, bed ${beds} at ${(10 + (beds - 1) * 0.1).toFixed(1)}% with shade ${(50 + (beds - 1) * 0.1).toFixed(1)}%.`)).toBeNull()
    // One it did not carry is held.
    const t = session()
    t.ask(trigger(fleet(beds)))
    expect(t.stop('Bed 3 is at 99.9%.')?.reason).toMatch(/gives a number \("99\.9%"\) the message it answers did not carry/)
    // A price given there as bare digits is still found.
    const u = session()
    u.ask(trigger('copay 30 a visit.\n' + fleet(20)))
    expect(u.stop('The copay is $30.')).toBeNull()
  })

  it('the state keeps them past a held turn end, with no half key at the limit', () => {
    const s = session()
    s.ask(trigger(fleet(300)))
    expect(s.stop('Noted.')).toBeNull()
    const line = s.state().split('\n').find((l) => l.startsWith('v\t')) ?? ''
    const keys = line.split('\t')[2]!.split(' ').filter(Boolean)
    expect(keys).toContain('%:79.9')
    expect(keys.every((k) => /^[%$rw]?:[^ ]+$/.test(k))).toBe(true)
    expect(s.stop('Bed 300 has shade 79.9%.', { active: true })).toBeNull()
    // Far more shares than the keys hold: the ones kept are whole, and one past them is asked.
    const t = session()
    t.ask(trigger(Array.from({ length: 1500 }, (_, i) => `bed-${i} ${(1000 + i * 0.37).toFixed(2)}%`).join('\n')))
    expect(t.stop('Noted.')).toBeNull()
    const kept = (t.state().split('\n').find((l) => l.startsWith('v\t')) ?? '').split('\t')[2]!.split(' ').filter(Boolean)
    expect(kept.length).toBeGreaterThan(400)
    expect(kept.every((k) => /^%:1[0-9][0-9][0-9]([.][0-9]+)?$/.test(k) || /^:[0-9.]+$/.test(k))).toBe(true)
  })
})

describe('readback check: the source sentence, on every shell', () => {
  it.each(SHELLS)('%s passes a sourced number, holds an unsourced one, and carries a long report', (shell) => {
    const s = session(shell)
    s.ask(NOTE)
    expect(s.stop(BY_ID[0]!)).toBeNull()
    expect(s.stop(FOR_ALL.find((t) => /[^\x00-\x7f]/.test(t))!, { ascii: true })).toBeNull()
    const t = session(shell)
    t.ask(NOTE)
    expect(t.stop(MIXED)?.reason).toMatch(NOT_CARRIED)
    const u = session(shell)
    u.ask(trigger(fleet(300)))
    expect(u.stop('Bed 300 has shade 79.9%.')).toBeNull()
  })
})
