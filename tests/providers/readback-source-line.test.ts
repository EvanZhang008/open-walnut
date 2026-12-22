/**
 * The readback check and a source line (src/lib/readback-kinds.ts SOURCE_LINE, SOURCE_LINE_HEARD; srcline(), heard()
 * and idkeys() of src/providers/readback-guard-hook.ts), run for real through the hook's own commands.
 *
 * 2026-12-16: a lead's reply tagged nine sentences "the author says", "the author's view", "the author's words", and
 * the user told it: "you do not have to keep telling me the author's words ... you are the leader, you own all of
 * it". The holds asked for a mark next to each cause it had not read itself, and the lead's own instructions for one
 * on each claim. The class: a session that passes a task's findings on tells them in its own words and ends with one
 * line, "Source: task <id>", naming a task whose reply or note reached it or whose report it read. That line speaks
 * for what those words carried (a cause: the text's causes; a number: its numbers), and "not checked" in it needs no
 * reason. What is held stays held: no line, a line naming an id the session never heard from, one that only handed
 * work on or that a status notice was about, one from more than a day ago, a path alone, a thing told as done that
 * one read checks, a write not read back, a phone number.
 *
 * Class guard: every label of SOURCE_LINE_LABELS, every kind of SOURCE_LINE_KINDS with every attribute of
 * SOURCE_LINE_HEARD and every op of WALNUT_RELAYED_READS has a case here that passes by it. Every example is made up.
 */
import { describe, it, expect, afterAll, afterEach } from 'vitest'
import { SHELLS, removeReadbackRoot, session } from './readback-session.js'
import { SOURCE_LINE_LABELS, SOURCE_LINE_KINDS, SOURCE_LINE_HEARD, SOURCE_LINE_ASK, SOURCE_LINE_IDS_MAX, KNOWN_READ_HOURS, WALNUT_RELAYED_READS } from '../../src/lib/readback-kinds.js'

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

  const SAID = 'The build broke because the cache key changed. 25% of the shards failed.'
  it.each(SOURCE_LINE_KINDS.flatMap((k) => SOURCE_LINE_HEARD.map((a) => [k, a] as const)))('a %s envelope\'s %s is an id a source line may name', (kind, attr) => {
    const s = session()
    s.ask(`<walnut-message kind="${kind}" from="Cache worker" ${attr}="${ID}">${SAID}</walnut-message>`)
    expect(s.stop(`${OWN}\n\n${LINE}`)).toBeNull()
    // Another kind of envelope, or an attribute that says what a notice is about, names no source.
    const t = session()
    t.ask(`<walnut-message kind="notification" from="Walnut" ${attr}="${ID}" about-task="${ID}">${SAID}</walnut-message>`)
    expect(t.stop(`${OWN}\n\n${LINE}`)?.reason).toBeDefined()
  })

  it.each(WALNUT_RELAYED_READS.map((op) => [op] as const))('a read of a report with %s names an id a source line may name, and is no read of the source', (op) => {
    const s = session()
    s.ask('why did the build break?')
    s.post(`mcp__walnut__${op}`, { id: ID }, { text: 'the build broke because the cache key changed; 25% of the shards failed' })
    expect(s.stop(OWN)?.reason).toMatch(CAUSE)
    const t = session()
    t.ask('why did the build break?')
    t.post(`mcp__walnut__${op}`, { id: ID }, { text: 'the build broke because the cache key changed; 25% of the shards failed' })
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
      expect(p.pre('mcp__walnut__human_inbox_send', { subject: 'Pump', markdown: text })?.permissionDecision, text).toBeUndefined()
    }
  })

  it('the id of a full task id, a session id and a short form is the same id; an id of letters only is one too', () => {
    for (const named of ['mk7w2abc', 'MK7W2ABC-D426', 'session 0a1b2c3d', '0a1b2c3d-1111-4222-8333-444455556666']) {
      expect(afterReport(`${OWN}\n\nSource: ${named}.`), named).toBeUndefined()
    }
    const s = session()
    s.ask(REPORT.replace(ID, 'mxqslxcb-1a2b'))
    expect(s.stop(`${OWN}\n\nSource: task mxqslxcb-1a2b; not checked by me.`)).toBeNull()
  })

  it('the line may carry a heading mark, a list number, a table bar, a note in brackets, a dash, or its id on the next line', () => {
    for (const line of [`## Source: task ${ID}`, `1. Source: task ${ID}`, `| Source: task ${ID} |`, `Source (not checked): task ${ID}`, `Source - task ${ID}`, `Source:\ntask ${ID}, its report.`]) {
      expect(afterReport(`${OWN}\n\n${line}`), line).toBeUndefined()
    }
  })

  it('a rewrite with the line settles a cause that was sent back', () => {
    const s = session()
    s.ask(REPORT)
    expect(s.stop(OWN)?.reason).toMatch(CAUSE)
    expect(s.stop(`${OWN}\n\n${LINE}`, { active: true })).toBeNull()
    // A short reply with the line settles it too (review 12-16: only a long one did).
    const t = session()
    t.ask(REPORT)
    expect(t.stop(OWN)?.reason).toMatch(CAUSE)
    expect(t.stop(`It broke because the cache key changed.\n\nSource: task ${ID}.`, { active: true })).toBeNull()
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

  it('a task that only handed work on, a task a status notice was about, and a word of some call are no source (review 2026-12-16)', () => {
    const guess = `CI is slow because the host is overloaded.\n\nSource: task ${ID}.`
    // A lead's note that asks for work and tells nothing.
    const s = session()
    s.ask(`<walnut-message kind="peer-note" from="Build lead" from-task="${ID}">Please look into why CI is slow. Reply when done.</walnut-message>`)
    expect(s.stop(guess)?.reason).toMatch(CAUSE)
    // A status notice about a task.
    const t = session()
    t.ask(`<walnut-message kind="notification" from="Walnut" about-task="${ID}" outcome="status">It moved to Working because its lead asked.</walnut-message>`)
    expect(t.stop(guess)?.reason).toMatch(CAUSE)
    // The id as some other argument of a read, or of a read of something that is no task's report.
    const u = session()
    u.ask('why is CI slow?')
    u.post('mcp__walnut__thread_get', { id: 'th-0a1b2c3d4e5f', task: ID }, { text: 'it is slow because the host is overloaded' })
    expect(u.stop(guess)?.reason).toMatch(CAUSE)
    // The person's own message that quotes an attribute.
    const v = session()
    v.ask(`what does from-task="${ID}" mean?`)
    expect(v.stop(guess)?.reason).toMatch(CAUSE)
  })

  it('the line speaks for what the task\'s words carried: a cause it did not give, or a number it did not give, is held', () => {
    const s = session()
    s.ask(`<walnut-message kind="reply" from="Cache worker" from-task="${ID}">The build broke because the cache key changed.</walnut-message>`)
    expect(s.stop(`The build broke because the cache key changed, and 87% of the shards failed.\n\nSource: task ${ID}.`)?.reason).toMatch(/gives a number \("87%"\)/)
    const t = session()
    t.ask(`<walnut-message kind="reply" from="Cache worker" from-task="${ID}">25% of the shards failed.</walnut-message>`)
    expect(t.stop(`${OWN}\n\nSource: task ${ID}.`)?.reason).toMatch(CAUSE)
  })

  it('an id is a source for a day from when its words came, whatever came after (review 2026-12-16)', () => {
    const T0 = 1797000000
    const H = 3600
    const END = (KNOWN_READ_HOURS + 6) * H
    /** `other`: how long before the question another task's report came (0: none came). */
    const run = (named: string, other: number) => {
      const s = session()
      s.at(T0)
      s.ask(REPORT)
      expect(s.stop('Noted.')).toBeNull()
      if (other) {
        s.at(T0 + END - other)
        s.ask(REPORT.replace(ID, 'nb5t1xyz-0c0c').replace('0a1b2c3d', '9f8e7d6c'))
        expect(s.stop('Noted.')).toBeNull()
      }
      s.at(T0 + END)
      s.ask('why did the build break?')
      return s.stop(`${OWN}\n\nSource: task ${named}.`)?.reason
    }
    expect(run(ID, 0)).toMatch(CAUSE)
    expect(run(ID, 10 * H)).toMatch(CAUSE)
    expect(run('nb5t1xyz-0c0c', 1 * H)).toBeUndefined()
    // Hours old within the day: a source still for what was found (told as holding now, lib/readback-old-report.ts holds it).
    expect(run('nb5t1xyz-0c0c', 10 * H)).toBeUndefined()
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
    expect(afterPerson('The new pump costs $45.')).toContain('A closing line "Source: task <id>" that names a task that reported numbers to you covers the whole text too.')
    expect(SOURCE_LINE_ASK).toContain('in your own words')
    expect(SOURCE_LINE_ASK).toContain('no label on each sentence')
  })
})

describe('readback check: the ids a session heard from', () => {
  it('are kept past a turn end, each with what its words carried, the newest within the limit', () => {
    const s = session()
    s.ask(REPORT)
    expect(s.stop('Noted.')).toBeNull()
    // (An entry is id:what its words carried:when its newest report was made, the last for lib/readback-old-report.ts.)
    const entries = () => s.state().split('\n').filter((l) => l.startsWith('s\t')).map((l) => l.split('\t')[2]!)
    const keys = () => entries().map((e) => e.replace(/:\d+$/, ''))
    expect(keys()).toEqual(expect.arrayContaining(['mk7w2abc:cn', '0a1b2c3d:cn']))
    // Far more ids than the limit: the newest stay, and an id heard from again is among them.
    for (let i = 0; i < 15; i++) {
      s.ask(Array.from({ length: 10 }, (_, j) => `<walnut-message kind="reply" from="Worker" from-task="t${String(i * 10 + j).padStart(7, '0')}-0a0a">It broke because the key changed.</walnut-message>`).join('\n'))
    }
    s.ask(REPORT)
    expect(s.stop(`${OWN}\n\n${LINE}`)).toBeNull()
    const kept = keys()
    expect(kept.length).toBe(SOURCE_LINE_IDS_MAX)
    expect(kept.every((k) => /^[0-9a-z]{8}:(c|n|cn)$/.test(k))).toBe(true)
    expect(entries().every((e) => /^[0-9a-z]{8}:(c|n|cn):\d{9,}$/.test(e))).toBe(true)
    expect(kept).toContain('mk7w2abc:cn')
    expect(kept).toContain('t0000149:c')
    expect(kept).not.toContain('t0000000:c')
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
    t.ask(`<walnut-message kind="reply" from="Review worker [5e6f7a8b]" from-task="rv3k9pqr-1c2d">The author replied on the review: the retry is there because the first scrape can race the controller start; 22% of runs failed without it.</walnut-message>`)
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
