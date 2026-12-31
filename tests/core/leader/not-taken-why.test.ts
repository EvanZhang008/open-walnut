/**
 * Every call the cloud companion takes nothing of says why, as a code of one closed list
 * (src/core/leader/not-taken-why.ts): in `detail.why` for the daemon that asked, and on the
 * companion's own line. 2026-12: 14 sends held in one morning read the same in both logs, though a
 * field only the Mac takes, a stopped target and an unreachable host ask for different fixes.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createBackupGateway, type BackupGatewayDeps, type GatewayRequestFrame } from '../../../src/core/leader/backup-gateway.js'
import { isNotTakenWhy, notTakenForLog, NOT_TAKEN_WHY } from '../../../src/core/leader/not-taken-why.js'
import type { BackupLeader } from '../../../src/core/leader/backup-leader.js'
import { log } from '../../../src/logging/index.js'

const W = 'wprimary0001'
const CALLER = 'aaaaaaaa-1111-4111-8111-111111111111'
const LIVE = 'bbbbbbbb-0000-4000-8000-000000000001'

afterEach(() => vi.restoreAllMocks())

/** One call from a session on devbox: what the daemon is sent back, and the companion's own line. */
async function ask(payload: Record<string, unknown>, o: { leads?: Record<string, number>; deps?: Partial<BackupGatewayDeps>; frame?: Partial<GatewayRequestFrame>; linkFails?: boolean; hostAnswer?: Record<string, unknown> } = {}) {
  const leads = o.leads ?? { devbox: 2, oldbox: 2 }
  const answers: Array<Record<string, any>> = []
  const infos = vi.spyOn(log.leader, 'info')
  const gw = createBackupGateway({
    leader: { leadFor: (h: string) => (leads[h] ? { walnutId: W, epoch: leads[h] } : null), lostHost: () => {} } as unknown as BackupLeader,
    request: async (_host, cmd, params) => { if (cmd === 'gateway-result') answers.push(params); else if (o.linkFails) throw new Error('the link failed'); return (cmd !== 'gateway-result' && o.hostAnswer) || { ok: true, result: {} } },
    sessions: async () => [
      { id: LIVE, host: 'oldbox', task_id: 'mtasklive-0002', title: 'Runs', process_status: 'idle' },
      { id: 'bbbbbbbb-0000-4000-8000-000000000003', host: 'local', task_id: 'mtaskhome-0004', title: 'On the Mac', process_status: 'idle' },
      { id: 'bbbbbbbb-0000-4000-8000-000000000002', host: 'oldbox', task_id: 'mtaskstop-0003', title: 'Stopped', process_status: 'stopped' },
    ],
    findTask: async (ref) => ({ 'mtaskhome-0004': { id: ref, title: 'Sort the seed trays' }, 'mtasklive-0002': { id: ref, title: 'Count the seed trays' }, 'mtaskstop-0003': { id: ref, title: 'Label the seed trays' } }[ref] ?? null),
    executeOp: async () => ({ ok: true, result: {} }),
    ...o.deps,
  })
  await gw.handle('devbox', { relayId: 7, capability: 'tools.call', callerSid: CALLER, payload, walnutId: W, epoch: 2, ...o.frame })
  expect(answers).toHaveLength(1)
  const said = infos.mock.calls.filter(([m]) => m === 'backup leader: answered a host').at(-1)?.[1] as Record<string, unknown>
  return { answer: answers[0]!, said }
}
const send = (args: Record<string, unknown>) => ({ name: 'task_send', args: { text: 'please count the trays', ...args } })

describe('the companion says why it took nothing of a send', () => {
  it.each([
    ['an answer to a request nobody here holds', send({ in_reply_to: 'rq-0a0a0a0a0a0a' }), {}, { why: 'answer_not_held' }],
    ['fields only the Mac takes, by name', send({ to: 'mtasklive-0002', evidence: 'the tray ledger', score: { useful: 9 } }), {}, { why: 'primary_fields', fields: ['evidence', 'score'] }],
    ['a target with no running session', send({ to: 'mtaskstop-0003' }), {}, { why: 'no_running_session' }],
    ['a stopped target its host did not start', send({ to: 'mtaskstop-0003' }), { deps: { startsStoppedOn: async () => true }, hostAnswer: { ok: false, error: 'not started', errorKind: 'needs_leader', detail: { why: 'not_started' } } }, { why: 'target_not_started' }],
    ['a target whose host is not linked', send({ to: 'mtasklive-0002' }), { leads: { devbox: 2 } }, { why: 'target_host_unreachable', targetHost: 'oldbox' }],
    ['a target on the Mac itself', send({ to: 'mtaskhome-0004' }), {}, { why: 'target_on_primary' }],
    ['a host it does not lead', send({ to: 'mtasklive-0002' }), { frame: { epoch: 9 } }, { why: 'not_leading' }],
  ] as const)('%s', async (_what, payload, o, why) => {
    const { answer, said } = await ask(payload, o as never)
    expect(answer).toMatchObject({ relayId: 7, errorCode: 'hub_unreachable', detail: why })
    expect(said).toMatchObject({ op: 'task_send', ok: false, code: 'hub_unreachable', ...why })
    // Codes and argument names only: no words, title or value of the call.
    expect(JSON.stringify(said)).not.toMatch(/tray|useful/)
  })

  it('a host whose link failed is named too', async () => {
    const { answer, said } = await ask(send({ to: 'mtasklive-0002' }), { linkFails: true })
    expect(answer).toMatchObject({ errorCode: 'hub_unreachable', detail: { why: 'target_host_unreachable', targetHost: 'oldbox' } })
    expect(said).toMatchObject({ why: 'target_host_unreachable', targetHost: 'oldbox' })
  })

  it('a call it answers carries none, and other refusals keep their own code', async () => {
    const ok = await ask(send({ to: LIVE }))
    expect(ok.said).toMatchObject({ ok: true })
    expect(ok.said).not.toHaveProperty('why')
    const unknown = await ask(send({ to: 'mtasknone-0009' }))
    expect(unknown.said).toMatchObject({ ok: false, code: 'unknown_peer' })
    expect(unknown.said.why).toBeUndefined()
  })

  it('an op it does not run, and one its own API refuses for want of the Mac', async () => {
    expect((await ask({ name: 'host_load', args: {} })).said).toMatchObject({ why: 'op' })
    const api = await ask({ name: 'task_get', args: { id: 'x' } }, { deps: { executeOp: async () => ({ ok: false, status: 503, code: 'needs_leader', message: 'words' }) } })
    expect(api.said).toMatchObject({ ok: false, code: 'internal', api: 'needs_leader' })
  })

  it('its line repeats a listed code only, never what another answer put in detail.why', () => {
    expect(notTakenForLog({ why: 'Count the seed trays', fields: ['x'] })).toEqual({})
    expect(notTakenForLog({ why: 'toString' })).toEqual({})
    expect(notTakenForLog(undefined)).toEqual({})
  })
})

describe('the list is closed', () => {
  const source = fs.readFileSync(path.join(process.cwd(), 'src/core/leader/backup-gateway.ts'), 'utf8')
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
  /** The first argument of each call of needsPrimary and notTaken, as written (their own declarations left out). */
  const given = [...code.matchAll(/(?<!function )\b(?:needsPrimary|notTaken)\(\s*([^,)]+)[,)]/g)].map((m) => m[1]!.trim())
    // needsPrimary's own call hands on the code it was given.
    .filter((a) => a !== 'why')

  it('every needsPrimary() and notTaken() names a code from it, and no code is left unused', () => {
    expect(given.length).toBeGreaterThanOrEqual(15)
    expect(given.filter((a) => !/^'\w+'$/.test(a) || !isNotTakenWhy(a.slice(1, -1))), 'name a code of not-taken-why.ts, written out').toEqual([])
    expect(Object.keys(NOT_TAKEN_WHY).filter((k) => !given.includes(`'${k}'`)), 'a listed code nothing gives any more: drop it').toEqual([])
    for (const [k, what] of Object.entries(NOT_TAKEN_WHY)) expect(what.says, k).toMatch(/\w+ \w+ \w+/)
  })

  it('each says how its cause passes: only what another host\'s link or lead, or a moment, holds up is asked again', () => {
    const by = (passes: string) => Object.entries(NOT_TAKEN_WHY).filter(([, w]) => w.passes === passes).map(([k]) => k).sort()
    expect(by('soon')).toEqual(['led_ask_not_now', 'target_host_judged', 'target_host_unreachable', 'target_lead_lost'])
    expect(by('leader')).toEqual(['not_leading'])
    expect(by('no')).toHaveLength(Object.keys(NOT_TAKEN_WHY).length - 5)
  })

  it('no answer of the gateway takes nothing without a code', () => {
    // The one place that builds a `hub_unreachable`: notTaken itself.
    expect(code.match(/'hub_unreachable'/g)).toHaveLength(1)
  })
})
