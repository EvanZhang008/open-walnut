/**
 * While a leader switch runs from the leader's home, the host rows it needs keep their links
 * (core/leader/switch/switch-host-needs.ts, web/routes/switch-host-guard.ts), on real servers:
 *
 *   1. the switch command's source job stops right after its handover (kill point `after-handover`): its record is not
 *      ended, and the leader's server keeps answering;
 *   2. GET /api/leader-hosts names the other machine's row as what the switch needs (`switchNeeds`, the target);
 *   3. an edit of that row (its label only: harmless had it gone through) answers 409 switch_needs_host with the
 *      reason, and the row is as it was;
 *   4. the switch cancelled (`walnut leader switch --cancel`), the leader leads on, nothing is needed any more, and the
 *      same edit goes through; then the row is put back as it was (the section written whole, as the page does).
 */
import type { StandbyRecoveryKit } from './standby-recovery-rehearsal.js'

type Row = Record<string, unknown>

export async function switchHoldScenario(k: StandbyRecoveryKit, label: string): Promise<void> {
  const { c } = k
  const L = k.leader
  const O = k.other
  const alias = k.otherHost
  const rowOf = async (): Promise<Row | null> => ((await k.api(L, 'GET', '/api/config')).json?.config?.hosts?.[alias] ?? null) as Row | null
  const before = await rowOf()
  if (!c.add(`${label}: the leader's config has a row for ${alias}`, !!before, JSON.stringify(before))) return
  const edit = () => k.api(L, 'PUT', '/api/config', { hosts: { [alias]: { ...before, label: 'switch-hold probe' } } })

  await k.caughtUp(`${label} hold`)
  const first = await k.switchCmdWith(['--to', O.id], { WALNUT_LEADER_SWITCH_KILL_AT: 'after-handover' })
  // The kill point stops the job as it enters its stop: the record says handover or stop-source, the server still runs.
  const halted = first.code === 4 && (first.state?.step === 'handover' || first.state?.step === 'stop-source')
  c.add(`${label}: the source job stopped right after the handover (its record not ended)`, halted, `exit ${first.code}; step ${first.state?.step}`)
  if (!first.state) return
  try {
    if (!halted) return
    const facts = (await k.api(L, 'GET', '/api/leader-hosts')).json
    c.add(`${label}: the page names ${alias} as what the switch needs (its target)`, facts?.switchNeeds?.[alias]?.target === true, JSON.stringify(facts?.switchNeeds))
    const held = await edit()
    c.add(`${label}: an edit of ${alias}'s row while the switch runs answers 409 switch_needs_host with why`,
      held.status === 409 && held.json?.code === 'switch_needs_host' && /waits for the switch .* to end/.test(String(held.json?.error)), `${held.status} ${JSON.stringify(held.json)}`)
    const after = await rowOf()
    c.add(`${label}: ${alias}'s row is as it was`, JSON.stringify(after) === JSON.stringify(before), JSON.stringify(after))
  } finally {
    const cancel = await k.switchCmdWith(['--cancel'], {})
    c.add(`${label}: the stopped switch is cancelled and rolls back`, cancel.state?.step === 'rolled-back', `exit ${cancel.code}; step ${cancel.state?.step}; ${cancel.state?.rollbackWhy ?? ''}`)
  }
  await k.oneLeader(`${label} cancelled`, L)
  const facts = (await k.api(L, 'GET', '/api/leader-hosts')).json
  c.add(`${label}: once it ended, the switch needs nothing`, facts?.switchNeeds === null, JSON.stringify(facts?.switchNeeds))
  const free = await edit()
  c.add(`${label}: the same edit goes through once the switch ended`, free.status === 200, `${free.status} ${JSON.stringify(free.json).slice(0, 300)}`)
  // Put back as the page writes the section (whole: a merged write would keep the label), every other row as read.
  const all = ((await k.api(L, 'GET', '/api/config')).json?.config?.hosts ?? {}) as Record<string, Row>
  const back = await k.api(L, 'PUT', '/api/config', { hosts: { ...all, [alias]: before } }, undefined, { 'sec-fetch-mode': 'cors' })
  c.add(`${label}: ${alias}'s row put back as it was`, back.status === 200 && JSON.stringify(await rowOf()) === JSON.stringify(before), `${back.status}`)
}
