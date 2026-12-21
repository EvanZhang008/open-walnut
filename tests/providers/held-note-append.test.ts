/**
 * A task note's append while the Mac is away is held on the host for the Mac, never refused
 * (2026-12-21: in the first away window after the companion fix, task_note_write with an append was
 * the one call still refused: this host's Walnut server answered needs_leader, the companion took
 * nothing, and the daemon had no hold for it, so the session got an error).
 *
 * The real follower gateway (follower-gateway-core.ts, on the harness's fake sockets) asks the real
 * daemon hold (offline-host-core.ts holdWrite over a real journal store), as both daemon twins wire
 * it (holdForLeader): the companion leads and takes nothing, or nobody leads. An append is held and
 * the caller hears `held: true`; its retry is the same record; a replace this host refused stands;
 * and with a Mac that does not drain held-own-task (an older one) the refusal stands as before.
 * The Mac's replay of the record is tests/e2e/held-own-replay-e2e.test.ts.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { holdOptionsOf, type FollowerGatewayResponse } from '../../src/providers/follower-gateway-core.js'
import { MAC_DRAINS } from '../../src/core/offline-merge/apply-v2.js'
import { call, setup } from '../helpers/follower-gateway-harness.js'
import { JHOME, SID_A, TASK_B, cleanupJournalDirs, journalHost, journalTmpDir, jslice } from '../helpers/offline-journal-harness.js'

afterEach(() => cleanupJournalDirs())

/** This host's server's final refusal of the call, as local-calls.ts awayReply marks it. */
const refused: FollowerGatewayResponse = { ok: false, error: { code: 'needs_leader', message: 'Adding an entry to a task note needs your Mac.', detail: { final: true } } }
/** The companion's "took nothing" (backup-gateway.ts needsPrimary). */
const tookNothing: FollowerGatewayResponse = { ok: false, error: { code: 'hub_unreachable', message: '"task_note_write" needs the Walnut server, which is away.' } }
const APPEND = { id: TASK_B, mode: 'append', content: '- [DONE] the release notes shipped' }

/** A gateway whose hold is the real daemon hold of a host whose Mac drains `drains`. */
function rig(drains: string[] = [...MAC_DRAINS]) {
  const h = journalHost(journalTmpDir(), { now: Date.parse('2026-12-21T04:00:00Z') }, { drains })
  h.host.configure(jslice())
  const s = setup({ hold: (c, about) => h.host.holdWrite(c.home, c.callerSid, c.capability, c.payload, undefined, holdOptionsOf(about)) as FollowerGatewayResponse | null })
  /** One session call of task_note_write, refused finally by this host's server; the companion, when it leads, takes nothing. */
  const ask = (args: Record<string, unknown>, callId: string, o: { companion?: boolean } = {}) => {
    s.state.companion = o.companion !== false
    const respond = vi.fn()
    s.g.handOff(call({ home: JHOME, callerSid: SID_A, fallback: vi.fn(), payload: { name: 'task_note_write', args, callId } }), respond)
    // The relay id of the frame the gateway just sent this host's server.
    s.g.settle(s.sock, Number(s.sock.sent.at(-1)!.data.relayId), refused)
    if (s.state.companion) s.relayed.at(-1)!.answer(tookNothing)
    return respond.mock.calls[0]?.[0] as FollowerGatewayResponse | undefined
  }
  const ops = () => h.journal.records(JHOME).filter((r) => r.kind === 'op') as Array<{ op: string; args: Record<string, unknown>; held?: true; callId?: string; callerSid?: string }>
  return { s, ask, ops }
}

describe('a task note\'s append while the Mac is away is held on this host', () => {
  it('the companion leads and takes nothing: held, the caller hears held, its retry is the same record', () => {
    const r = rig()
    const first = r.ask(APPEND, 'oc-noteappend01_0001')
    expect(r.s.relayed.map((x) => x.call.payload.name)).toEqual(['task_note_write'])
    expect(first).toMatchObject({ ok: true, result: { held: true, op: 'task_note_write' } })
    // Kept as the call said, with when the session wrote it: the leader dates the entry at its replay.
    expect(r.ops()).toEqual([expect.objectContaining({ op: 'task_note_write', held: true, callId: 'oc-noteappend01_0001', callerSid: SID_A })])
    const kept = r.ops()[0]!.args
    expect(kept).toMatchObject({ id: TASK_B, mode: 'append' })
    expect(String(kept.content)).toMatch(/^- \[DONE\] the release notes shipped\n\n\(written \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z on this host while the Walnut server was away\)$/)
    // The CLI sends the call again (its answer was lost): answered from the first record, not written twice.
    expect(r.ask(APPEND, 'oc-noteappend01_0001')).toMatchObject({ ok: true, result: { held: true } })
    expect(r.ops()).toHaveLength(1)
  })

  it('nobody leads: held the same way, never relayed', () => {
    const r = rig()
    expect(r.ask(APPEND, 'oc-noteappend02_0001', { companion: false })).toMatchObject({ ok: true, result: { held: true, op: 'task_note_write' } })
    expect(r.s.relayed).toEqual([])
    expect(r.ops()).toHaveLength(1)
  })

  it('a replace this host refused is not held: the refusal stands', () => {
    const r = rig()
    for (const args of [{ id: TASK_B, content: '# Plan\nShip it.' }, { id: TASK_B, mode: 'replace', content: '# Plan\nShip it.' }]) {
      expect(r.ask(args, `oc-notereplace${r.s.holds.length}_0001`)).toEqual(refused)
    }
    expect(r.ops()).toEqual([])
  })

  it('a Mac that does not drain held-own-task (an older one) hears the refusal as before', () => {
    const r = rig(MAC_DRAINS.filter((k) => k !== 'held-own-task'))
    expect(r.ask(APPEND, 'oc-noteappend03_0001')).toEqual(refused)
    expect(r.ask(APPEND, 'oc-noteappend04_0001', { companion: false })).toEqual(refused)
    expect(r.ops()).toEqual([])
  })
})
