/**
 * A card he reads carries its full context (src/core/org/card-full.ts, experiment threads_card_full;
 * 2026-12-01: a draft he was asked to send only as a path, "2 still wait" with no word of which 2,
 * "he" that could be him or a colleague). The model is stubbed through the thread check's read seam
 * `whole`, answering from the measured set (tests/helpers/card-full-cases.ts) by its expected verdict.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-card-full'))

import { WALNUT_HOME } from '../../../src/constants.js'
// Loaded first: it hands the experiment cache its own reader when it loads, which each test then replaces.
import '../../../src/core/config-manager.js'
import {
  answeredFace, askReadNow, cardFullSettled, clearCardFull, FULL_ANSWERED_RULES, FULL_ASK_RULES, fullNote, opCardRead, putsInSight, readAnswered, readLinesLater, TELL_MAX,
} from '../../../src/core/org/card-full.js'
import { cardNotWholeRefusal, clearWholeVerdicts, notWholeRefusal, WHOLE_RULE_LINES, WHOLE_RULES } from '../../../src/core/org/card-whole.js'
import { setExperimentConfigReader } from '../../../src/core/experimental-cache.js'
import { setAuditReadOverride } from '../../../src/core/org/thread-audit-call.js'
import { emptyThreads, openThread, updateThread, type OrgThread } from '../../../src/core/org/threads-model.js'
import { writeThreadsFor } from '../../../src/core/org/threads-store.js'
import { clearRiding, pendingRiding } from '../../../src/core/sessions/status-riding.js'
import { resetToldRefusals } from '../../../src/core/org/reply-card-told.js'
import { FULL_CASES, LABEL_KNOWN_MISSES, WRITE_CASES } from '../../helpers/card-full-cases.js'

const AT = '2026-12-01T10:00:00.000Z'
const TASK = 'garden-task'
const SID = 'garden-session'
const cardOf = (input: string): string => /<<[0-9a-f]+>> card\n([\s\S]*)\n<<[0-9a-f]+>> end/.exec(input)?.[1] ?? ''

/** The model's stand-in: MISSING for a card that says "2 still wait" without naming them, else WHOLE. Counts its calls and the rules it read. */
let calls: string[] = []
function stubJudge(answer?: (card: string) => string): void {
  setAuditReadOverride('whole', async (input) => {
    calls.push(input)
    const card = cardOf(input)
    if (answer) return answer(card)
    return /2 still wait/.test(card) && !/garden-412/.test(card) ? 'Cannot place: which ones\nMISSING: which 2 still wait' : 'Cannot place: nothing\nWHOLE'
  })
}

let fullOn = true
beforeEach(async () => {
  fullOn = true
  setExperimentConfigReader(async () => ({ experimental: { threads_card_full: fullOn, threads_card_whole: true } }))
  calls = []
  stubJudge()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
})
afterEach(() => { setAuditReadOverride('whole', null); clearWholeVerdicts(); clearCardFull(); clearRiding(); resetToldRefusals() })
afterAll(async () => { await fs.rm(WALNUT_HOME, { recursive: true, force: true }) })

/** An answered thread with this summary, and the same thread as it stood before the write. */
const answered = (reply: string, title = 'Are all the reviews out'): OrgThread =>
  openThread(emptyThreads('vp'), { title, text: 'He asked what is left.', from: 'task', state: 'answered', reply }, `task:${TASK}`, AT).thread
const THIN = '11 changes merged today, the sync fix just merged; 2 still wait for Priya\'s approval.'
const FULL = FULL_CASES.find((c) => c.name === 'the count with what each one is')!.face.summary!

describe('the rules', () => {
  it('off, a card that asks him is read by today\'s rules, byte for byte', async () => {
    fullOn = false
    expect(await askReadNow()).toBeNull()
    expect(WHOLE_RULES).toBe(WHOLE_RULE_LINES.join(' '))
    // The rule text of 2026-11-30, as measured then.
    expect(createHash('sha256').update(WHOLE_RULES).digest('hex').slice(0, 16)).toBe(WHOLE_RULES_SHA)
  })

  it('on, a card that asks him is read by the stricter rules: today\'s lines, with the four gaps', async () => {
    const read = await askReadNow()
    expect(read?.rules).toBe(FULL_ASK_RULES)
    // Two lines are qualified: the answer's length, and a path that never stands for the text he sends.
    for (const line of WHOLE_RULE_LINES.filter((l) => !l.startsWith('each quoted') && !l.includes('an absolute path or a full link'))) expect(FULL_ASK_RULES).toContain(line)
    expect(FULL_ASK_RULES).toMatch(/path or link alone is not the text/)
    expect(FULL_ASK_RULES).toMatch(/a gap even beside a role\) or by an "@handle" the card says nothing else about/)
    expect(FULL_ASK_RULES).toMatch(/2 still wait/)
    expect(FULL_ASK_RULES).toMatch(/could be the reader himself/)
    expect(FULL_ANSWERED_RULES).toMatch(/tells him a result/)
    expect(FULL_ANSWERED_RULES).toMatch(/Line 2: exactly WHOLE, or MISSING/)
    // The read of a card that asks him carries them, and its refusal says what is unsaid.
    stubJudge(() => 'He picks from: not written: the draft\nMISSING: the draft reply\'s text, only a path')
    const why = (await cardNotWholeRefusal({ title: 'Reply to the bakery owner', question: 'Send this reply?', summary: 'Its text is in /home/user/reply.txt.' }, 'thread', TASK, 'th-a')).refusal
    expect(calls[0]).toContain(FULL_ASK_RULES)
    expect(why).toMatch(/^Not handed to the user: read alone, the card leaves unsaid: the draft reply's text, only a path\./)
  })

  it('on, a path stands for a long document or evidence, never for the short text he sends: the rules and the refusal agree', async () => {
    // 2026-12-02 review: the refusal said a file named by its path is on the card, "hand it in again as it is".
    expect(FULL_ASK_RULES).not.toMatch(/Never a gap:[^.]*an absolute path or a full link;/)
    expect(FULL_ASK_RULES).toMatch(/an absolute path or a full link to a long document or to evidence, never in place of a short text he is asked to send/)
    const full = notWholeRefusal('thread', 'the reply text he is asked to send, only its path', 1, true)
    expect(full).not.toMatch(/hand it in again as it is/)
    expect(full).toMatch(/a short text he is asked to send, approve, post or sign is on it only when its words are written out in full/)
    // Off: today's words, byte for byte.
    expect(notWholeRefusal('thread', 'the 3 questions', 1)).toMatch(/A file or page named by its absolute path or link is on the card\. If everything it names is on it, hand it in again as it is\./)
  })

  it('the count gap is one definition on both kinds of card: counts he tracks are gaps, parts of a build and a reported defect are not', () => {
    // 2026-12-02: a count of a build's missing parts, on a card that said what follows from it, and a count
    // in a card reporting another card's unnamed count were read as this card's gap. The review then found
    // the first wording too wide: a count he must act on stays a gap inside someone's words.
    for (const rules of [FULL_ASK_RULES, FULL_ANSWERED_RULES]) {
      expect(rules).toMatch(/a count or a bare identifier of things he tracks, acts on, decides about or waits for \(reviews, tickets, tasks, approvals, options, comments he must answer/)
      expect(rules).toMatch(/nor is a count of parts inside work someone else owns \(.*\) when the card says what follows from it and leaves him nothing to do or decide about each one/)
      expect(rules).toMatch(/nor a count in a card that reports that another card or message left its count unnamed, that defect being its subject/)
      expect(rules).toMatch(/A count of things he tracks or must act on stays a gap when it comes inside someone's words/)
    }
    // Each clause stands once in each rule set: shared, never a second wording beside it.
    for (const clause of ['things he tracks, acts on', 'parts inside work someone else owns', 'reports that another card or message', 'stays a gap when it comes inside', 'or of some of them', 'who said a fact']) {
      expect(FULL_ASK_RULES.split(clause).length - 1, clause).toBe(1)
      expect(FULL_ANSWERED_RULES.split(clause).length - 1, clause).toBe(1)
    }
    // A card that asks him: a count his choice turns on is a gap beside written-out buttons too.
    expect(FULL_ASK_RULES).toMatch(/On a card that asks him, a count of what his choice turns on .* is this gap too, even when the choices are written out/)
    expect(FULL_ANSWERED_RULES).not.toMatch(/what his choice turns on/)
    // Sent on every read: 4,931 and 3,284 bytes on 2026-12-02; 5,564 and 3,624 on 2026-12-03 (the classes of round 3); 5,717 and 3,777 after the parts he sees (card-face.ts);
    // the answered rules 3,927 once only the write's own words can have a gap (2026-12-04).
    // the ask rules 5,880 once a name places a person and a link a side fact there too (2026-12-04).
    // 5,969 and 4,307 once a work alias is a name and a set settled whole owes no list of its members (2026-12-04).
    // 6,275 and 4,613 once a generic word beside an id says nothing of what it changes (2026-12-06, round 13).
    // 6,610 once the card's first post is on it and a text past every room goes by its path and length (2026-12-17).
    expect(Buffer.byteLength(FULL_ASK_RULES)).toBeLessThanOrEqual(6_610)
    expect(Buffer.byteLength(FULL_ANSWERED_RULES)).toBeLessThanOrEqual(4_613)
  })

  it('round 3: a name the decision turns on, never explained, is a gap of a card that asks him only; the older note is never one', () => {
    // Each stands once, in the rules of its own kind of card.
    expect(FULL_ASK_RULES.split('never explains').length - 1).toBe(1)
    expect(FULL_ANSWERED_RULES).not.toMatch(/never explains/)
    expect(FULL_ANSWERED_RULES.split('older words written before the summary').length - 1).toBe(1)
    expect(FULL_ASK_RULES).not.toMatch(/older words written before the summary/)
    // The measured set: each wrong class of 2026-12-02 as a card that reads whole, and the new gap with its control.
    for (const cls of ['own', 'meta', 'earlier', 'word'] as const) expect(FULL_CASES.some((c) => c.gap === cls && c.kind === 'answered' && c.expect === 'WHOLE'), cls).toBe(true)
    expect(FULL_CASES.filter((c) => c.gap === 'v' && c.kind === 'ask' && c.expect === 'MISSING').length).toBeGreaterThanOrEqual(2)
    expect(FULL_CASES.some((c) => /explained/.test(c.name) && c.kind === 'ask' && c.expect === 'WHOLE' && !c.gap)).toBe(true)
  })

  it('only the words of the write can have a gap: his own messages and the older words on the card are context', () => {
    // 2026-12-04: a label in his own message, labels in an answer an earlier write filed and a thing only the node's own
    // older first post named were read as the writer's gaps. The answered rules judge the newest part; the ask rules are as they were.
    expect(FULL_ANSWERED_RULES).toContain('decide one thing: does its newest part, the title and summary, name something he cannot place from the card itself?')
    expect(FULL_ANSWERED_RULES).toContain('"Earlier" (older words written before the summary) and the parts named above are context: what they write out is on the card, and what they name without writing it out is no gap in them, nor does it place a thing the summary leans on.')
    expect(FULL_ASK_RULES).not.toMatch(/are context:|newest part/)
  })

  it('a name places a person and a link places a side fact on a card that asks him, as the answered rules already said', () => {
    // 2026-12-04: an ask was refused for "who" a colleague named by name is, then for what two linked pending reviews were about.
    for (const rules of [FULL_ASK_RULES, FULL_ANSWERED_RULES]) expect(rules.split('a person named by name (he knows the people he works with)').length - 1).toBe(1)
    expect(FULL_ASK_RULES.split('a side fact given by a link he can open, an id beside its link included: the link places it, and no account of its content is owed unless he decides on it').length - 1).toBe(1)
    expect(FULL_ANSWERED_RULES).toContain('a path or link to evidence')
    expect(FULL_ASK_RULES).not.toMatch(/by name with no word on the card of who they are/)
    // A handle or raw id still is a gap; the measured set holds each wrong shape and its counterpart.
    expect(FULL_ASK_RULES).toMatch(/named only by a raw id \("<@U12345>", a gap even beside a role\) or by an "@handle" the card says nothing else about/)
    // 2026-12-04: a first name or a work alias of his own team is a name, not a handle.
    for (const rules of [FULL_ASK_RULES, FULL_ANSWERED_RULES]) expect(rules.split('A first name or a work alias (a login-like name written with no "@") is a name.').length - 1).toBe(1)
    expect(FULL_ANSWERED_RULES).toContain('Also a gap: a person named only by a raw id ("<@U12345>") or by an "@handle" ("@jdoe").')
    expect(FULL_CASES.find((c) => c.name === 'a teammate by work alias')?.expect).toBe('WHOLE')
    expect(FULL_ASK_RULES).not.toMatch(/named only by a handle, an alias/)
    for (const name of ['only a raw chat id', 'an "@handle" with nothing else']) expect(FULL_CASES.find((c) => c.name === name)?.expect, name).toBe('MISSING')
    expect(FULL_CASES.find((c) => c.name === 'three teammates by first name and work alias')?.expect).toBe('WHOLE')
    for (const kind of ['ask', 'answered'] as const) {
      for (const cls of ['person', 'link'] as const) expect(FULL_CASES.some((c) => c.kind === kind && c.gap === cls && c.expect === 'WHOLE'), `${kind} ${cls}`).toBe(true)
    }
    for (const name of ['"the reviewer" when two were named', 'the change he approves, only a link', '"the other side" before the party is named', 'a bare code name']) expect(FULL_CASES.find((c) => c.name === name)?.expect, name).toBe('MISSING')
    // A shape the model does not get says so with what it measured, never asserted as caught.
    for (const c of FULL_CASES.filter((x) => x.knownMiss)) expect(c.knownMiss, c.name).toMatch(/\d+ of \d+ runs/)
    expect(FULL_CASES.filter((c) => c.knownMiss).map((c) => c.name).sort()).toEqual([
      '"1 and 3" never written out', '"the reviewer" when two were named', 'a bare code name', 'a title count for a step long done',
      'reviews of the work still running, ship or wait', 'the change he approves, only a link',
    ])
  })

  it('on an answered card, a set the summary settles as a whole, of a kind the card names, is no gap; one settled in part or still open is', () => {
    // 2026-12-04: "which three questions are skipped" and "which 18 differences are kept as built", of sets he had just settled whole.
    // The ask rules leave it out: there it let through cards that ask him "what is ...?" (measured), and the ask shape read whole already.
    const line = 'Nor is a set the summary settles as a whole (all skipped, kept, accepted or dropped, or left to the writer) a gap when the card says what kind of things they are; a set settled in part ("3 of the 8 were dropped") stays one, as does one something is still open on ("the 2 checks still fail").'
    expect(FULL_ANSWERED_RULES.split(line).length - 1).toBe(1)
    expect(FULL_ASK_RULES).not.toContain('settles as a whole')
    expect(FULL_CASES.filter((c) => c.gap === 'settled' && c.expect === 'WHOLE').map((c) => c.kind).sort()).toEqual(['answered', 'answered', 'ask'])
    for (const name of ['5 failing items still being compared, none named', '3 of 8 dropped, which 3 not said', 'a settled set of no named kind']) expect(FULL_CASES.find((c) => c.name === name)?.expect, name).toBe('MISSING')
  })

  it('round 8: steps only awaited, a title the summary moved past and a nested count are measured cases, with no rule of their own', () => {
    // 2026-12-04: each wording that read the awaited and the title shapes whole cost real answered cards their catches,
    // so the rules hold neither and the shapes are known misses; the nested count read whole already.
    for (const rules of [FULL_ASK_RULES, FULL_ANSWERED_RULES]) expect(rules).not.toMatch(/runs on itself|title is a label/)
    expect(FULL_CASES.filter((c) => c.gap === 'awaited').map((c) => c.kind).sort()).toEqual(['answered', 'answered', 'answered', 'ask'])
    // Round 11: rule K reads the earlier wait's title whole; the step long done stays a known miss.
    expect(FULL_CASES.filter((c) => c.gap === 'title').map((c) => [c.expect, !!c.knownMiss])).toEqual([['WHOLE', true], ['WHOLE', false]])
    // Round 9: the confirm read (card-full-confirm.ts) reads the two answered awaited shapes whole; the ask one stays a known miss.
    expect(FULL_CASES.filter((c) => c.gap === 'awaited').map((c) => [c.kind, !!c.knownMiss]).sort()).toEqual([['answered', false], ['answered', false], ['answered', false], ['ask', true]])
    // Round 9, class E: counts giving the scale of a job the card names read whole; a bare count of a job is the counterpart.
    expect(FULL_CASES.filter((c) => c.gap === 'scale').map((c) => [c.kind, c.expect, !!c.knownMiss])).toEqual([['answered', 'WHOLE', false]])
    expect(FULL_CASES.find((c) => c.name === 'a bare count of a job nothing names')?.expect).toBe('MISSING')
    expect(FULL_CASES.filter((c) => c.gap === 'nested').map((c) => [c.expect, !!c.knownMiss])).toEqual([['WHOLE', false], ['WHOLE', false]])
    for (const name of ['reviewers\' questions wait for his answer', 'awaited things of no named kind', 'the summary leans on the title\'s count of asks', 'the summary leans on the title\'s count of failures', 'a count written out short of its number', 'a count whose list names two of three']) {
      expect(FULL_CASES.find((c) => c.name === name)?.expect, name).toBe('MISSING')
    }
  })

  it('round 11: count shapes on an answered card are out of scope since rule K, with their numbers, never a known miss or asserted caught', () => {
    const out = FULL_CASES.filter((c) => c.outOfScope)
    expect(out.map((c) => c.name).sort()).toEqual([
      '3 of 8 dropped, which 3 not said', '5 failing items still being compared, none named', 'a bare count of a job nothing names', 'a count of what is left, which ones not said',
      'a count whose list names two of three', 'a count written out short of its number', 'a settled set of no named kind', 'awaited things of no named kind',
      'four reviews, two found problems that block it', 'reviewers\' questions wait for his answer', 'the summary leans on the title\'s count of asks',
      'the summary leans on the title\'s count of failures', 'two switches, neither named',
    ])
    for (const c of out) {
      expect([c.kind, c.expect, !!c.knownMiss], c.name).toEqual(['answered', 'MISSING', false])
      expect(c.outOfScope, c.name).toMatch(/^out of scope since rule K \(2026-12-04, round 11\): told after the confirm \d+ of 20 runs, after rule K \d+ of 20/)
    }
    // A count shape still told on most runs (the confirm labels it another kind) says so in its own text, by its newest
    // number: after the two votes (round 12) where it was measured again, else after rule K.
    const toldNow = (t: string) => Number((/after the two votes \(round 12[^)]*\) (\d+) of 20/.exec(t) ?? /after rule K (\d+) of 20/.exec(t))![1])
    for (const c of out) expect(toldNow(c.outOfScope!) >= 10, c.name).toBe(/STILL TOLD/.test(c.outOfScope!))
    expect(out.filter((c) => /STILL TOLD/.test(c.outOfScope!)).map((c) => c.name).sort()).toEqual(['reviewers\' questions wait for his answer', 'the summary leans on the title\'s count of failures'])
    expect(WRITE_CASES.filter((w) => w.outOfScope).map((w) => w.shape)).toEqual(['f'])
    // The same kind of gap on a card that asks him stays in scope.
    expect(FULL_CASES.some((c) => c.kind === 'ask' && c.outOfScope)).toBe(false)
    expect(LABEL_KNOWN_MISSES.map((m) => m.shape)).toEqual(['a picked option named only by its letter'])
    expect(FULL_CASES.find((c) => c.name === 'the picked option named only by its letter')).toMatchObject({ kind: 'answered', expect: 'MISSING' })
  })

  it('the measured set holds a gap and its control for each of the four, in both kinds of card', () => {
    for (const gap of ['i', 'ii', 'iii', 'iv', 'v'] as const) expect(FULL_CASES.some((c) => c.gap === gap && c.expect === 'MISSING'), gap).toBe(true)
    for (const kind of ['ask', 'answered'] as const) expect(FULL_CASES.filter((c) => c.kind === kind && c.expect === 'WHOLE').length, kind).toBeGreaterThanOrEqual(3)
    // (iv): "he" that could be the reader, numbers never written out, and a pronoun plainly settled.
    expect(FULL_CASES.filter((c) => c.gap === 'iv').length).toBeGreaterThanOrEqual(4)
    expect(FULL_CASES.some((c) => /pronoun plainly settled/.test(c.name) && c.expect === 'WHOLE')).toBe(true)
  })
})

describe('an answered card a session\'s write put in his sight', () => {
  it('is read on what his card shows: its title, its summary and the answers under it it shows', () => {
    const t = answered(THIN)
    expect(answeredFace(t)).toEqual({ title: 'Are all the reviews out', summary: THIN })
    // No summary of its own: Walnut's line from the newest of the node's words, which is what he reads.
    const bare = { ...t, reply: undefined }
    expect(answeredFace(bare).summary).toMatch(/He asked what is left/)
  })

  it('only when it puts a summary in his sight: answered and open, newly or with new words; never a hidden state', () => {
    const t = answered(THIN)
    expect(putsInSight(undefined, t)).toBe(true)
    expect(putsInSight(t, t)).toBe(false)
    expect(putsInSight(t, { ...t, reply: FULL })).toBe(true)
    expect(putsInSight({ ...t, state: 'working' }, t)).toBe(true)
    for (const state of ['working', 'pending', 'new', 'needs'] as const) expect(putsInSight(undefined, { ...t, state }), state).toBe(false)
    expect(putsInSight(undefined, { ...t, closed: { at: AT, by: 'human', how: 'acked' } } as OrgThread)).toBe(false)
  })

  it('a thin card is told once per wording, in the model\'s words; a full one is not; after two tellings it goes quiet', async () => {
    const t = answered(THIN)
    const by = `task:${TASK}`
    const first = await readAnswered({ taskId: TASK, before: undefined, after: t, door: 'thread_update' })
    expect(first).toMatchObject({ note: fullNote(t.id, 'which 2 still wait'), verdict: 'missing' })
    expect(first.note).toContain(`thread_update {"id":"${t.id}","reply":"..."}: up to 2,000 characters`)
    expect(calls[0]).toContain(FULL_ANSWERED_RULES)
    // A read is no telling: only what reaches the session counts (here, the call's own answer).
    expect(await opCardRead({ taskId: TASK, by, before: undefined, after: t, door: 'thread_update' })).toEqual({ card_note: fullNote(t.id, 'which 2 still wait') })
    // The same words again: read again (a MISSING is never kept), not told twice.
    expect(await opCardRead({ taskId: TASK, by, before: undefined, after: t, door: 'thread_update' })).toEqual({})
    // Rewritten whole: nothing is told.
    expect(await opCardRead({ taskId: TASK, by, before: t, after: { ...t, reply: FULL }, door: 'thread_update' })).toEqual({ card_whole: true })
    // Other thin words: told once more, then the card goes quiet whatever its words.
    stubJudge(() => 'MISSING: who the approver is')
    expect((await opCardRead({ taskId: TASK, by, before: t, after: { ...t, reply: `${THIN} Again.` }, door: 'thread_update' })).card_note).toMatch(/who the approver is/)
    expect(TELL_MAX).toBe(2)
    const n = calls.length
    expect(await readAnswered({ taskId: TASK, before: t, after: { ...t, reply: `${THIN} Third.` }, door: 'status_line' })).toEqual({ note: null, verdict: 'skipped' })
    expect(calls.length).toBe(n)
  })

  it('a telling counts only once it reached the session: none with no session to tell, none for one replaced before it was delivered', async () => {
    // No session for the task: the read finds a gap, nothing is told, and nothing is used up.
    const id = await writeThreadsFor(TASK, (cur) => {
      const r = openThread(cur, { title: 'Are all the reviews out', text: 'He asked what is left.', from: 'task', state: 'answered', reply: 'Looking at the reviews now.' }, `task:${TASK}`, AT)
      return { file: r.file, out: r.thread.id }
    })
    const store = await import('../../../src/core/org/threads-store.js')
    let before = await store.readThreads(TASK)
    await writeThreadsFor(TASK, (cur) => ({ file: updateThread(cur, id, { state: 'answered', reply: THIN }, `task:${TASK}`, AT).file, out: null }))
    readLinesLater({ taskId: TASK, before, changed: [id], door: 'status_line' })
    await cardFullSettled()
    // Two wordings told to the session, riding its next message, one replacing the other before it was delivered.
    for (const [i, words] of [`${THIN} One.`, `${THIN} Two.`].entries()) {
      stubJudge(() => `MISSING: gap ${i}`)
      before = await store.readThreads(TASK)
      await writeThreadsFor(TASK, (cur) => ({ file: updateThread(cur, id, { reply: words }, `task:${TASK}`, AT).file, out: null }))
      readLinesLater({ taskId: TASK, sessionId: SID, before, changed: [id], door: 'status_line' })
      await cardFullSettled()
    }
    expect(pendingRiding(SID)?.text ?? '').toContain('gap 1')
    // Neither the untold one nor the replaced one counted: the card still has a telling left.
    const t = (await store.readThreads(TASK)).threads.find((x) => x.id === id)!
    stubJudge(() => 'MISSING: gap 2')
    expect((await opCardRead({ taskId: TASK, by: `task:${TASK}`, before: undefined, after: { ...t, reply: `${THIN} Three.` }, door: 'thread_update' })).card_note).toMatch(/gap 2/)
    expect(await opCardRead({ taskId: TASK, by: `task:${TASK}`, before: undefined, after: { ...t, reply: `${THIN} Four.` }, door: 'thread_update' })).toEqual({})
  })

  it('a slow read never holds the call\'s answer: past its short deadline the call answers, and the note rides the next message', async () => {
    // 2026-12-02 review: a session on another host has about 12 s before its call reads as lost; the read could take 8 s more.
    // The read finishes only after the call has answered: a call that waited for it would never answer.
    let finishRead!: () => void
    const readGate = new Promise<void>((r) => { finishRead = r })
    setAuditReadOverride('whole', async () => { await readGate; return 'Cannot place: which ones\nMISSING: which 2 still wait' })
    const t = answered(THIN)
    expect(await opCardRead({ taskId: TASK, by: `task:${TASK}`, sessionId: SID, before: undefined, after: t, door: 'thread_update' })).toEqual({})
    finishRead()
    await cardFullSettled()
    expect(pendingRiding(SID)?.text ?? '').toContain(fullNote(t.id, 'which 2 still wait'))
  }, 10_000)

  it('switch off: no read and no telling', async () => {
    fullOn = false
    expect(await readAnswered({ taskId: TASK, before: undefined, after: answered(THIN), door: 'thread_create' })).toEqual({ note: null, verdict: 'off' })
    expect(calls).toHaveLength(0)
  })

  it('no answer from the model lets the card stand, untold', async () => {
    setAuditReadOverride('whole', async () => { throw new Error('no model') })
    expect(await readAnswered({ taskId: TASK, before: undefined, after: answered(THIN), door: 'thread_update' })).toEqual({ note: null, verdict: 'unknown' })
  })

  it('a person\'s write is never read; a session\'s answer carries the note or says it was read whole', async () => {
    const t = answered(THIN)
    expect(await opCardRead({ taskId: TASK, by: 'human', before: undefined, after: t, door: 'thread_update' })).toEqual({})
    expect(calls).toHaveLength(0)
    expect(await opCardRead({ taskId: TASK, by: `task:${TASK}`, before: undefined, after: t, door: 'thread_update' })).toEqual({ card_note: fullNote(t.id, 'which 2 still wait') })
    expect(await opCardRead({ taskId: TASK, by: `task:${TASK}`, before: t, after: { ...t, reply: FULL }, door: 'thread_update' })).toEqual({ card_whole: true })
  })
})

describe('card lines and status lines, read after the turn\'s end (a late verdict)', () => {
  it('what a line leaves unsaid rides to the session that wrote it, once; a line that changed nothing in his sight is not read', async () => {
    const id = await writeThreadsFor(TASK, (cur) => {
      const r = openThread(cur, { title: 'Are all the reviews out', text: 'He asked what is left.', from: 'task', state: 'answered', reply: 'Looking at the reviews now.' }, `task:${TASK}`, AT)
      return { file: r.file, out: r.thread.id }
    })
    const before = await (await import('../../../src/core/org/threads-store.js')).readThreads(TASK)
    await writeThreadsFor(TASK, (cur) => ({ file: updateThread(cur, id, { state: 'answered', reply: THIN }, `task:${TASK}`, AT).file, out: null }))
    readLinesLater({ taskId: TASK, sessionId: SID, before, changed: [id], door: 'status_line' })
    await cardFullSettled()
    const riding = pendingRiding(SID)?.text ?? ''
    expect(riding).toContain(fullNote(id, 'which 2 still wait'))
    // Read again with nothing new in his sight: no model call, nothing more rides.
    const n = calls.length
    readLinesLater({ taskId: TASK, sessionId: SID, before: await (await import('../../../src/core/org/threads-store.js')).readThreads(TASK), changed: [id], door: 'status_line' })
    await cardFullSettled()
    expect(calls.length).toBe(n)
  })
})

/** sha256 of WHOLE_RULES as it stood before threads_card_full (first 16 hex digits). */
const WHOLE_RULES_SHA = 'e4c04767fa50b86f'
