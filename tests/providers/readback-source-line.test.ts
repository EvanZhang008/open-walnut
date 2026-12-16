/**
 * The readback check and a source line (src/lib/readback-kinds.ts SOURCE_LINE, SOURCE_LINE_HEARD; srcline(), heard()
 * and idkeys() of src/providers/readback-guard-hook.ts), run for real through the hook's own commands.
 *
 * 2026-12-16: a lead's reply tagged nine sentences "the author says", "the author's view", "the author's words", and
 * the user told it: "you do not have to keep telling me the author's words ... you are the leader, you own all of
 * it". The holds asked for a mark next to each cause it had not read itself, and the lead's own instructions for one
 * on each claim. The class: a session that passes a task's findings on tells them in its own words and ends with one
 * line, "Source: task <id>", naming a task whose message reached it or whose report it read. That line speaks for
 * the causes and numbers of the whole text, and "not checked" in it needs no reason. What is held stays held: no
 * line, a line naming an id the session never heard from, a path alone, a thing told as done that one read checks,
 * a write not read back, a phone number.
 *
 * Class guard: every label of SOURCE_LINE_LABELS, every envelope attribute of SOURCE_LINE_HEARD and every op of
 * WALNUT_RELAYED_READS has a case here that passes by it. Every example is made up.
 */
import { describe, it, expect, afterAll, afterEach } from 'vitest'
import { SHELLS, removeReadbackRoot, session } from './readback-session.js'
import { SOURCE_LINE_LABELS, SOURCE_LINE_HEARD, SOURCE_LINE_ASK, SOURCE_LINE_IDS_MAX, WALNUT_RELAYED_READS } from '../../src/lib/readback-kinds.js'

// Every hook run is a spawnSync: a macrotask between tests lets the worker answer vitest (readback-guard-hook.test.ts).
afterEach(() => new Promise<void>((done) => setImmediate(done)))
afterAll(removeReadbackRoot)

const ID = 'mk7w2abc-d426'
/** A worker's reply reaches the lead: a cause and a share. */
const REPORT = `<walnut-message kind="reply" from="Cache worker [0a1b2c3d]" from-session="0a1b2c3d-1111-4222-8333-444455556666" from-task="${ID}" request="rq-1a2b3c4d5e6f">The build broke because the cache key changed. 25% of the shards failed.</walnut-message>`
/** The lead's own words: a cause and a share, with nothing read by it. Chinese: "the build failed because the cache key changed with the new compiler flag; 25% of the shards failed". */
const OWN = 'The build broke because the cache key changed with the new compiler flag, and 25% of the shards failed. Next: pin the key.'
const OWN_ZH = '\u6784\u5efa\u5931\u8d25\u662f\u56e0\u4e3a\u7f13\u5b58\u952e\u968f\u65b0\u7684\u7f16\u8bd1\u53c2\u6570\u53d8\u4e86\uff0c25% \u7684\u5206\u7247\u5931\u8d25\u4e86\u3002'
const LINE = `Source: task ${ID}, its report /home/u/work/report.md; not checked by me.`
/** "source: the reply of task <id>, file /home/u/work/report.md, I did not check" */
const LINE_ZH = `\u6765\u6e90\uff1a\u4efb\u52a1 ${ID} \u7684\u56de\u590d\uff0c\u6587\u4ef6 /home/u/work/report.md\uff0c\u6211\u6ca1\u6838\u5bf9\u3002`
const CAUSE = /gives a cause/
const NOT_CHECKED = /says it did not check what it passes on/

/** In a turn the report started: held (its reason) or let go (undefined). */
const afterReport = (text: string): string | undefined => {
  const s = session()
  s.ask(REPORT)
  return s.stop(text)?.reason
}
/** In a turn the person started, after the report came in an earlier turn. */
const afterPerson = (text: string): string | undefined => {
  const s = session()
  s.ask(REPORT)
  expect(s.stop('Noted.')).toBeNull()
  s.ask('why did the build break?')
  return s.stop(text)?.reason
}

describe('readback check: a source line passes a task\'s findings on in the session\'s own words (class guard)', () => {
  /** One line per label. Chinese: "source: task <id>", "origin: task <id>". */
  const LINES = [`Source: task ${ID}.`, `Sources: task ${ID} and its report.`, `\u6765\u6e90\uff1a\u4efb\u52a1 ${ID}`, `\u51fa\u5904\uff1a\u4efb\u52a1 ${ID}`]
  it.each(SOURCE_LINE_LABELS.map((l) => [l] as const))('the label %s opens a line that passes, and the same line under another word is held', (label) => {
    const line = LINES.find((t) => new RegExp(`^${label}[:\uff1a]`, 'i').test(t))
    expect(line, label).toBeDefined()
    expect(afterReport(`${OWN}\n\n${line}`), line).toBeUndefined()
    expect(afterPerson(`${OWN}\n\n${line}`), line).toBeUndefined()
    const other = line!.replace(new RegExp(`^${label}`, 'i'), 'Note')
    expect(afterReport(`${OWN}\n\n${other}`), other).toMatch(CAUSE)
  })

  it.each(SOURCE_LINE_HEARD.map((a) => [a] as const))('an envelope\'s %s is an id a source line may name', (attr) => {
    const s = session()
    s.ask(`<walnut-message kind="notification" from="Walnut" ${attr}="${ID}">Its result is in its reply: the build broke because the cache key changed.</walnut-message>`)
    expect(s.stop(`${OWN}\n\n${LINE}`)).toBeNull()
  })

  it.each(WALNUT_RELAYED_READS.map((op) => [op] as const))('a read of a report with %s names an id a source line may name, and is no read of the source', (op) => {
    const s = session()
    s.ask('why did the build break?')
    s.post(`mcp__walnut__${op}`, { id: ID }, { text: 'the build broke because the cache key changed' })
    expect(s.stop(OWN)?.reason).toMatch(CAUSE)
    const t = session()
    t.ask('why did the build break?')
    t.post(`mcp__walnut__${op}`, { id: ID }, { text: 'the build broke because the cache key changed' })
    expect(t.stop(`${OWN}\n\n${LINE}`)).toBeNull()
  })

  it('the line passes in both kinds of turn, in Chinese, at a report op, with a bullet or bold mark, and for a number alone', () => {
    for (const text of [
      `${OWN}\n\n${LINE}`, `${OWN_ZH}\n\n${LINE_ZH}`, `${OWN}\n- ${LINE}`, `${OWN}\n\n**Source:** task ${ID}.`, `${LINE}\n\n${OWN}`,
      `The new pump costs $45.\n\nSource: task ${ID}.`,
      `The worker says the build broke; I did not check.\n\n${LINE}`,
    ]) {
      expect(afterReport(text), text).toBeUndefined()
      expect(afterPerson(text), text).toBeUndefined()
      const p = session()
      p.ask(REPORT)
      expect(p.pre('mcp__walnut__task_send', { to: 'Main', text })?.permissionDecision, text).toBeUndefined()
      expect(p.pre('mcp__walnut__thread_update', { id: 'th-0a1b2c3d4e5f', reply: text })?.permissionDecision, text).toBeUndefined()
    }
  })

  it('the id of a full task id, a session id and a short form is the same id', () => {
    for (const named of ['mk7w2abc', 'MK7W2ABC-D426', 'session 0a1b2c3d', '0a1b2c3d-1111-4222-8333-444455556666']) {
      expect(afterReport(`${OWN}\n\nSource: ${named}.`), named).toBeUndefined()
    }
  })

  it('a rewrite with the line settles a cause that was sent back', () => {
    const s = session()
    s.ask(REPORT)
    expect(s.stop(OWN)?.reason).toMatch(CAUSE)
    expect(s.stop(`${OWN}\n\n${LINE}`, { active: true })).toBeNull()
    const p = session()
    p.ask(REPORT)
    expect(p.pre('mcp__walnut__task_send', { to: 'Main', text: OWN })?.permissionDecisionReason).toMatch(CAUSE)
    expect(p.pre('mcp__walnut__task_send', { to: 'Main', text: `${OWN}\n\n${LINE}` })?.permissionDecision).toBeUndefined()
  })
})

describe('readback check: what a source line does not pass', () => {
  it('no line, a line that names no id heard from, a path alone, a label inside a sentence or in quoted words: held', () => {
    for (const text of [
      OWN, OWN_ZH,
      `${OWN}\n\nSource: task zq9x8w7v-0f0f.`,
      `${OWN}\n\nSource: /home/u/work/report.md.`,
      `${OWN}\n\nSource: the worker.`,
      `${OWN} The source: task ${ID}.`,
      `${OWN}\n\n\u300cSource: task ${ID}\u300d`,
      // The id on the next line is no part of the source line.
      `${OWN}\n\nSource: the worker\ntask ${ID} also ran.`,
    ]) {
      expect(afterReport(text), text).toMatch(CAUSE)
      expect(afterPerson(text), text).toMatch(CAUSE)
    }
    // A session that heard from nobody has no id to name.
    const s = session()
    s.ask('why did the build break?')
    expect(s.stop(`${OWN}\n\nSource: task ${ID}.`)?.reason).toMatch(CAUSE)
  })

  it('a relay marked not checked with no line is asked as before', () => {
    expect(afterReport('The worker says the build broke; I did not check.')).toMatch(NOT_CHECKED)
  })

  it('a thing told as done that one read checks, a write not read back and a phone number are held with the line too', () => {
    expect(afterReport(`It is fixed and live in 1d5de8164e.\n\n${LINE}`)).toMatch(/passes on or reports 1d5de8164e as done/)
    const s = session()
    s.ask(REPORT)
    s.bash('git push origin fix-cache')
    expect(s.stop(`The fix is pushed.\n\nSource: task ${ID}.`)?.reason).toMatch(/not read back/)
    const t = session()
    t.ask(REPORT)
    expect(t.stop('Noted.')).toBeNull()
    t.ask('who do I call?')
    expect(t.stop(`Call the lab at (206) 555-0142 to book.\n\n${LINE}`)?.reason).toMatch(/gives a phone number/)
  })

  it('the holds say how to write the line', () => {
    expect(afterReport(OWN)).toContain(`; or, ${SOURCE_LINE_ASK}. It is sent back until one of them`)
    expect(afterReport('The worker says the build broke; I did not check.')).toContain(`Or, ${SOURCE_LINE_ASK}. Asked once.`)
    expect(afterPerson('The new pump costs $45.')).toContain('A closing line "Source: task <id>" that names a task that reported to you covers the whole text too.')
    expect(SOURCE_LINE_ASK).toContain('in your own words')
    expect(SOURCE_LINE_ASK).toContain('no label on each sentence')
  })
})

describe('readback check: the ids a session heard from', () => {
  it('are kept past a turn end, whole, within their limit', () => {
    const s = session()
    s.ask(REPORT)
    expect(s.stop('Noted.')).toBeNull()
    const line = () => s.state().split('\n').find((l) => l.startsWith('s\t')) ?? ''
    expect(line().split('\t')[2]!.split(' ')).toEqual(expect.arrayContaining(['mk7w2abc', '0a1b2c3d']))
    // Far more ids than the limit holds: the newest stay, each whole, and an id of the last report still passes.
    for (let i = 0; i < 40; i++) {
      s.ask(Array.from({ length: 10 }, (_, j) => `<walnut-message kind="notification" from="Walnut" about-task="t${String(i * 10 + j).padStart(7, '0')}-0a0a">moved</walnut-message>`).join('\n'))
    }
    s.ask(REPORT)
    expect(s.stop(`${OWN}\n\n${LINE}`)).toBeNull()
    const kept = line().split('\t')[2]!.split(' ').filter(Boolean)
    expect(kept.join(' ').length).toBeLessThanOrEqual(SOURCE_LINE_IDS_MAX)
    expect(kept.every((k) => /^[0-9a-z]{8}$/.test(k))).toBe(true)
    expect(kept).toContain('mk7w2abc')
    expect(kept).not.toContain('t0000000')
  })
})

describe('readback check: the made-up twin of the real reply', () => {
  it('a lead tells a reviewer\'s points in its own words with one closing line, and nothing is held', () => {
    const s = session()
    s.ask(`<walnut-message kind="reply" from="Review worker [5e6f7a8b]" from-session="5e6f7a8b-1111-4222-8333-444455556666" from-task="rv3k9pqr-1c2d" request="rq-0f0e0d0c0b0a">The author replied on the review: the retry is there because the first scrape can race the controller start; 2 of 9 runs failed without it.</walnut-message>`)
    expect(s.stop('Noted.')).toBeNull()
    s.ask('so should we keep the retry?')
    const own = 'Keep the retry. It is there because the first scrape can race the controller start, and without it about 22% of runs failed. The operator has no such retry yet, so that is the next change.'
    expect(s.stop(own)?.reason).toMatch(/gives a (cause|number)/)
    const t = session()
    t.ask(`<walnut-message kind="reply" from="Review worker [5e6f7a8b]" from-task="rv3k9pqr-1c2d">The author replied on the review.</walnut-message>`)
    expect(t.stop('Noted.')).toBeNull()
    t.ask('so should we keep the retry?')
    expect(t.stop(`${own}\n\nSource: task rv3k9pqr-1c2d (the author's reply on the review); not checked by me.`)).toBeNull()
  })
})

describe('readback check: a source line, on every shell', () => {
  it.each(SHELLS)('%s passes the line, in Chinese too, and holds a reply with none', (shell) => {
    const run = (text: string, ascii = false) => {
      const s = session(shell)
      s.ask(REPORT)
      return s.stop(text, { ascii })?.reason
    }
    expect(run(`${OWN}\n\n${LINE}`)).toBeUndefined()
    expect(run(`${OWN_ZH}\n\n${LINE_ZH}`, true)).toBeUndefined()
    expect(run(OWN)).toMatch(CAUSE)
    expect(run(`${OWN}\n\nSource: task zq9x8w7v-0f0f.`)).toMatch(CAUSE)
  })
})
