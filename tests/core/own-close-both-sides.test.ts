/**
 * The host and the cloud companion never read one call two ways (round 1 review of the held close,
 * finding 3: the companion answered "held by its host" for a call no journal held, and a call the
 * host did not see as a close was completed by the companion at once). Both read a call by one rule
 * (ops/close-call.ts), each resolving the task on its own data as the server does.
 *
 *   same samples  every generated sample (tests/helpers/close-call-samples.ts) the op executor reads
 *                 as a close of the caller's own task is held by the host's real holdOwnClose and
 *                 refused by the real companion; every other one is held by neither and run by the
 *                 companion; a bulk call's rest after the host took its own rows is run there
 *   not held      a call the companion reads as an own close that the host did not hold (its copy
 *                 lacks the session, or names the task otherwise) is refused with the truth: not
 *                 completed, nothing saved, close it again once the Walnut server answers; the host's
 *                 hold after that refusal holds nothing, so the caller hears exactly that
 */
import { afterEach, describe, expect, it } from 'vitest'
import { MAC_DRAINS } from '../../src/core/offline-merge/apply-v2.js'
import { createBackupGateway, type BackupGatewayDeps, type GatewayRequestFrame } from '../../src/core/leader/backup-gateway.js'
import type { BackupLeader } from '../../src/core/leader/backup-leader.js'
import { matchIdRef } from '../../src/lib/id-ref.js'
import { holdOptionsOf } from '../../src/providers/follower-gateway-core.js'
import { JHOME, SID_A, TASK_A, TASK_B, cleanupJournalDirs, journalHost, journalTmpDir, jslice } from '../helpers/offline-journal-harness.js'
import { closeSamples, executorCloses } from '../helpers/close-call-samples.js'

afterEach(() => cleanupJournalDirs())

const W = 'wprimary0001'
const COMPANION_TASKS = [{ id: TASK_A, title: 'Leader work' }, { id: TASK_B, title: 'Worker: build the page' }]

function host(slice = jslice()) {
  const h = journalHost(journalTmpDir(), { now: Date.parse('2026-12-08T03:10:00Z') }, { drains: [...MAC_DRAINS] })
  h.host.configure(slice)
  return h
}

/** The real companion gateway over a copy holding TASK_A and TASK_B, the caller's session of TASK_A. */
function companion() {
  const leader = { leadFor: () => ({ walnutId: W, epoch: 2 }), lostHost: () => {} } as unknown as BackupLeader
  const sent: Array<{ cmd: string; params: Record<string, any> }> = []
  const ran: string[] = []
  const deps: BackupGatewayDeps = {
    leader,
    request: async (_h, cmd, params) => { sent.push({ cmd, params }); return { ok: true } },
    sessions: async () => [{ id: SID_A, host: 'devbox', task_id: TASK_A, title: 'Leader work', process_status: 'running' }],
    findTask: async (ref) => {
      const hits = matchIdRef(COMPANION_TASKS, ref)
      return hits.length === 1 ? hits[0]! : hits.length > 1 ? { ambiguous: hits.length } : null
    },
    executeOp: async (name) => { ran.push(name); return { ok: true, result: { name } } },
  }
  const gw = createBackupGateway(deps)
  const call = async (name: string, args: Record<string, unknown>) => {
    const frame: GatewayRequestFrame = {
      relayId: 7, capability: 'tools.call', callerSid: SID_A, payload: { name, args }, walnutId: W, epoch: 2,
      caller: { taskId: TASK_A, title: 'Leader work', host: 'devbox' }, holdsOwnCloses: true,
    }
    await gw.handle('devbox', frame)
    return { answer: sent.filter((s) => s.cmd === 'gateway-result').at(-1)!.params, ran: [...ran] }
  }
  return { call }
}

/** Whether the executor reads the call as a close of TASK_A, each reference resolved as the server resolves it. */
function executorClosesOwn(name: string, args: Record<string, unknown>): boolean {
  return (executorCloses(name, args) ?? []).some((ref) => { const hits = matchIdRef(COMPANION_TASKS, ref); return hits.length === 1 && hits[0]!.id === TASK_A })
}

const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T

describe('the host and the companion read every sample the one way the executor does', () => {
  it('an own close is held by the host and refused by the companion; anything else is held by neither and run by the companion', async () => {
    const wrong: string[] = []
    let owns = 0
    for (const s of closeSamples(TASK_A, TASK_B)) {
      const want = executorClosesOwn(s.name, s.args)
      const h = host()
      const held = h.host.holdOwnClose(JHOME, SID_A, 'tools.call', { name: s.name, args: clone(s.args), callId: 'oc-bothsides0001_01' })
      const c = await companion().call(s.name, clone(s.args))
      const refused = c.answer.errorCode === 'hub_unreachable'
      if (want) owns++
      if (!!held !== want) wrong.push(`${s.label}: the executor ${want ? 'closes' : 'does not close'} the caller's own task, the host ${held ? 'holds' : 'does not hold'} it`)
      if (refused !== want) wrong.push(`${s.label}: the executor ${want ? 'closes' : 'does not close'} the caller's own task, the companion ${refused ? 'refuses' : 'runs'} it`)
      if (held && held.held.ok !== true) wrong.push(`${s.label}: the host's hold failed: ${JSON.stringify(held.held)}`)
      // What the host sends on after its own rows: the companion runs it.
      if (held?.rest) {
        const rest = await companion().call(s.name, clone(held.rest.args as Record<string, unknown>))
        if (rest.answer.errorCode !== undefined) wrong.push(`${s.label}: the companion refuses the rest the host sent on: ${JSON.stringify(rest.answer)}`)
      }
      cleanupJournalDirs()
    }
    expect(wrong).toEqual([])
    expect(owns, 'the samples hold own closes').toBeGreaterThan(40)
  })
})

describe('a call the host did not hold is refused by the companion with the truth', () => {
  const truthful = (words: string) => {
    expect(words).toContain(`closes this session's own task ${TASK_A}`)
    expect(words).toMatch(/^Not completed: /)
    expect(words).toContain('nothing was saved')
    expect(words).toContain('Complete the task again once the Walnut server answers')
    expect(words).not.toMatch(/held by its host|is held|do not (?:retry|resend|complete it again)/i)
  }

  it('the host\'s copy lacks the session: no hold before or after the companion\'s refusal, and the refusal says nothing was saved', async () => {
    const h = host(jslice({ sessions: [] }))
    const args = { id: TASK_A, result: 'Shipped the docs page' }
    expect(h.host.holdOwnClose(JHOME, SID_A, 'tools.call', { name: 'task_complete', args: clone(args) })).toBeNull()
    const c = await companion().call('task_complete', clone(args))
    expect(c.answer).toMatchObject({ errorCode: 'hub_unreachable' })
    expect(c.ran).toEqual([])
    truthful(String(c.answer.error))
    // The daemon offers the refusal to its hold (daemon-standalone.ts heldOr): nothing to hold, the caller hears the companion.
    for (const about of [undefined, 'nobody_leads', 'kept_local'] as const) {
      expect(h.host.holdWrite(JHOME, SID_A, 'tools.call', { name: 'task_complete', args: clone(args) }, undefined, holdOptionsOf(about)), String(about)).toBeNull()
    }
    expect((h.journal.records(JHOME) as unknown as Array<Record<string, unknown>>).filter((r) => r.held === true)).toEqual([])
  })

  it('the host\'s copy names the task otherwise (a start two of its tasks share): the companion refuses with the truth', async () => {
    const h = host(jslice({ tasks: [{ id: TASK_A, title: 'Leader work', phase: 'IN_PROGRESS', project: 'Acme' }, { id: `${TASK_A}9`, title: 'Look-alike', phase: 'IN_PROGRESS', project: 'Acme' }] }))
    const args = { id: TASK_A.slice(0, 10) }
    expect(h.host.holdOwnClose(JHOME, SID_A, 'tools.call', { name: 'task_complete', args: clone(args) })).toBeNull()
    const c = await companion().call('task_complete', clone(args))
    expect(c.ran).toEqual([])
    truthful(String(c.answer.error))
  })
})
