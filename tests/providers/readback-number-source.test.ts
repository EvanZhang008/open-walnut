/**
 * The readback check's number holds and a number passed on with its source named (src/lib/readback-kinds.ts
 * NUMBER_SOURCE_WHO, NUMBER_SOURCE_SAYS; the claim() of src/providers/readback-guard-hook.ts), run for real through
 * the hook's own commands.
 *
 * 2026-12-15: a lead that only leads opened 51 notes one night with every number of the note listed as "not read
 * by me" and why it could not read them, thresholds and its own counts too: the hold's words asked "whose word it
 * is and why you cannot read it now" of each number it met. The class: a session that passes on numbers someone
 * else read says so in one sentence that names the source (who read it, or where the original is), and that
 * sentence covers every number of the text, in a turn the person started and in one a notice started. What the
 * check holds stays held: a number with no source named, a cause, a thing told as done that nothing read.
 *
 * Class guard: every entry of the two word lists has a sentence here that passes because of it (a new entry with
 * none fails), each of those sentences is held once its source is taken out, and the traps (a vague "someone
 * says", source words in two sentences, a source inside fenced code) are held. Every example is made up.
 */
import { describe, it, expect, afterAll, afterEach } from 'vitest'
import { SHELLS, removeReadbackRoot, session, listEntries } from './readback-session.js'
import { NUMBER_SOURCE_WHO, NUMBER_SOURCE_SAYS, NUMBER_SOURCE_ASK, NOTICE_CLAIM_NUMBERS_MAX } from '../../src/lib/readback-kinds.js'

// Every hook run is a spawnSync: a macrotask between tests lets the worker answer vitest (readback-guard-hook.test.ts).
afterEach(() => new Promise<void>((done) => setImmediate(done)))
afterAll(removeReadbackRoot)

/** A notice that starts a turn and carries one share. */
const NOTE = '<walnut-message kind="peer-note" from="Greenhouse task">Bed 4 is at 61% moisture.</walnut-message>'
const trigger = (body: string) => `<walnut-message kind="trigger" from="Trigger: greenhouse watch">${body}</walnut-message>`

/**
 * Numbers the notice did not carry, with their source named in one sentence. Chinese ones as escapes:
 * "these numbers are what the greenhouse watch script read in its 12:52 run; 55% and 85% are the lines the script uses",
 * "task 4b19f203 reported: 40% of the beds are dry", "per the trigger's notice, 40% are dry",
 * "40% are dry, the source is the cron job", "the subagent measured 40%", "the board gives 40%",
 * "the monitoring reports 40% dry", "session 0a1b2c3d read it: 40%".
 */
const SOURCED: string[] = [
  'Task mszd2bes-d426 reported the readings: 40% of the beds are dry, 85% in the north row.',
  'The readings below are from task 4b19f203: 40% dry, 85% in the north row.',
  'Session 0a1b2c3d measured it: 40% of the beds are dry.',
  'Per <task-ref id="mszd2bes-d426" label="Greenhouse"/>, 40% of the beds are dry.',
  'The watch script read them at 12:52: 40% dry; 55% and 85% are the lines it uses.',
  'The trigger says 40% of the beds are dry.',
  'According to the cron job, 40% of the beds are dry.',
  'The subagent counted: 40% of the beds are dry.',
  'The dashboard gives 40% dry.',
  'The original is /home/u/greenhouse/readings.json: 40% of the beds are dry.',
  'Source: https://greenhouse.example/readings, 40% dry.',
  'The script gave 40% dry.',
  'It reports 40% dry, recorded in `~/greenhouse/readings.json`.',
  'The script uses 55% and 85% as its lines.',
  'The lines are set by the script: 55% and 85%.',
  'Written in ./notes/readings.md: 40% of the beds are dry.',
  'The script said 40%.',
  '\u8fd9\u4e9b\u6570\u662f greenhouse watch \u811a\u672c 12:52 \u8fd9\u4e00\u8f6e\u8bfb\u7684\uff0c55% \u548c 85% \u662f\u811a\u672c\u7528\u7684\u7ebf\u3002',
  '\u4efb\u52a1 4b19f203 \u62a5\u6765\uff1a40% \u7684\u82d7\u5e8a\u662f\u5e72\u7684\u3002',
  '\u6839\u636e\u89e6\u53d1\u5668\u7684\u901a\u77e5\uff0c40% \u662f\u5e72\u7684\u3002',
  '40% \u662f\u5e72\u7684\uff0c\u6765\u6e90\u662f\u5b9a\u65f6\u4efb\u52a1\u3002',
  '\u5b50\u4ee3\u7406\u6d4b\u51fa 40%\u3002',
  '\u770b\u677f\u7ed9\u51fa 40%\u3002',
  '\u76d1\u63a7\u62a5\u544a 40% \u662f\u5e72\u7684\u3002',
  '\u4f1a\u8bdd 0a1b2c3d \u8bfb\u5230\uff1a40%\u3002',
  // "read from the script: 40%", "the script reported back 40%", "the script found 40%", "40% is the script's count",
  // "the script worked out 40%", "40% comes from the script", "40% is taken from the script", "the original text is in
  // the script's output: 40%", "the reference is the script: 40%", "by the script, 40%", "the script set 40%",
  // "the script fixed the line at 40%", "kept in the script's log: 40%", "written in the script: 40%", "what the script
  // said: 40%", "passing on the script: 40%", "the script read out 40%", "the script gave 40%", "the script checked 40%",
  // "the script measured 40%", "what the script reported: 40%", "the script measured it at 40%", "computed by the script: 40%"
  '\u811a\u672c\u8bfb\u51fa 40%\u3002', '\u811a\u672c\u56de\u62a5 40%\u3002', '\u811a\u672c\u67e5\u5230 40%\u3002', '40% \u662f\u811a\u672c\u7edf\u8ba1\u7684\u3002',
  '\u811a\u672c\u7b97\u51fa 40%\u3002', '40% \u6765\u81ea\u811a\u672c\u3002', '40% \u51fa\u81ea\u811a\u672c\u3002', '\u539f\u6587\u5728\u811a\u672c\u7684\u8f93\u51fa\u91cc\uff1a40%\u3002',
  '\u51fa\u5904\u662f\u811a\u672c\uff1a40%\u3002', '\u4f9d\u636e\u811a\u672c\uff0c40%\u3002', '40% \u662f\u811a\u672c\u8bbe\u7684\u3002', '\u7ebf\u662f\u811a\u672c\u5b9a\u7684\uff1a40%\u3002',
  '\u8bb0\u5728\u811a\u672c\u7684\u65e5\u5fd7\u91cc\uff1a40%\u3002', '\u5199\u5728\u811a\u672c\u91cc\uff1a40%\u3002', '\u811a\u672c\u8bf4\u7684\uff1a40%\u3002', '\u8f6c\u8ff0\u811a\u672c\uff1a40%\u3002',
  '40% \u662f\u811a\u672c\u7ed9\u7684\u3002', '40% \u662f\u811a\u672c\u67e5\u7684\u3002', '40% \u662f\u811a\u672c\u6d4b\u7684\u3002', '40% \u662f\u811a\u672c\u62a5\u7684\u3002',
  '\u811a\u672c\u6d4b\u5230 40%\u3002', '40% \u662f\u811a\u672c\u7b97\u7684\u3002',
]
/** A number with no source a reader can go to: each is held. */
const UNSOURCED: string[] = [
  'About 40% of the beds are dry.',
  'Someone said 40% of the beds are dry.',
  'The report says 40% of the beds are dry.',
  'The vendor says about 40% less than last year.',
  'From what I remember, 40% of the beds are dry.',
  // Source words in two sentences name no source.
  'I looked at the script. From here it seems 40% of the beds are dry.',
  // A source inside fenced code is code.
  '```\n# from the script\n```\n40% of the beds are dry.',
  // A question about a source names none.
  'Is that from the script? 40% of the beds are dry.',
  // "40% of the beds are dry"; "it is said that 40% are dry"
  '40% \u7684\u82d7\u5e8a\u662f\u5e72\u7684\u3002',
  '\u636e\u8bf4 40% \u662f\u5e72\u7684\u3002',
]
const NUMBER_HOLD = /gives a number \("[^"]+"\)/
/** A fleet report: a timestamp and a share per bed, each share its own. */
const fleet = (beds: number) => Array.from({ length: beds }, (_, i) => `2026-12-15T12:${String(i % 60).padStart(2, '0')}:07Z bed-${i + 1} moisture ${(10 + i * 0.5).toFixed(1)}%`).join('\n')
/** The first of the sourced sentences that is not English. */
const SOURCED_ZH = SOURCED.find((t) => /[^\x00-\x7f]/.test(t))!

describe('readback check: a number passed on with its source named (class guard)', () => {
  it('every entry of the two lists has a sentence here that passes because of it', () => {
    const low = SOURCED.map((t) => t.toLowerCase())
    for (const list of [NUMBER_SOURCE_WHO, NUMBER_SOURCE_SAYS]) {
      for (const e of listEntries(list)) expect(low.some((t) => e.test(t)), String(e)).toBe(true)
    }
  })

  it('in a turn a notice started, one sentence that names the source lets the numbers go, to the chat and to a report op', () => {
    for (const text of SOURCED) {
      const s = session()
      s.ask(NOTE)
      expect(s.stop(text), text).toBeNull()
      const p = session()
      p.ask(NOTE)
      expect(p.pre('mcp__walnut__task_send', { to: 'Main', text })?.permissionDecision, text).toBeUndefined()
    }
  })

  it('in a turn the person started, with nothing read, the same sentence lets them go', () => {
    for (const text of SOURCED) {
      const s = session()
      s.ask('how dry are the beds?')
      expect(s.stop(text), text).toBeNull()
    }
  })

  it('a number with no source named is held in both kinds of turn, once', () => {
    for (const text of UNSOURCED) {
      const s = session()
      s.ask(NOTE)
      expect(s.stop(text)?.reason, text).toMatch(/gives a number \("[^"]+"\) the message it answers did not carry/)
      expect(s.stop(text, { active: true }), text).toBeNull()
      const p = session()
      p.ask('how dry are the beds?')
      expect(p.stop(text)?.reason, text).toMatch(NUMBER_HOLD)
      const q = session()
      q.ask(NOTE)
      expect(q.pre('mcp__walnut__task_send', { to: 'Main', text })?.permissionDecision, text).toBe('deny')
    }
  })

  it('the hold asks for one sentence on the source, for no list of the numbers and no reason; a phone number keeps its words', () => {
    const s = session()
    s.ask(NOTE)
    const r = s.stop(UNSOURCED[0]!)?.reason ?? ''
    expect(r).toContain(`or ${NUMBER_SOURCE_ASK}. Asked once.`)
    expect(NUMBER_SOURCE_ASK).toMatch(/in one sentence whose word it is/)
    expect(NUMBER_SOURCE_ASK).toMatch(/covers every number from that source: list no number one by one, and give no account of why you did not read it$/)
    expect(r).not.toContain('why you cannot read it now')
    const p = session()
    p.ask('how dry are the beds?')
    expect(p.stop(UNSOURCED[0]!)?.reason).toContain(`or ${NUMBER_SOURCE_ASK}. Asked once.`)
    const t = session()
    t.ask('who do I call?')
    expect(t.stop('Call the lab at (206) 555-0142 to book.')?.reason).toMatch(/gives a phone number.*or say whose word it is and why you cannot read it now\. Asked once\.$/)
  })

  it('a source sentence lets no cause through, and no thing told as done that nothing read', () => {
    const s = session()
    s.ask('why did the pump stop?')
    expect(s.stop('Task mszd2bes-d426 reported 40% of the beds are dry. The pump stopped because the fuse blew.')?.reason).toMatch(/gives a cause/)
    const n = session()
    n.ask(NOTE)
    expect(n.stop('Task mszd2bes-d426 reported 40% of the beds are dry. The pump stopped because the fuse blew.')?.reason).toMatch(/gives a cause/)
    const d = session()
    d.ask(NOTE)
    expect(d.stop('Task mszd2bes-d426 reports it is fixed and live in 1d5de8164e, and 40% faster.')?.reason).toMatch(/passes on or reports 1d5de8164e as done/)
    // A phone number is no number of a source: held as it was.
    const t = session()
    t.ask('who do I call?')
    expect(t.stop('The script gave 40% dry. Call the lab at (206) 555-0142 to book.')?.reason).toMatch(/gives a phone number/)
  })

  it('the made-up twin of the real note: a lead passes on a watch script\'s readings with one sentence, no list', () => {
    const s = session()
    s.ask(trigger('greenhouse watch, run of 12:52 UTC: 12 of 28 beds over the line, bed 4 at 80%, 68.9 L left of 85.8 L.'))
    // The readings the notice carried go as they are; the script's lines it did not carry go with the one sentence.
    const text = 'Bed 4 is at 80%, 68.9 L left of 85.8 L, 12 of 28 beds over the line. These are the watch script\'s readings of its 12:52 run; 55% and 85% are the lines the script uses.'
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
    const beds = 150
    expect(beds).toBeLessThan(NOTICE_CLAIM_NUMBERS_MAX)
    const s = session()
    s.ask(trigger(fleet(beds)))
    expect(s.stop(`Bed 1 is at 10.0%, bed ${beds} at ${(10 + (beds - 1) * 0.5).toFixed(1)}%.`)).toBeNull()
    // One it did not carry is held.
    const t = session()
    t.ask(trigger(fleet(beds)))
    expect(t.stop('Bed 3 is at 99.9%.')?.reason).toMatch(/gives a number \("99\.9%"\) the message it answers did not carry/)
    // A price given there as bare digits is still found.
    const u = session()
    u.ask(trigger('copay 30 a visit.\n' + fleet(20)))
    expect(u.stop('The copay is $30.')).toBeNull()
  })

  it('the state keeps them past a held turn end, and a key cut at the limit is no key', () => {
    const s = session()
    s.ask(trigger(fleet(150)))
    expect(s.stop('Noted.')).toBeNull()
    const line = s.state().split('\n').find((l) => l.startsWith('v\t')) ?? ''
    const keys = line.split('\t')[2]!.split(' ').filter(Boolean)
    expect(keys).toContain('%:84.5')
    expect(keys.every((k) => /^[%$rw]?:[^ ]+$/.test(k))).toBe(true)
    expect(s.stop('Bed 150 is at 84.5%.', { active: true })).toBeNull()
  })
})

describe('readback check: the source sentence, on every shell', () => {
  it.each(SHELLS)('%s passes a sourced number and holds an unsourced one', (shell) => {
    const s = session(shell)
    s.ask(NOTE)
    expect(s.stop(SOURCED[0]!)).toBeNull()
    expect(s.stop(SOURCED_ZH, { ascii: true })).toBeNull()
    const t = session(shell)
    t.ask(NOTE)
    expect(t.stop(UNSOURCED[0]!)?.reason).toMatch(NUMBER_HOLD)
    const u = session(shell)
    u.ask(trigger(fleet(150)))
    expect(u.stop('Bed 150 is at 84.5%.')).toBeNull()
  })
})
