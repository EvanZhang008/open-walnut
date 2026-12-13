/**
 * Guard (QA r31, threads_settle_seen_own on): a reaction of his on the card makes the answer before it
 * known, and an act of his ("ok, thanks") is never a new request, so the card closes by rule 3 of the
 * settled close when nothing else is left (src/core/org/thread-settle.ts reactedOnCard, actsOnly).
 *   - every door that marks his reaction on a card (a call of threads-model.ts recordReaction) is listed
 *     here: a new one fails until it is listed and walked below;
 *   - each walked door: the exchange before his words reads known (exchangesOf), his act keeps the card
 *     answered and reads as no request, and the card settles; with the switch off, as before.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { emptyThreads, fileMessage, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { actsOnly, reactedOnCard, setSettleSeenOwn, settleVerdict, standsAfterAct } from '../../../src/core/org/thread-settle.js'
import { exchangesOf } from '../../../src/core/org/thread-view.js'

const ROOT = path.resolve(import.meta.dirname, '../../..')
const TASK = 'orchard-lead'
const SID = 'sess-orchard-r31'
const T0 = Date.parse('2026-12-13T08:00:00.000Z')
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
// Chinese: "OK, thanks".
const THANKS = '\u597d\u7684\uff0c\u8c22\u8c22'

/** The functions of threads-model.ts that mark his reaction (recordReaction), and the door each is. */
const DOORS: Record<string, string> = {
  fileMessage: 'his message filed on a card: a late filing, the chat bare reaction, his act on an answered card, his follow-up',
  preserveReaction: 'an older inferred reaction made a mark before his messages move (a split, a move)',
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

afterEach(() => setSettleSeenOwn(false))

describe('a reaction of his on the card makes the exchange before it known', () => {
  it('every door that marks his reaction is listed', () => {
    expect(callers()).toEqual(Object.keys(DOORS).sort())
  })

  it('his act on the answered card: answered, the answer before it known, no request, and it settles', () => {
    setSettleSeenOwn(true)
    const r = onCard(THANKS)
    expect(r.thread.state).toBe('answered')
    const ex = exchangesOf(r.thread)
    expect(ex[0]!.known).toBe(true)
    expect(actsOnly(ex[1]!)).toBe(true)
    expect(reactedOnCard(ex[1]!)).toBe(true)
    expect(standsAfterAct(r.thread)).toBe(true)
    // The node's reply to his act, as a reply's part files it: still nothing for him.
    const replied: OrgThread = { ...r.thread, messages: [r.thread.messages[0]!, { ...r.thread.messages[1]!, answer: { text: 'You are welcome.', at: at(10.1), sid: SID, part: true } }] }
    expect(settleVerdict(replied, { ...r.file, threads: [replied] }, { now: T0 + 60 * 60_000, replyIsCard: true }).closes).toBe(true)
  })

  it('his words with news of their own on the card: the answer before them known, a request of his', () => {
    setSettleSeenOwn(true)
    const r = onCard('Good, I will thin them on the first weekend of June.')
    expect(r.thread.state).toBe('working')
    const ex = exchangesOf(r.thread)
    expect(ex[0]!.known).toBe(true)
    expect(actsOnly(ex[1]!)).toBe(false)
  })

  it('his bare reaction in the chat joined to the card: the answer before it known, the card answered', () => {
    setSettleSeenOwn(true)
    const r = onCard(THANKS, 'chat')
    expect(r.joined).toBe('reaction')
    expect(r.thread.state).toBe('answered')
    expect(exchangesOf(r.thread)[0]!.known).toBe(true)
  })

  it('an ok to an answer that ends asking him answers it: the node\'s turn, as before', () => {
    setSettleSeenOwn(true)
    const f = answered()
    const asking: OrgThread = { ...f.threads[0]!, messages: [{ ...f.threads[0]!.messages[0]!, answer: { text: 'June works. Shall I add it to the calendar?', at: at(1), sid: SID } }] }
    const r = fileMessage({ ...f, threads: [asking] }, { text: 'ok', via: 'follow-up', sid: SID, at: at(10), threadId: 'th-0101a0b1' })
    expect(r.thread.state).toBe('working')
  })

  it('switch off: his thanks on the card makes it working, as before', () => {
    const r = onCard(THANKS)
    expect(r.thread.state).toBe('working')
    expect(actsOnly(exchangesOf(r.thread)[1]!)).toBe(false)
  })
})
