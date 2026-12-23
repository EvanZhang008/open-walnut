/**
 * The readback check and a report made hours ago (src/lib/readback-old-report.ts; srcline(), heard() of
 * src/providers/readback-guard-hook.ts and reportat() of src/providers/readback-old-report-awk.ts), run for real
 * through the hook's own commands.
 *
 * 2026-12-21: the user asked why a model swap was still not done. The lead read the owning task's report with
 * task_get, whose newest status was 6 hours old, told it as the reason and closed with "Source: task <id>, its
 * status of 16:21Z; not checked by me". The source line passed the cause and the numbers, and nobody had read the
 * quota since. The class: a source line names a task whose newest report this session has is older than
 * OLD_REPORT_HOURS, in a text that gives a cause or a number of something live (that report was a task's status read
 * by its id, or the sentence tells it as holding now): the reply or the op goes back once a turn, and the task reads
 * it again first.
 *
 * Class guard: every key of REPORT_TIME_KEYS has a read here, built by the code that answers the op (routingView,
 * shapeHistory), that is held by its time and one that passes by it; every kind of envelope a source line may name is
 * held by the time it came; every word of PRESENT_STATE_EN and PRESENT_STATE_ZH has a sentence with a cause that is
 * held with it, and goes with the word in another sentence. Every example is made up.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, it, expect, afterAll, afterEach } from 'vitest'
import { removeReadbackRoot, session } from './readback-session.js'
import { OLD_REPORT_HOURS, REPORT_TIME_KEYS, REPORT_LIVE_KINDS, REPORT_TIME_SLACK_SECS, PRESENT_STATE_EN, PRESENT_STATE_ZH, OLD_REPORT_ASK, OLD_REPORT_BELOW } from '../../src/lib/readback-old-report.js'
import { SOURCE_LINE_KINDS, SOURCE_LINE_ASK } from '../../src/lib/readback-kinds.js'
import { routingView } from '../../src/core/task-deliverable.js'
import { shapeHistory } from '../../src/ops/task-history-shape.js'

// Every hook run is a spawnSync: a macrotask between tests lets the worker answer vitest (readback-guard-hook.test.ts).
afterEach(() => new Promise<void>((done) => setImmediate(done)))
afterAll(removeReadbackRoot)

const ID = 'mk7w2abc-d426'
const T0 = 1797000000
const H = 3600
const iso = (t: number): string => new Date(t * 1000).toISOString()
/** What the owning task reported: a cause and a share. */
const SAID = 'The swap failed because the quota is still 0. 25% of the requests are in review.'
/** A Walnut op's answer as Claude Code hands it to a hook: the JSON as text. */
const mcp = (o: unknown) => [{ type: 'text', text: JSON.stringify(o) }]
/** task_get's answer for a task whose newest report (a status of state `kind`, one with no state for "status", or its result) was made `age` seconds before T0; the task itself was touched now. */
const got = (age: number, kind = 'working') => {
  const task = kind === 'result' ? { result_report: { at: iso(T0 - age), result: SAID } } : { status_report: { at: iso(T0 - age), now: SAID, ...(kind === 'status' ? {} : { state: kind }) } }
  return mcp({ id: ID, title: 'Quota for the new model', ...routingView({ title: 'Quota for the new model', ...task } as never), task: { updated_at: iso(T0), user_status: { checkedAt: iso(T0) } } })
}
type Row = { role: string; text: string; timestamp: string; sentBy?: string; kind?: string }
/** The rows of the task's conversation: an order, its report `age` seconds before T0, and what `after` adds. */
const talk = (age: number, after: Row[] = []): Row[] => [{ role: 'user', text: 'swap the model', timestamp: iso(T0 - age - 9 * H), sentBy: 'agent' }, { role: 'assistant', text: SAID, timestamp: iso(T0 - age) }, ...after]
/** task_history's answer in its short form (what an agent reads by default) and as the rows stand in the store. */
const rows = (age: number, after: Row[] = []) => mcp({ exportedAt: iso(T0), messages: shapeHistory(talk(age, after), { compact: true }).messages })
const rawRows = (age: number, after: Row[] = []) => mcp({ exportedAt: iso(T0), messages: talk(age, after) })
/** One read per report time key. */
const READS: Record<string, { op: string; answer: (age: number) => unknown }> = {
  latest: { op: 'task_get', answer: got },
  timestamp: { op: 'task_history', answer: rows },
}
const REPORT = (kind = 'reply', said = SAID) => `<walnut-message kind="${kind}" from="Quota worker [0a1b2c3d]" from-task="${ID}" request="rq-1a2b3c4d5e6f">${said}</walnut-message>`
const ASK = 'why is the swap still not done???'
/** The lead's own words: the task's cause and share told as holding now, with nothing read by it. */
const OWN = 'The swap failed because the quota of both accounts is still 0, and 25% of the requests are still in review. I asked the task to look for a way that does not wait for the review.'
/** The same finding told as what was found: no word for "now". */
const FOUND = 'The swap failed because the quota of both accounts was 0, and 25% of the requests were in review. I asked the task to look for a way that does not wait for the review.'
const LINE = `Source: task ${ID}, its status of 16:21Z; not checked by me.`
/** "source: the status of task <id> of 16:21Z; I did not check" */
const LINE_ZH = `\u6765\u6e90\uff1a\u4efb\u52a1 ${ID} 16:21Z \u7684\u72b6\u6001\uff1b\u6211\u6ca1\u6838\u5bf9\u3002`
const TEXT = `${OWN}\n\n${LINE}`
const OLD = /names task mk7w2abc as its source, and the newest report of that task this session has is/
const CAUSE = /gives a cause/
const NO_ANSWER = /the person asked a question/

/** The person asks at T0, the session reads the report, and answers. */
const afterAnswer = (op: string, answer: unknown, text = TEXT) => {
  const s = session()
  s.at(T0)
  s.ask(ASK)
  s.post(`mcp__walnut__${op}`, { id: ID }, answer)
  return { s, reason: s.stop(text)?.reason }
}
const afterRead = (key: string, age: number, text = TEXT) => afterAnswer(READS[key]!.op, READS[key]!.answer(age), text)
/** A report reaches the session at T0; the person asks `later` seconds after it. */
const afterReport = (later: number, kind = 'reply', text = TEXT) => {
  const s = session()
  s.at(T0)
  s.ask(REPORT(kind))
  expect(s.stop('Noted.')).toBeNull()
  s.at(T0 + later)
  s.ask(ASK)
  return { s, reason: s.stop(text)?.reason }
}

describe('readback check: a source line names a task whose newest report was made hours ago (class guard)', () => {
  it('the lead\'s case: a status 6 h old, read with task_get and told as the reason under a source line, goes back once', () => {
    const { s, reason } = afterRead('latest', 6 * H)
    expect(reason).toMatch(OLD)
    expect(reason).toContain('is 6 h old.')
    expect(reason).toContain(OLD_REPORT_ASK)
    expect(reason).toContain(OLD_REPORT_BELOW)
    expect(OLD_REPORT_BELOW).toContain('write below your reply only that it is not known yet')
    expect(reason).toMatch(/Asked once\.$/)
    // Asked once: the same reply again goes, and so does one after a turn end another Stop hook sent back.
    expect(s.stop(TEXT, { active: true })).toBeNull()
    expect(s.stop(TEXT, { active: true })).toBeNull()
  })

  it.each(REPORT_TIME_KEYS.map((k) => [k] as const))('a read that gives its report\'s time under %s is held by that time, and passes when it is new', (key) => {
    expect(READS[key], key).toBeDefined()
    expect(JSON.stringify(READS[key]!.answer(6 * H)), key).toContain(`\\"${key}\\":`)
    expect(afterRead(key, 6 * H).reason, key).toContain('is 6 h old.')
    expect(afterRead(key, 5 * 60).reason, key).toBeUndefined()
  })

  it('a conversation read as its rows stand in the store (the time after the text) is held by the same time', () => {
    expect(afterAnswer('task_history', rawRows(6 * H)).reason).toContain('is 6 h old.')
    expect(afterAnswer('task_history', rawRows(5 * 60)).reason).toBeUndefined()
  })

  it('only the task\'s own rows are its report: a note this session sent it a minute ago does not make its status new', () => {
    const note: Row[] = [{ role: 'user', text: '[peer-note Lead] please check the quota again', timestamp: iso(T0 - 60), sentBy: 'agent' }]
    expect(afterAnswer('task_history', rows(5 * H, note)).reason).toContain('is 5 h old.')
    expect(afterAnswer('task_history', rawRows(5 * H, note)).reason).toContain('is 5 h old.')
  })

  it('a conversation longer than the hook reads is as old as its last rows, not its first', () => {
    const long = (age: number): Row[] => [...Array.from({ length: 70 }, (_, i) => ({ role: 'assistant', text: `step ${i}: ${'ran the build and read its log. '.repeat(40)}`, timestamp: iso(T0 - 30 * H + i * 60) })), { role: 'assistant', text: SAID, timestamp: iso(T0 - age) }]
    // (Its first rows carry neither a cause nor a share: what the report carried is read at its end too.)
    const answer = (age: number) => mcp({ exportedAt: iso(T0), messages: [{ role: 'user', text: 'swap the model', timestamp: iso(T0 - 40 * H), sentBy: 'agent' }, ...long(age)] })
    expect(JSON.stringify(answer(60)).length).toBeGreaterThan(80000)
    expect(afterAnswer('task_history', answer(60)).reason).toBeUndefined()
    expect(afterAnswer('task_history', answer(5 * H)).reason).toContain('is 5 h old.')
  })

  it(`a report made just under ${OLD_REPORT_HOURS} h ago passes, one just over is held, and days are told as days`, () => {
    expect(afterRead('latest', OLD_REPORT_HOURS * H - 120).reason).toBeUndefined()
    expect(afterRead('latest', OLD_REPORT_HOURS * H + 120).reason).toContain(`is ${OLD_REPORT_HOURS} h old.`)
    expect(afterRead('latest', 75 * H).reason).toContain('is 3 days old.')
  })

  it.each(SOURCE_LINE_KINDS.map((k) => [k] as const))('a %s that came hours ago is an old report; one that came within the hour is not', (kind) => {
    expect(afterReport(3 * H, kind).reason).toContain('is 3 h old.')
    expect(afterReport(1 * H, kind).reason).toBeUndefined()
  })

  /** One sentence per word: a cause told as holding now. Chinese: "the swap failed because ..." the quota is still 0, the request is still not approved, the request is still in the queue, the quota is still not enough, the request is still in review, the request is not approved yet (twice), the request still waits, at present the quota is 0, now the quota is 0, the current quota is 0, for the time being there is no quota, the request is to this day not approved, the request is not yet approved, the request waits as before, the request waits as ever. */
  const NOW_EN: Record<string, string> = {
    still: 'The swap failed because the quota is still 0.', yet: 'The swap failed because the request is not approved yet.', currently: 'The swap failed because the quota is currently 0.',
    'at the moment': 'The swap failed because the quota is 0 at the moment.', 'at present': 'The swap failed because at present the quota is 0.', 'so far': 'The swap failed because so far nothing was approved.',
    'right now': 'The swap failed because the quota is 0 right now.', 'as of now': 'The swap failed because the quota is 0 as of now.', 'for now': 'The swap failed because the menu stays on the old model for now.',
    'until now': 'The swap failed because until now nothing was approved.',
  }
  const NOW_ZH: Record<string, string> = {
    '\u8fd8\u662f ?[0-9]': '\u5207\u6362\u5931\u8d25\u662f\u56e0\u4e3a\u989d\u5ea6\u8fd8\u662f 0\u3002', '\u8fd8\u662f\u6ca1': '\u5207\u6362\u5931\u8d25\u662f\u56e0\u4e3a\u7533\u8bf7\u8fd8\u662f\u6ca1\u6279\u3002', '\u8fd8\u662f\u5728': '\u5207\u6362\u5931\u8d25\u662f\u56e0\u4e3a\u7533\u8bf7\u8fd8\u662f\u5728\u6392\u961f\u3002', '\u8fd8\u662f\u4e0d': '\u5207\u6362\u5931\u8d25\u662f\u56e0\u4e3a\u989d\u5ea6\u8fd8\u662f\u4e0d\u591f\u3002', '\u8fd8\u5728': '\u5207\u6362\u5931\u8d25\u662f\u56e0\u4e3a\u7533\u8bf7\u8fd8\u5728\u5ba1\u3002',
    '\u8fd8\u6ca1': '\u5207\u6362\u5931\u8d25\u662f\u56e0\u4e3a\u7533\u8bf7\u8fd8\u6ca1\u6279\u3002', '\u8fd8\u672a': '\u5207\u6362\u5931\u8d25\u662f\u56e0\u4e3a\u7533\u8bf7\u8fd8\u672a\u6279\u51c6\u3002', '\u4ecd': '\u5207\u6362\u5931\u8d25\u662f\u56e0\u4e3a\u7533\u8bf7\u4ecd\u5728\u7b49\u3002', '\u76ee\u524d': '\u5207\u6362\u5931\u8d25\u662f\u56e0\u4e3a\u76ee\u524d\u989d\u5ea6\u662f 0\u3002', '\u73b0\u5728': '\u5207\u6362\u5931\u8d25\u662f\u56e0\u4e3a\u73b0\u5728\u989d\u5ea6\u662f 0\u3002', '\u5f53\u524d': '\u5207\u6362\u5931\u8d25\u662f\u56e0\u4e3a\u5f53\u524d\u989d\u5ea6\u662f 0\u3002',
    '\u6682\u65f6': '\u5207\u6362\u5931\u8d25\u662f\u56e0\u4e3a\u6682\u65f6\u6ca1\u6709\u989d\u5ea6\u3002', '\u81f3\u4eca': '\u5207\u6362\u5931\u8d25\u662f\u56e0\u4e3a\u7533\u8bf7\u81f3\u4eca\u6ca1\u6279\u3002', '\u5c1a\u672a': '\u5207\u6362\u5931\u8d25\u662f\u56e0\u4e3a\u7533\u8bf7\u5c1a\u672a\u6279\u51c6\u3002', '\u4f9d\u7136': '\u5207\u6362\u5931\u8d25\u662f\u56e0\u4e3a\u7533\u8bf7\u4f9d\u7136\u5728\u7b49\u3002', '\u4f9d\u65e7': '\u5207\u6362\u5931\u8d25\u662f\u56e0\u4e3a\u7533\u8bf7\u4f9d\u65e7\u5728\u7b49\u3002',
  }
  /** What came hours ago by a reply, told as what was found. */
  const WAS = 'The swap failed because the quota of both accounts was 0.'
  it.each([...PRESENT_STATE_EN.map((w) => [w, NOW_EN[w]] as const), ...PRESENT_STATE_ZH.map((w) => [w, NOW_ZH[w]] as const)])('"%s" in the sentence of a cause tells an old report as holding now: held; in a sentence of its own it is the session\'s own words and goes', (word, sentence) => {
    expect(sentence, word).toBeDefined()
    const said = new RegExp(word, 'i').exec(sentence!)?.[0]
    expect(said, word).toBeDefined()
    expect(afterReport(3 * H, 'reply', `${sentence}\n\n${LINE}`).reason, sentence).toMatch(OLD)
    // The word beside the finding, in a sentence that gives no cause and no number: a plan, a note of the session's own.
    expect(afterReport(3 * H, 'reply', `${WAS} Note (${said}): I asked the task to look again.\n\n${LINE}`).reason, said).toBeUndefined()
  })

  it.each(REPORT_LIVE_KINDS.map((k) => [k] as const))('a task\'s status of kind %s, read by its id, is something live: its cause told as what was found is held', (kind) => {
    expect(JSON.stringify(got(6 * H, kind))).toContain(` UTC ${kind}: `)
    expect(afterAnswer('task_get', got(6 * H, kind), `${FOUND}\n\n${LINE}`).reason, kind).toContain('is 6 h old.')
  })

  it.each([['done'], ['read'], ['answered'], ['result']] as const)('a report of kind %s is finished: told as what was found it does not go old', (kind) => {
    expect(REPORT_LIVE_KINDS as readonly string[]).not.toContain(kind)
    expect(JSON.stringify(got(6 * H, kind))).toContain(` UTC ${kind}: `)
    expect(afterAnswer('task_get', got(6 * H, kind), `${FOUND}\n\n${LINE}`).reason, kind).toBeUndefined()
  })

  it('a live status read by its id, then a reply of the task: the reply is the newest report, and it is no status read', () => {
    const s = session()
    s.at(T0)
    s.ask('look at the swap')
    s.post('mcp__walnut__task_get', { id: ID }, got(6 * H))
    s.at(T0 + 60)
    s.ask(REPORT())
    expect(s.stop('Noted.')).toBeNull()
    expect(s.state()).toMatch(new RegExp(`^s\\t${T0 + 60}\\tmk7w2abc:cn:${T0 + 60}$`, 'm'))
    s.at(T0 + 60 + 3 * H)
    s.ask(ASK)
    expect(s.stop(`${FOUND}\n\n${LINE}`)).toBeNull()
    expect(s.stop(TEXT)?.reason).toContain('is 3 h old.')
  })

  it('a cause written on the source line itself is the session\'s too', () => {
    expect(afterReport(3 * H, 'reply', `The swap did not go through.\n\nSource: task ${ID}, not checked by me: the swap failed because the quota is still 0.`).reason).toMatch(OLD)
  })

  it('a status read by its id is something live, told with a word for "now" or not: held; with no cause and no number passed on, it goes', () => {
    expect(afterRead('latest', 6 * H, `The swap is not done because the quota of both accounts is 0, and 25% of the requests are in review.\n\n${LINE}`).reason).toContain('is 6 h old.')
    expect(afterRead('latest', 6 * H, `${FOUND}\n\n${LINE}`).reason).toContain('is 6 h old.')
    expect(afterRead('latest', 6 * H, `Not yet: task ${ID} is still reading it.\n\n${LINE}`).reason).toBeUndefined()
  })

  it('the report\'s time outlives the turn end that rewrites the state: a status read in one turn is as old in the next', () => {
    const s = session()
    s.at(T0)
    s.ask('look at the swap')
    s.post('mcp__walnut__task_get', { id: ID }, got(6 * H))
    expect(s.stop('Looking.')).toBeNull()
    expect(s.state()).toMatch(new RegExp(`^s\\t${T0}\\tmk7w2abc:cnt:${T0 - 6 * H}$`, 'm'))
    s.at(T0 + 300)
    s.ask(ASK)
    expect(s.stop(TEXT)?.reason).toContain('is 6 h old.')
  })

  it('an entry an older program wrote, with no report time, is as old as its line', () => {
    const s = session()
    s.at(T0)
    s.ask(REPORT())
    expect(s.stop('Noted.')).toBeNull()
    const dir = fs.readdirSync(s.tmp).find((d) => d.startsWith('walnut-readback-'))!
    const f = path.join(s.tmp, dir, s.sid)
    const old = fs.readFileSync(f, 'utf8').replace(/^(s\t\d+\tmk7w2abc:cn):\d+$/m, '$1')
    expect(old).toMatch(/^s\t\d+\tmk7w2abc:cn$/m)
    fs.writeFileSync(f, old)
    s.at(T0 + 4 * H)
    s.ask(ASK)
    expect(s.stop(TEXT)?.reason).toContain('is 4 h old.')
  })

  it('a report op is refused once, and the same call again goes', () => {
    const s = session()
    s.at(T0)
    s.ask(ASK)
    s.post('mcp__walnut__task_get', { id: ID }, got(6 * H))
    const send = () => s.pre('mcp__walnut__task_send', { to: 'nb5t1xyz-0c0c', text: TEXT })?.permissionDecisionReason
    expect(send()).toMatch(OLD)
    expect(send()).toBeUndefined()
  })

  it('a turn a notice started, and a source line in Chinese, are held the same', () => {
    const s = session()
    s.at(T0)
    s.ask(REPORT())
    expect(s.stop('Noted.')).toBeNull()
    s.at(T0 + 5 * H)
    s.ask('<walnut-message kind="trigger" from="Trigger: quota">Check the quota of the new model.</walnut-message>')
    expect(s.stop(TEXT)?.reason).toContain('is 5 h old.')
    expect(afterRead('latest', 6 * H, `${OWN}\n\n${LINE_ZH}`).reason).toMatch(OLD)
  })

  it('a cause held first, then told again under a source line: the old report is the next hold, not a way out', () => {
    const s = session()
    s.at(T0)
    s.ask(ASK)
    s.post('mcp__walnut__task_get', { id: ID }, got(6 * H))
    expect(s.stop(OWN)?.reason).toMatch(CAUSE)
    expect(s.stop(TEXT, { active: true })?.reason).toMatch(OLD)
  })

  it('what the hold asks for goes, short as it is: "not known yet, and who reads it" is no unanswered question in that turn', () => {
    const unknown = `The cause is not known yet. Task ${ID} is looking into it.`
    const { s, reason } = afterRead('latest', 6 * H)
    expect(reason).toMatch(OLD)
    expect(unknown.length * 2).toBeLessThan(TEXT.length)
    expect(s.stop(unknown, { active: true })).toBeNull()
    // Without the hold before it, that reply is a question handed on.
    const t = session()
    t.at(T0)
    t.ask(ASK)
    expect(t.stop(unknown)?.reason).toMatch(NO_ANSWER)
  })

  it('the task read it again and says only that nothing changed: its answer is its newest report, and the same reply goes', () => {
    const { s, reason } = afterRead('latest', 6 * H)
    expect(reason).toMatch(OLD)
    expect(s.stop(`The cause is not known yet. Task ${ID} is looking into it.`, { active: true })).toBeNull()
    s.at(T0 + 600)
    s.ask(REPORT('reply', 'I read it again just now: nothing changed, same as my status.'))
    expect(s.stop(TEXT)).toBeNull()
    s.ask(ASK)
    expect(s.stop(TEXT)).toBeNull()
    // Its words of before still speak for the cause and the share: the entry keeps them.
    expect(s.state()).toMatch(new RegExp(`^s\\t${T0 + 600}\\tmk7w2abc:cn:${T0 + 600}$`, 'm'))
  })

  it('the hold that asks for a source line says how new the report must be', () => {
    expect(SOURCE_LINE_ASK).toContain(`a report over ${OLD_REPORT_HOURS} h old`)
  })
})

describe('readback check: what a source line still passes on', () => {
  it('a finding told as what was found does not go old: a finished task\'s result, a review that came hours ago, with the session\'s own "now" beside it', () => {
    const verdict = 'The review found two blockers: the retry loop broke because the key was read once, and 25% of the cases were not covered.'
    const line = `Source: task ${ID}; not checked by me.`
    expect(afterReport(3 * H, 'reply', `${verdict}\n\n${line}`).reason).toBeUndefined()
    for (const own of ['I have not merged it yet.', 'I hold the land for now.', 'I am handing both to the author now.']) expect(afterReport(3 * H, 'reply', `${verdict} ${own}\n\n${line}`).reason, own).toBeUndefined()
    // After a semicolon the session's own words are a sentence of their own.
    expect(afterReport(3 * H, 'reply', `The review found that the retry loop broke because the key was read once; I have not merged it yet.\n\n${line}`).reason).toBeUndefined()
    // A thread card's line is Walnut's tag, not a sentence of the reply.
    expect(afterReport(3 * H, 'reply', `<walnut-card open="th-1a2b3c4d5e6f"/>${verdict}\n\n${line}\n<walnut-card thread="th-1a2b3c4d5e6f" state="answered" latest="the review still has 2 blockers, 25% not covered"/>`).reason).toBeUndefined()
    // Told as holding now, the same old result is held.
    expect(afterAnswer('task_get', got(10 * H, 'result')).reason).toContain('is 10 h old.')
  })

  it('a new report after an old one, by a reply or by a read, is the newest report', () => {
    const s = session()
    s.at(T0)
    s.ask(REPORT())
    expect(s.stop('Noted.')).toBeNull()
    s.at(T0 + 3 * H)
    s.ask(REPORT())
    expect(s.stop(TEXT)).toBeNull()
    // Held for an old status, then the task's answer comes: the next reply goes.
    const r = afterRead('latest', 6 * H)
    expect(r.reason).toMatch(OLD)
    r.s.ask(REPORT())
    expect(r.s.stop(TEXT)).toBeNull()
  })

  it('a read that gives no time, or only a time past now, counts as made now', () => {
    expect(afterAnswer('task_get', { text: SAID }).reason).toBeUndefined()
    expect(afterAnswer('task_get', mcp({ id: ID, latest: `${iso(T0 + REPORT_TIME_SLACK_SECS + 3 * H).slice(0, 16).replace('T', ' ')} UTC working: ${SAID}` })).reason).toBeUndefined()
  })

  it('a time under another key is no report time: a task touched now with an old report is old', () => {
    // (got() carries updated_at and checkedAt of now beside a `latest` 6 h old.)
    expect(JSON.stringify(got(6 * H))).toContain(iso(T0))
    expect(afterRead('latest', 6 * H).reason).toMatch(OLD)
  })

  it('with no source line the cause is held as before, and an op whose causes the server checks is left to that check', () => {
    expect(afterRead('latest', 6 * H, OWN).reason).toMatch(CAUSE)
    const s = session()
    s.at(T0)
    s.ask(ASK)
    s.post('mcp__walnut__task_get', { id: ID }, got(6 * H))
    expect(s.pre('mcp__walnut__thread_compact', { thread: 'th-0000000c0d01', keep: 'combined', text: TEXT })).toBeUndefined()
  })

  it('a source line that names another task, heard from just now, is not held for the old one', () => {
    const s = session()
    s.at(T0)
    s.ask(ASK)
    s.post('mcp__walnut__task_get', { id: ID }, got(6 * H))
    s.ask(REPORT().replace(ID, 'nb5t1xyz-0c0c').replace('0a1b2c3d', '9f8e7d6c'))
    expect(s.stop(`${OWN}\n\nSource: task nb5t1xyz-0c0c; not checked by me.`)).toBeNull()
  })
})
