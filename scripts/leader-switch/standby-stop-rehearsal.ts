/**
 * Stopping the standby copy from Settings > Remote Hosts (core/leader/switch/standby-stop.ts, routes/leader-hosts-setup.ts
 * POST /setup/stop, routes/switch-host-guard.ts), on real servers, with the takeover off (as every window leaves it today):
 *
 *   1. while the other machine holds the copy, turning its row off answers 409 standby_host and changes nothing;
 *   2. the stop reads back the other machine's takeover watch at the witnesses the leader reaches with no link (its
 *      newest note, which says `off`) and only then removes `standby` from the leader's config: 200, the page reads no
 *      standby and says it stopped (`standbyStop`); before the watch's first note it answers 409 and stops nothing;
 *   3. once stopped, no copy is kept: a second stop answers 409 no_standby, and the same row write goes through
 *      (then it is put back).
 *
 * It ends what the scenarios after it need (the copy), so it runs last.
 */
import type { HostsViewKit } from './hosts-view-rehearsal.js'

type Row = Record<string, unknown>

export async function standbyStopScenario(k: HostsViewKit, label: string): Promise<void> {
  const { c } = k
  const L = k.leader
  const alias = k.otherHost
  const PAGE = { 'sec-fetch-mode': 'cors' }
  const facts = async () => (await k.api(L, 'GET', '/api/leader-hosts')).json
  const before = await facts()
  if (!c.add(`${label}: ${alias} holds the leader's standby copy`, before?.standby?.host === alias, JSON.stringify(before?.standby)?.slice(0, 200))) return
  const hostsNow = async () => ((await k.api(L, 'GET', '/api/config')).json?.config?.hosts ?? {}) as Record<string, Row>
  const rows = await hostsNow()
  const off = (all: Record<string, Row>) => k.api(L, 'PUT', '/api/config', { hosts: { ...all, [alias]: { ...all[alias], enabled: false } } }, undefined, PAGE)

  const held = await off(rows)
  c.add(`${label}: turning ${alias} off while it holds the copy answers 409 standby_host`, held.status === 409 && held.json?.code === 'standby_host', `${held.status} ${JSON.stringify(held.json)}`)
  c.add(`${label}: ${alias}'s row is as it was`, JSON.stringify((await hostsNow())[alias]) === JSON.stringify(rows[alias]), JSON.stringify((await hostsNow())[alias]))

  // The stop: a 409 before the watch's first note (it leaves one each round that changes, and every 5 min), then 200.
  const refusals: string[] = []
  const r = await k.waitFor(`${label}: the stop to go through`, async () => {
    const s = await k.api(L, 'POST', '/api/leader-hosts/setup/stop', {})
    if (s.status === 200) return s
    refusals.push(`${s.status} ${s.json?.code}/${s.json?.readBack}`)
    if (s.status !== 409 || s.json?.code !== 'standby_unconfirmed') return s
    return null
  }, 420_000, 15_000).catch(() => null)
  if (refusals.length) k.log(`${label}: the stop answered before it went through: ${refusals.join('; ')}`)
  c.add(`${label}: the stop reads back ${alias}'s watch (off) and stops the copies (200)`, r?.status === 200 && r.json?.stopped === true && typeof r.json?.readBack === 'string', `${r?.status} ${JSON.stringify(r?.json)}; before: ${refusals.join('; ') || 'none'}`)
  const cfg = (await k.api(L, 'GET', '/api/config')).json?.config
  c.add(`${label}: the leader's config has no standby section, and keeps its witnesses`, cfg?.standby == null && Array.isArray(cfg?.leader_switch?.witnesses) && cfg.leader_switch.witnesses.length >= 3, JSON.stringify({ standby: cfg?.standby, witnesses: cfg?.leader_switch?.witnesses?.length }))
  const after = await facts()
  c.add(`${label}: the page reads no standby, and says the copy stopped`, after?.standby === null && after?.standbyStop?.stopped === true && after.standbyStop.host === alias, JSON.stringify({ standby: after?.standby, stop: after?.standbyStop }))
  const again = await k.api(L, 'POST', '/api/leader-hosts/setup/stop', {})
  c.add(`${label}: a second stop finds no copy (409 no_standby)`, again.status === 409 && again.json?.code === 'no_standby', `${again.status} ${JSON.stringify(again.json)}`)

  const now = await hostsNow()
  const free = await off(now)
  c.add(`${label}: the same row write goes through once the copy stopped`, free.status === 200, `${free.status} ${JSON.stringify(free.json)?.slice(0, 300)}`)
  const back = await k.api(L, 'PUT', '/api/config', { hosts: { ...(await hostsNow()), [alias]: now[alias] } }, undefined, PAGE)
  c.add(`${label}: ${alias}'s row put back as it was`, back.status === 200 && JSON.stringify((await hostsNow())[alias]) === JSON.stringify(now[alias]), `${back.status}`)
}
