/**
 * The messages held on the companion's own machine on their way through it (src/providers/held-sends-core.ts): one
 * offer at a time for one target, in order, written down before it goes, and left out of a drain while it is out.
 * On a real process manager: tests/integration/own-machine-held-sends-twins.test.ts.
 */
import { describe, expect, it } from 'vitest'
import { createHeldSends, type HeldSend } from '../../src/providers/held-sends-core.js'
import type { GatewayResponse } from '../../src/providers/gateway-core.js'

const HOME = '/fixture/garden-home'
const ROSES = 'troses-0001', BEANS = 'tbeans-0002'
const OK: GatewayResponse = { ok: true, result: { delivered: true } }
const no = (code: string, why?: string): GatewayResponse => ({ ok: false, error: { code: code as 'hub_unreachable', message: 'x', ...(why ? { detail: { why } } : {}) } })

/** A journal and a companion that answers when the case says so. */
function garden(...sends: Array<[seq: number, to: string, over?: Partial<HeldSend>]>) {
  const send = (seq: number, to: string, over: Partial<HeldSend> = {}): HeldSend => ({ seq, to, callerSid: 's1', mayGo: true, payload: { name: 'task_send', args: { to, text: `m${seq}` } }, ...over })
  const g = { now: 1_000, leads: true, writable: true, held: sends.map((s) => send(...s)), out: [] as Array<{ seq: number; offeredAt?: number; answer: (r: GatewayResponse) => void }>, ended: 0 }
  const row = (seq: number) => g.held.find((s) => s.seq === seq)
  const sends_ = createHeldSends({
    held: () => g.held.map((s) => ({ ...s })), target: (_h, p) => (p.args as { to?: string }).to ?? null, leads: () => g.leads, now: () => g.now, log: () => {},
    offered: (_h, seq, at) => { const r = row(seq); if (!r || !g.writable) return false; if (at === null) delete r.offeredAt; else r.offeredAt = at; return true },
    went: (_h, seq) => { g.held = g.held.filter((s) => s.seq !== seq); return true },
    ask: (_h, s, _ms, done) => { g.out.push({ seq: s.seq, offeredAt: row(s.seq)?.offeredAt, answer: done }); return true },
    ended: () => { g.ended++ },
  })
  const answer = async (seq: number, r: GatewayResponse) => { g.out.filter((o) => o.seq === seq).at(-1)!.answer(r); await settled() }
  return { g, sends: sends_, send, row, answer, asked: () => g.out.map((o) => o.seq) }
}
/** What an answer sets off has run. */
const settled = async () => { for (let i = 0; i < 20; i++) await Promise.resolve() }
const to = (t: string) => ({ name: 'task_send', args: { to: t } })

describe('messages held on the companion\'s own machine', () => {
  it('go one at a time to one target, in their order, and another target does not wait for them', async () => {
    const { sends, answer, asked, g } = garden([1, ROSES], [2, ROSES], [3, BEANS])
    sends.run(HOME)
    expect(asked()).toEqual([1, 3])
    await answer(1, OK)
    expect(asked()).toEqual([1, 3, 2])
    await answer(2, OK); await answer(3, OK)
    expect(g.held).toEqual([])
  })

  it('a round of the companion while an offer is out offers nothing a second time', async () => {
    const { sends, answer, asked } = garden([1, ROSES], [2, ROSES])
    for (let i = 0; i < 5; i++) sends.run(HOME)
    expect(asked()).toEqual([1])
    await answer(1, OK)
    for (let i = 0; i < 5; i++) sends.run(HOME)
    expect(asked()).toEqual([1, 2])
  })

  it('one that has to wait holds back what follows it to the same target, and is tried again later', async () => {
    const { sends, answer, asked, g } = garden([1, ROSES], [2, ROSES])
    sends.run(HOME)
    await answer(1, no('hub_unreachable', 'target_host_unreachable'))
    sends.run(HOME)
    await settled()
    expect(asked()).toEqual([1])
    g.now += 5_000
    sends.run(HOME)
    expect(asked()).toEqual([1, 1])
    await answer(1, OK)
    expect(asked()).toEqual([1, 1, 2])
  })

  it('one only the primary brings is never offered, and holds nobody', async () => {
    const { sends, asked } = garden([1, ROSES, { mayGo: false }], [2, ROSES], [3, BEANS], [4, 'tpeas-0003', { mayGo: false }])
    expect(sends.behind(HOME, to('tpeas-0003'), 9_000)).toBeNull()
    sends.run(HOME)
    await settled()
    expect(asked()).toEqual([2, 3])
  })

  it('one the companion clearly refused stays for the primary, and the later ones to its target go on', async () => {
    const { sends, answer, asked, g } = garden([1, ROSES], [2, ROSES], [3, ROSES])
    sends.run(HOME)
    await answer(1, no('bad_request'))
    expect(asked()).toEqual([1, 2])
    await answer(2, OK); await answer(3, OK)
    expect([asked(), g.held.map((s) => s.seq)]).toEqual([[1, 2, 3], [1]])
    expect(sends.behind(HOME, to(ROSES), 9_000)).toBeNull()
    sends.run(HOME)
    await settled()
    expect(asked(), 'never offered again').toEqual([1, 2, 3])
  })

  it('one on its way stays the same one when its target gets another name', async () => {
    const { sends, answer, asked, g, row } = garden([1, 'Water the roses'], [2, ROSES])
    g.held = g.held.filter((s) => s.seq === 1)
    sends.run(HOME)
    row(1)!.to = ROSES
    g.held.push({ ...row(1)!, seq: 2, payload: { name: 'task_send', args: { to: ROSES, text: 'm2' } } })
    sends.run(HOME)
    await settled()
    expect(asked(), 'not offered a second time, nor passed').toEqual([1])
    expect([...sends.onTheWay(HOME)]).toEqual([1, 2])
    await answer(1, OK)
    sends.run(HOME)
    await settled()
    expect(asked()).toEqual([1, 2])
  })

  it('is written down before it goes; the mark comes off only when nothing of it was taken, never an earlier one', async () => {
    const { sends, answer, g, row } = garden([1, ROSES], [2, BEANS, { offeredAt: 7 }])
    sends.run(HOME)
    expect(g.out.map((o) => o.offeredAt)).toEqual([1_000, 1_000])
    await answer(1, no('hub_unreachable', 'target_host_unreachable'))
    await answer(2, no('hub_unreachable', 'target_host_unreachable'))
    expect([row(1)!.offeredAt, row(2)!.offeredAt]).toEqual([undefined, 7])
    g.now += 5_000
    sends.run(HOME)
    await answer(1, no('hub_timeout'))
    expect(row(1)!.offeredAt).toBe(6_000)
  })

  it('does not go when that cannot be written', () => {
    const { sends, g, asked } = garden([1, ROSES])
    g.writable = false
    sends.run(HOME)
    expect(asked()).toEqual([])
  })

  it('is left out of a drain while it is out, with what follows it to the same target; the primary is told once it ended, and sends the rest', async () => {
    const { sends, answer, asked, g } = garden([1, ROSES], [2, ROSES], [3, BEANS, { mayGo: false }])
    expect([...sends.onTheWay(HOME)]).toEqual([])
    sends.run(HOME)
    expect([...sends.onTheWay(HOME)]).toEqual([1, 2])
    await answer(1, OK)
    expect([g.ended, asked(), [...sends.onTheWay(HOME)]]).toEqual([1, [1], []])
  })

  it('a later message to its target goes after it, or keeps its place behind it; one to another target does not wait', async () => {
    const { sends, answer, g } = garden([1, ROSES], [2, ROSES])
    expect(sends.behind(HOME, to(BEANS), 9_000)).toBeNull()
    let went: boolean | undefined
    // An id cut short names the same target.
    void sends.behind(HOME, to('troses'), 9_000)!.then((clear) => { went = clear })
    await answer(1, OK)
    expect(went).toBeUndefined()
    await answer(2, OK)
    expect(went).toBe(true)
    const again = garden([1, ROSES])
    const held = again.sends.behind(HOME, to(ROSES), 9_000)
    await again.answer(1, no('hub_unreachable', 'target_host_unreachable'))
    expect(await held).toBe(false)
    g.leads = false
    expect(sends.behind(HOME, to(ROSES), 9_000)).toBeNull()
  })
})
