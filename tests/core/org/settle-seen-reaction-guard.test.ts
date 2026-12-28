/**
 * Guard (QA r31): a reaction of his on the card makes the answer before it
 * known, and an act of his ("ok, thanks") is never a new request, so the card closes by rule 3 of the
 * settled close when nothing else is left (src/core/org/thread-settle.ts reactedOnCard, actsOnly).
 *   - every door that marks his reaction on a card (a call of threads-model.ts recordReaction) is listed
 *     here: a new one fails until it is listed and walked below;
 *   - each walked door: the exchange before his words reads known (exchangesOf), his act keeps the card
 *     answered and reads as no request, and the card settles.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { numbered, readUpTo } from '../../helpers/numbered-threads.js'
import { emptyThreads, fileMessage, updateThread, type OrgThread, type ThreadAnswer, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { actsOnly, OPEN_WORD_MS, reactedOnCard, settleVerdict, standsAfterAct, waitsOnHim } from '../../../src/core/org/thread-settle.js'
import { exchangesOf } from '../../../src/core/org/thread-view.js'
import { planThreadWrites } from '../../../src/core/sessions/status-thread-line.js'
import { readsAsThanks } from '../../../src/core/org/plain-reaction.js'
import { FIRST_MARKS, withRequests } from '../../../src/core/org/thread-requests-write.js'
import { requestsOf } from '../../../src/core/org/thread-requests.js'

const ROOT = path.resolve(import.meta.dirname, '../../..')
const TASK = 'orchard-lead'
const SID = 'sess-orchard-r31'
const T0 = Date.parse('2026-12-13T08:00:00.000Z')
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
// Chinese: "OK, thanks".
const THANKS = '\u597d\u7684\uff0c\u8c22\u8c22'

/** The functions of threads-model.ts that mark his reaction (recordReaction), and the door each is. */
const DOORS: Record<string, string> = {
  fileMessage: 'his message filed on a card: a late filing, his act on an answered card, his follow-up',
  boxActOn: 'his act typed in one box of an answered card, once no unread box is left on it (QA r33)',
}

function callers(): string[] {
  const text = fs.readFileSync(path.join(ROOT, 'src/core/org/threads-model.ts'), 'utf8')
  const out = new Set<string>()
  let fn = '?'
  for (const line of text.split('\n')) {
    const m = /^(?:export )?function (\w+)/.exec(line)
    if (m) fn = m[1]!
    if (/recordReaction\(/.test(line) && !/^function recordReaction/.test(line) && !/^\s*(\*|\/\/)/.test(line)) out.add(fn)
  }
  return [...out].sort()
}

function answered(): ThreadsFile {
  const one = fileMessage(emptyThreads(TASK), { text: 'When should the plums be thinned?', via: 'chat', sid: SID, at: at(0), newThreadId: 'th-0101a0b1' })
  const t: OrgThread = { ...one.thread, state: 'answered', messages: [{ ...one.thread.messages[0], answer: { text: 'In early June, to a hand apart.', at: at(1), sid: SID } }] }
  return { ...one.file, threads: [t] }
}
const onCard = (text: string, via: 'follow-up' | 'chat' = 'follow-up') =>
  fileMessage(answered(), { text, via, sid: SID, at: at(10), ...(via === 'follow-up' ? { threadId: 'th-0101a0b1' } : { joinRecent: 60_000 }) })


/** The card of `file` with `answer` under his newest message there. */
function withReply(file: ThreadsFile, answer: ThreadAnswer): ThreadsFile {
  const t = file.threads[0]!
  const msgs = t.messages
  const next: OrgThread = { ...t, state: 'answered', messages: [...msgs.slice(0, -1), { ...msgs[msgs.length - 1]!, answer }] }
  return { ...file, threads: [next] }
}
/** An answered card whose answer is `text`. */
function answeredBy(text: string): ThreadsFile {
  const f = answered()
  return { ...f, threads: [{ ...f.threads[0]!, messages: [{ ...f.threads[0]!.messages[0]!, answer: { text, at: at(1), sid: SID } }] }] }
}
const verdictOf = (f: ThreadsFile, now = T0 + 60 * 60_000) => settleVerdict(f.threads[0]!, f, { now })
const his = (f: ThreadsFile, text: string, min = 10) => fileMessage(f, { text, via: 'follow-up', sid: SID, at: at(min), threadId: 'th-0101a0b1' })

describe('a reaction of his on the card makes the exchange before it known', () => {
  it('every door that marks his reaction is listed', () => {
    expect(callers()).toEqual(Object.keys(DOORS).sort())
  })

  it('his act on the answered card: answered, the answer before it known, no request, and it settles', () => {
    const r = onCard(THANKS)
    expect(r.thread.state).toBe('answered')
    const ex = exchangesOf(r.thread)
    expect(ex[0]!.known).toBe(true)
    expect(actsOnly(ex[1]!)).toBe(true)
    expect(r.message.act).toBe(true)
    expect(r.thread.messages[1]!.act).toBe(true)
    expect(reactedOnCard(ex[1]!)).toBe(true)
    expect(standsAfterAct(r.thread)).toBe(true)
    // The node's reply to his act, as a working line's part files it (forAct), in his session: nothing for him by
    // itself, so the card closes once no message on it is unread, that reply too (2026-12-25).
    const replied = numbered(withReply(r.file, { text: 'You are welcome.', at: at(10.1), sid: SID, part: true, forAct: true }), at(11), { [r.thread.id]: at(10) })
    expect(verdictOf(replied)).toEqual({ closes: false, why: 'unread' })
    expect(verdictOf(readUpTo(replied, { [r.thread.id]: at(11) })).closes).toBe(true)
  })

  it('his words with news of their own on the card: the answer before them known, a request of his', () => {
    const r = onCard('Good, I will thin them on the first weekend of June.')
    expect(r.thread.state).toBe('working')
    const ex = exchangesOf(r.thread)
    expect(ex[0]!.known).toBe(true)
    expect(actsOnly(ex[1]!)).toBe(false)
  })

  it('his bare reaction in the chat joined to the card: the card answered, the answer before it still his to read', () => {
    const r = onCard(THANKS, 'chat')
    expect(r.joined).toBe('reaction')
    expect(r.thread.state).toBe('answered')
    expect(exchangesOf(r.thread)[0]!.known).toBe(false)
  })

  it('an ok to an answer that ends asking him answers it: the node\'s turn, as before', () => {
    const f = answered()
    const asking: OrgThread = { ...f.threads[0]!, messages: [{ ...f.threads[0]!.messages[0]!, answer: { text: 'June works. Shall I add it to the calendar?', at: at(1), sid: SID } }] }
    const r = fileMessage({ ...f, threads: [asking] }, { text: 'ok', via: 'follow-up', sid: SID, at: at(10), threadId: 'th-0101a0b1' })
    expect(r.thread.state).toBe('working')
  })
})

// The proofs of review r31 r1 (r31-review/proof*.ts).
describe('review r31 r1 proofs', () => {
  it('B1: an "ok" to "Shall I add it?" is a request; the result under it is not closed unseen', () => {
    const r = his(answeredBy('June works. Shall I add it to the calendar?'), 'ok')
    expect(r.thread.state).toBe('working')
    expect(r.message.act).toBeUndefined()
    const done = withReply(r.file, { text: 'Added. Note the invite moved to June 3, not June 1.', at: at(12), sid: SID, part: true })
    expect(verdictOf(done).closes).toBe(false)
  })

  it('B2: a bare consent to an offer that asks with no question mark is a request; so is a bare "ok" or "yes"', () => {
    for (const word of ['yes', 'ok', 'sure', 'fine', 'done', '\u597d', '\u53ef\u4ee5', '\u662f\u7684']) {
      const r = his(answeredBy('June works. I can add it to the calendar for you if you want.'), word)
      expect(r.thread.state, word).toBe('working')
      expect(standsAfterAct(r.thread), word).toBe(false)
    }
    // A thanks to an answer that ends on a question mark may be his yes, so the node gets its turn (thread-settle.ts endsOnQuestion).
    for (const asks of ['The change is ready. Want me to deploy it?', 'The change is ready. **Shall I deploy it?**', 'Ready (deploy it now\uff1f)']) {
      expect(his(answeredBy(asks), 'ok, thanks').thread.state, asks).toBe('working')
    }
    // A thanks for an answer that asks nothing is his act.
    expect(his(answeredBy('The change is deployed.'), 'thanks').thread.state).toBe('answered')
  })

  it('B3: a correction under his thanks, written by an answered line, keeps the card', () => {
    const r = his(answered(), 'thanks')
    expect(r.thread.state).toBe('answered')
    const done = withReply(r.file, { text: 'Correction: I was wrong, it is early May in your zone.', at: at(12), sid: SID, part: true })
    expect(verdictOf(done).closes).toBe(false)
  })

  it('B3: a reply under his thanks from another session, or while he was away, is never read as seen', () => {
    const r = his(answered(), THANKS)
    expect(verdictOf(withReply(r.file, { text: 'You are welcome.', at: at(10.1), sid: 'sess-other', part: true, forAct: true })).closes).toBe(false)
    const away = withReply(r.file, { text: 'You are welcome.', at: at(60 * 5), sid: SID, part: true, forAct: true })
    expect(verdictOf(away, T0 + 6 * 3600_000).closes).toBe(false)
  })

  it('M1: his thanks the node answered is a reaction, never a numbered request', () => {
    const f = withReply(his(answered(), THANKS).file, { text: 'You are welcome.', at: at(10.1), sid: SID, part: true, forAct: true as const })
    const t = withRequests(emptyThreads(TASK), f, { node: TASK, marks: FIRST_MARKS, at: at(11) }).file.threads[0]!
    expect(requestsOf(t).length).toBe(1)
  })

  it('M2: his thanks with no reply yet holds the card out of every settle pass while its turn may run', () => {
    const r = his(answered(), THANKS)
    expect(waitsOnHim(r.thread, r.file, { now: T0 + 11 * 60_000 })).toBe('unanswered')
    expect(verdictOf(r.file, T0 + 11 * 60_000)).toEqual({ closes: false, why: 'unanswered' })
    // Its turn long over with no reply: nothing new on it for him.
    expect(verdictOf(r.file, T0 + 10 * 60_000 + OPEN_WORD_MS + 1).closes).toBe(true)
  })

  it('m1: a done line for a new request of his after a known answer closes nothing', () => {
    const r = his(answeredBy('In early June, to a hand apart.'), 'Good. Now please also redo the numbers for the north row.')
    const line = { id: 'th-0101a0b1', title: 'Plums', state: 'done' as const, progress: 'Redone: the north row is 14, not 12 as I said.' }
    const plan = planThreadWrites(r.file, [line], [], {}, false, undefined, T0 + 20 * 60_000)
    expect(plan.writes[0]?.patch.close).toBeUndefined()
  })

  it('m2: a done line for his thanks closes the card as answered', () => {
    const r = his(answered(), THANKS)
    const line = { id: 'th-0101a0b1', title: 'Plums', state: 'done' as const }
    const plan = planThreadWrites(r.file, [line], [], {}, false, undefined, T0 + 20 * 60_000)
    expect(plan.writes[0]?.patch).toMatchObject({ close: 'acked' })
    const closed = updateThread(r.file, 'th-0101a0b1', plan.writes[0]!.patch, 'node', at(20), undefined, { line: true }).thread
    expect(closed.closed).toBeTruthy()
    expect(closed.state).toBe('answered')
  })
})

// The proofs of review r31 r2 (r31-review/proof-r2.ts, proof2-seen.ts).
describe('review r31 r2 proofs', () => {
  const OFFER = 'June works. I can add it to the calendar for you if you want.'
  it('M1: a consent with a thanks on an offer is a request: the card goes working, and the result under it waits for him', () => {
    // Chinese: "can do, thanks".
    for (const word of ['yes, thanks', 'sure, thanks', 'perfect, thanks', 'yes please, thanks', '\u53ef\u4ee5\uff0c\u8c22\u8c22']) {
      const r = his(answeredBy(OFFER), word)
      expect(r.thread.state, word).toBe('working')
      expect(r.message.act, word).toBeUndefined()
      expect(standsAfterAct(r.thread), word).toBe(false)
      const done = withReply(r.file, { text: 'Added to the calendar for June 3.', at: at(12), sid: SID, part: true, forAct: true })
      expect(verdictOf(done, T0 + 30 * 60_000).closes, word).toBe(false)
    }
  })

  it('M1: "ok, thanks" and its Chinese form stay his act', () => {
    for (const word of ['ok thanks', THANKS]) expect(his(answeredBy('In early June.'), word).message.act, word).toBe(true)
  })

  it('m2: a done line closes nothing for a new request', () => {
    const r = his(answeredBy('In early June, to a hand apart.'), 'Good. Now please also redo the numbers for the north row.')
    const line = { id: 'th-0101a0b1', title: 'Plums', state: 'done' as const, progress: 'Redone: the north row is 14, not 12 as I said.' }
    expect(planThreadWrites(r.file, [line], [], {}, false, undefined, T0 + 20 * 60_000).writes[0]?.patch.close).toBeUndefined()
    const { progress: _result, ...bare } = line
    expect(planThreadWrites(r.file, [bare], [], {}, false, undefined, T0 + 20 * 60_000).writes[0]?.patch.close).toBeUndefined()
  })
})

describe('his act is a thanks or a receipt only', () => {
  it('thanks and receipts read as one; bare consent words never do', () => {
    for (const s of ['thanks', 'thank you', 'ok, thanks', 'got it', 'noted', 'cheers', 'got it, cheers', THANKS, '\u6536\u5230', '\u77e5\u9053\u4e86', '\u8c22\u8c22']) expect(readsAsThanks(s), s).toBe(true)
    for (const s of ['yes', 'sure', 'ok', 'fine', 'done', 'looks good', '\u597d', '\u597d\u7684', '\u884c', '\u53ef\u4ee5', '\u662f\u7684', 'thanks, can you redo it', 'ok go ahead', 'thanks?']) expect(readsAsThanks(s), s).toBe(false)
  })

  it('a consent word never rides with a thanks (review r31 r2, M1); the ok words still do', () => {
    // Chinese: can do / fine / yes / right / right, each with a thanks.
    for (const s of ['yes, thanks', 'yep thanks', 'yeah, thanks', 'sure, thanks', 'fine, thanks', 'done, thanks', 'k thanks', 'kk thanks', 'perfect, thanks', 'yes please, thanks',
      '\u53ef\u4ee5\uff0c\u8c22\u8c22', '\u884c\uff0c\u8c22\u8c22', '\u662f\u7684\u8c22\u8c22', '\u5bf9\uff0c\u8c22\u8c22', '\u5bf9\u7684\uff0c\u8c22\u8c22']) expect(readsAsThanks(s), s).toBe(false)
    // Chinese: ok, thanks (two forms).
    for (const s of ['ok, thanks', 'ok thanks', 'okay, thank you', 'great, thanks', 'got it, cheers', THANKS, '\u597d\u8c22\u8c22']) expect(readsAsThanks(s), s).toBe(true)
  })
})
