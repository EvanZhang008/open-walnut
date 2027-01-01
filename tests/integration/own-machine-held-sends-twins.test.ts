/**
 * A message held on the companion's own machine reaches its target once, and in order, whoever brings it, on a REAL
 * process manager (src/providers/held-sends-core.ts; tests/helpers/own-machine-rig.ts):
 *   - the primary comes back while the companion has it: it is not handed out until the companion answered, and the
 *     primary is asked to drain again then;
 *   - the answer is lost, or the process manager restarts before it came: the record the primary gets says that it was
 *     offered (`offeredAt`), so it asks the target's host first. What the primary does with it:
 *     tests/e2e/held-send-offered-once-e2e.test.ts;
 *   - held one and two, then three waits: one, two, three.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { BUN, cmd, waitFor } from '../helpers/follower-twin-rig.js'
import { FAR, HOME, WALNUT, closeOwnMachines, notLeading, openOwnMachines, ownMachine, type Call } from '../helpers/own-machine-rig.js'

const unreached = { errorCode: 'hub_unreachable', error: 'the host devbox is not reachable while the Walnut server is away', detail: { why: 'target_host_unreachable', targetHost: 'devbox' } }
const sends = (records: Call[]) => records.filter((x) => x.op === 'task_send')

describe.skipIf(!BUN)('a message held on the companion\'s own machine (real process manager)', () => {
  beforeAll(openOwnMachines)
  afterAll(closeOwnMachines, 60_000)

  /** One held message, the companion leading, and its offer out with no answer; `answer` gives one. */
  async function offeredOne() {
    let leads = false
    const r = await ownMachine({ onCall: (f) => (leads && f.payload?.name === 'task_send' ? null : notLeading) })
    r.first.close()
    const held = await r.asks('task_send', { to: FAR, text: 'Water the far bed' })
    expect(held.reply, JSON.stringify(held)).toMatchObject({ ok: true, result: { held: true } })
    const before = r.askedOf('task_send').length
    leads = true
    expect(await r.claim()).toMatchObject({ ok: true })
    await waitFor(() => r.askedOf('task_send').length > before, 10_000, 'the offer')
    return { r, id: held.reply.result.messageId as string, offer: r.askedOf('task_send')[before]! }
  }
  const claims = async (ws: Parameters<typeof cmd>[0]) => expect(await cmd(ws, { cmd: 'leader.claim', home: HOME, walnutId: WALNUT })).toMatchObject({ ok: true })

  it('the primary back while it is at the companion is handed nothing of it, and nothing is left once the companion delivered it', async () => {
    const { r, id, offer } = await offeredOne()
    expect(offer.payload.args.messageId).toBe(id)
    const back = await r.mac()
    try {
      expect(await r.drain(back)).toMatchObject({ records: [], more: true })
      await claims(back)
      await r.companion.request('gateway-result', { relayId: offer.relayId, result: { delivered: true, messageId: id } })
      // The machine's calls go to the primary again, with no word of the primary's: it was handed nothing to take.
      expect((await r.asks('task_get', { id: FAR })).reply).toMatchObject({ ok: true, result: { who: 'primary' } })
      expect(await r.drain(back)).toMatchObject({ records: [], more: false })
    } finally { back.close() }
  }, 90_000)

  it('with no answer the primary is asked to drain again, and the record says that it was offered', async () => {
    const { r, id } = await offeredOne()
    const back = await r.mac()
    try {
      expect(await r.drain(back)).toMatchObject({ records: [], more: true })
      await claims(back)
      const before = r.told.length
      await waitFor(() => r.told.length > before, 40_000, 'the word to drain again')
      const { records, more } = await r.drain(back)
      expect(sends(records)).toMatchObject([{ held: true, offeredAt: expect.any(Number), args: { to: FAR, messageId: id } }])
      expect(more).toBe(false)
    } finally { back.close() }
  }, 120_000)

  it('the process manager restarts before the answer: the record still says it, and its op id and rev are the ones it had', async () => {
    const { r, id } = await offeredOne()
    await r.restart()
    const back = await r.mac()
    try {
      expect(sends((await r.drain(back)).records)).toMatchObject([{ rev: 1, offeredAt: expect.any(Number), args: { messageId: id } }])
    } finally { back.close() }
  }, 120_000)

  it('one the companion took nothing of is the primary\'s as it was', async () => {
    let leads = false
    const r = await ownMachine({ onCall: (f) => (leads && f.payload?.name === 'task_send' ? unreached : notLeading) })
    r.first.close()
    expect((await r.asks('task_send', { to: FAR, text: 'Water the far bed' })).reply).toMatchObject({ ok: true, result: { held: true } })
    const before = r.askedOf('task_send').length
    leads = true
    await r.claim()
    await waitFor(() => r.askedOf('task_send').length > before, 10_000, 'the offer')
    const back = await r.mac()
    try {
      const [left, ...more] = sends((await r.drain(back)).records)
      expect([left?.args.text, left?.offeredAt, more]).toEqual(['Water the far bed', undefined, []])
    } finally { back.close() }
  }, 90_000)

  for (const reached of ['at once', 'only later'] as const) it(`held one and two, then three waits, the target's host reached ${reached}: one, two, three`, async () => {
    let leads = false, reach = reached === 'at once'
    const written: string[] = []
    const r = await ownMachine({ onCall: (f) => {
      if (!leads || f.payload?.name !== 'task_send') return notLeading
      if (!reach && f.payload.args.to === FAR) return unreached
      written.push(f.payload.args.text)
      return { result: { delivered: true, messageId: f.payload.args.messageId } }
    } })
    r.first.close()
    for (const text of ['one', 'two']) expect((await r.asks('task_send', { to: FAR, text })).reply).toMatchObject({ ok: true, result: { held: true } })
    const asked = r.askedOf('task_send').length
    const three = r.asks('task_send', { to: FAR, text: 'three' })
    await waitFor(() => r.askedOf('task_send').length > asked, 10_000, 'the third to ask, with nobody leading')
    leads = true
    expect(await r.claim()).toMatchObject({ ok: true })
    if (reached === 'only later') {
      // Another bed's message goes now, past those that wait.
      expect((await r.asks('task_send', { to: 'mtaskother-0003', text: 'another bed' })).reply).toMatchObject({ ok: true, result: { delivered: true } })
      expect((await three).reply).toMatchObject({ ok: true, result: { held: true } })
      expect(written).toEqual(['another bed'])
      reach = true
    }
    const rounds = setInterval(() => { void r.witness(2).catch(() => {}) }, 500)
    try { await waitFor(() => written.includes('three'), 30_000, 'the third') } finally { clearInterval(rounds) }
    expect(written.filter((t) => t !== 'another bed')).toEqual(['one', 'two', 'three'])
    expect((await three).reply).toMatchObject({ ok: true })
  }, 120_000)

  it('an answer, and one the companion clearly refuses, stay for the primary; the plain ones after them go on in their order', async () => {
    let leads = false
    const offered: string[] = []
    const r = await ownMachine({ onCall: (f) => {
      if (!leads || f.payload?.name !== 'task_send') return notLeading
      offered.push(f.payload.args.text)
      if (f.payload.args.text === 'refused') return { errorCode: 'bad_request', error: 'this message names no bed' }
      return { result: { delivered: true, messageId: f.payload.args.messageId } }
    } })
    r.first.close()
    const hold = async (text: string, over: Record<string, unknown> = {}) => expect((await r.asks('task_send', { to: FAR, text, ...over })).reply).toMatchObject({ ok: true, result: { held: true } })
    await hold('the answer', { in_reply_to: 'rq-111111' })
    for (const text of ['one', 'refused', 'two']) await hold(text)
    leads = true
    expect(await r.claim()).toMatchObject({ ok: true })
    await waitFor(() => offered.includes('two'), 20_000, 'the last of them')
    expect(offered).toEqual(['one', 'refused', 'two'])
    const back = await r.mac()
    try { expect(sends((await r.drain(back)).records).map((x) => x.args.text)).toEqual(['the answer', 'refused']) } finally { back.close() }
  }, 120_000)
})
