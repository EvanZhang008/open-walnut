/**
 * With threads_settle_seen_own on, a short new request he types on an answered card is no reaction to it: a done
 * line with a seen claim for it never closes the card over the result he asked for (review r31 r3, Md1: a fallback read
 * any words of 40 characters with no question mark as a plain ok). Such a claim is read by the seen judge
 * (thread-seen-check.ts reactionClaims): a pass closes the card, a new request or no answer keeps it open, and nothing
 * is asked with either switch off. The judge never sees a real model here. Test data is invented.
 */
import { describe, it, expect, afterEach, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-settle-seen-short-request'))

import { updateConfig } from '../../../src/core/config-manager.js'
import * as store from '../../../src/core/org/threads-store.js'
import { setSeenJudgeOverride, unseenClaims } from '../../../src/core/org/thread-seen-check.js'
import { emptyThreads, fileMessage, updateThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { setSettleSeenOwn, reactedOnItsCard } from '../../../src/core/org/thread-settle.js'
import { planThreadWrites } from '../../../src/core/sessions/status-thread-line.js'

const TASK = 'orchard-lead', SID = 'sess-x', T0 = Date.parse('2026-12-13T08:00:00.000Z')
const at = (m: number) => new Date(T0 + m * 60_000).toISOString()
// Two English and two Chinese short requests (the Chinese ones: count the north row too; and run the tests as well).
const REQUESTS = ['Now redo the north row too.', 'also do the same for staging', '\u518d\u628a\u5317\u8fb9\u90a3\u6392\u4e5f\u7b97\u4e00\u4e0b', '\u90a3\u987a\u4fbf\u628a\u6d4b\u8bd5\u8dd1\u4e86']

function filed(his: string) {
  const one = fileMessage(emptyThreads(TASK), { text: 'When should the plums be thinned?', via: 'chat', sid: SID, at: at(0), newThreadId: 'th-0101a0b1' })
  const t = { ...one.thread, state: 'answered' as const, reply: 'In early June.', messages: [{ ...one.thread.messages[0], answer: { text: 'In early June, to a hand apart.', at: at(1), sid: SID } }] }
  return fileMessage({ ...one.file, threads: [t] } as never, { text: his, via: 'follow-up', sid: SID, at: at(10), threadId: 'th-0101a0b1' })
}

const RESULT = 'Redone: the north row is 14, not 12 as I said.'

function run(his: string, seen: boolean, vouched: ReadonlySet<string> = new Set(), file?: ThreadsFile, progress: string | undefined = RESULT) {
  const r = filed(his)
  const f = file ?? r.file
  const line = { id: 'th-0101a0b1', title: 'Plums', state: 'done', ...(progress ? { progress } : {}), ...(seen ? { seen: true } : {}) }
  const plan = planThreadWrites(f, [line] as never, [], {}, false, undefined, T0 + 20 * 60_000, vouched)
  let closed: unknown = null
  try { closed = updateThread(f, 'th-0101a0b1', plan.writes[0].patch, 'node', at(20), undefined, { line: true }).thread.closed ?? null } catch { closed = null }
  return { reacted: reactedOnItsCard(f.threads.find((x) => x.id === 'th-0101a0b1')!, seen, vouched.has('th-0101a0b1')), closed }
}

describe('a short new request on the card is no reaction to it (threads_settle_seen_own)', () => {
  afterEach(() => setSettleSeenOwn(false))
  for (const on of [true, false]) for (const his of REQUESTS) for (const seen of [true, false]) {
    it(`switch ${on ? 'on' : 'off'}, seen claim ${seen}: ${JSON.stringify(his)} keeps the card open`, () => {
      setSettleSeenOwn(on)
      const r = run(his, seen)
      expect(r.reacted).toBe(false)
      expect(r.closed).toBeNull()
    })
  }
})

describe('a seen claim on a card his words reacted on is read by the seen judge (threads_settle_seen_own)', () => {
  const ID = 'th-0101a0b1'
  let asked = 0
  /** His words filed on the card in the store, the judge answering `answer` (a throw: no answer), then the done seen line planned on what it passed. */
  async function judged(his: string, answer: string | null, opts: { own?: boolean; check?: boolean; progress?: string } = {}) {
    setSettleSeenOwn(opts.own ?? true)
    await updateConfig({ experimental: { threads_seen_check: opts.check ?? true } })
    asked = 0
    setSeenJudgeOverride(async () => { asked++; if (answer === null) throw new Error('no fast model'); return answer })
    const r = filed(his)
    await store.writeThreadsFor(TASK, () => ({ file: r.file, out: null }))
    const passed = new Set<string>()
    await unseenClaims(TASK, [ID], passed, [ID])
    return { ...run(his, true, passed, await store.readThreads(TASK), opts.progress ?? ""), passed }
  }
  afterEach(() => { setSeenJudgeOverride(null); setSettleSeenOwn(false) })

  it('a follow-up on the same subject the judge passes, answered by a done line carrying its result: the card stays open (the result is news)', async () => {
    const r = await judged('Now redo the north row too.', '"Now redo the north row too." => SAME', { progress: RESULT })
    expect([...r.passed]).toEqual([ID])
    expect(r.closed).toBeNull()
  })
  it('his words about the answer, the judge passing them: a bare done line closes it', async () => {
    const r = await judged('Great, early June it is.', '"Great, early June it is." => SAME')
    expect(asked).toBe(1)
    expect([...r.passed]).toEqual([ID])
    expect(r.reacted).toBe(true)
    expect(r.closed).toMatchObject({ how: 'acked' })
  })
  for (const his of REQUESTS) it(`a new request the judge reads as such: ${JSON.stringify(his)} keeps it open`, async () => {
    const r = await judged(his, '"-" => OTHER')
    expect(asked).toBe(1)
    expect(r.passed.size).toBe(0)
    expect(r.closed).toBeNull()
  })
  it('the judge gives no answer: open', async () => {
    const r = await judged('Great, early June it is.', null)
    expect(asked).toBe(1)
    expect(r.passed.size).toBe(0)
    expect(r.closed).toBeNull()
  })
  it('a bare ok the judge reads as bare: it counts, the answer asked him nothing', async () => {
    const r = await judged('ok cool', '"ok cool" => BARE')
    expect(r.passed.size).toBe(1)
  })
  it('threads_settle_seen_own off: nothing is asked, open', async () => {
    const r = await judged('Great, early June it is.', '"Great, early June it is." => SAME', { own: false })
    expect(asked).toBe(0)
    expect(r.closed).toBeNull()
  })
  it('threads_seen_check off: nothing is asked, not vouched, open', async () => {
    const r = await judged('Great, early June it is.', '"Great, early June it is." => SAME', { check: false })
    expect(asked).toBe(0)
    expect(r.passed.size).toBe(0)
    expect(r.closed).toBeNull()
  })
})
