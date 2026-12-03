/**
 * Stopping the standby copy from Settings > Remote Hosts (core/leader/switch/standby-stop.ts, routes/leader-hosts-setup.ts
 * POST /setup/stop, routes/switch-host-guard.ts), on real servers, with the takeover off (as every window leaves it today):
 *
 *   1. while the other machine holds the copy, turning its row off answers 409 standby_host and changes nothing;
 *   2. a stop confirmed for another host answers 409 standby_moved and does nothing; with no watch on the other
 *      machine (the shared world's daemon finds no `walnut` on its PATH, so it starts none) the stop answers 409
 *      standby_unconfirmed (no-note) and stops nothing;
 *   3. its watch started there as a service runs it (`walnut leader watch`, machine-ops.ts startWatch), the stop reads
 *      it back at the witnesses the leader reaches with no link (its newest note, which says `off`) and only then
 *      removes `standby` from the leader's config: 200, the page reads no standby and says it stopped (`standbyStop`);
 *   4. once stopped, no copy is kept: a second stop answers 409 no_standby, and the same row write goes through
 *      (then it is put back).
 *
 * It ends what the scenarios after it need (the copy), so it runs last.
 */
import type { HostsViewKit } from './hosts-view-rehearsal.js'

type Row = Record<string, unknown>

/** The other machine's standby watch, started by the rehearsal as a service would run it. */
export interface RehearsalWatch { text(): Promise<string>; end(): Promise<void> }

export interface StandbyStopKit extends HostsViewKit {
  startWatch(): Promise<RehearsalWatch>
}

export async function standbyStopScenario(k: StandbyStopKit, label: string): Promise<void> {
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

  // A stop confirmed for another host (a page read before the copy moved): refused, nothing done.
  const moved = await k.api(L, 'POST', '/api/leader-hosts/setup/stop', { host: `${alias}-elsewhere` })
  c.add(`${label}: a stop confirmed for another host than ${alias} answers 409 standby_moved and does nothing`,
    moved.status === 409 && moved.json?.code === 'standby_moved' && (await facts())?.standby?.host === alias, `${moved.status} ${JSON.stringify(moved.json)?.slice(0, 300)}`)
  // No watch of this scenario runs there yet: nothing shows a takeover will not start from the copy, so nothing stops.
  // Run alone, the world holds no note of that watch (no-note); in a full run an earlier scenario may have left an old
  // one (stale), or a watch still running there, whose fresh note says off: then the stop goes through at once.
  const blind = await k.api(L, 'POST', '/api/leader-hosts/setup/stop', { host: alias })
  if (blind.status === 200) {
    k.log(`${label}: a watch an earlier scenario left on ${alias} answered (off), so the stop went through at once; the check with no watch runs with --only hosts-view,standby-stop`)
    c.add(`${label}: the stop reads back the watch an earlier scenario left on ${alias} (off) and stops the copies (200)`,
      blind.json?.stopped === true && typeof blind.json?.readBack === 'string', `${blind.status} ${JSON.stringify(blind.json)?.slice(0, 300)}`)
    await afterStop(k, label, facts)
  } else {
    c.add(`${label}: with nothing showing ${alias}'s watch is off (no note, or only an old one), the stop answers 409 standby_unconfirmed and stops nothing`,
      blind.status === 409 && blind.json?.code === 'standby_unconfirmed' && ['no-note', 'stale'].includes(blind.json?.readBack) && (await facts())?.standby?.host === alias, `${blind.status} ${JSON.stringify(blind.json)?.slice(0, 300)}`)
    const watch = await k.startWatch()
    try {
      await stopWithWatch(k, label, watch, facts)
    } finally {
      await watch.end()
    }
  }

  const now = await hostsNow()
  const free = await off(now)
  c.add(`${label}: the same row write goes through once the copy stopped`, free.status === 200, `${free.status} ${JSON.stringify(free.json)?.slice(0, 300)}`)
  const back = await k.api(L, 'PUT', '/api/config', { hosts: { ...(await hostsNow()), [alias]: now[alias] } }, undefined, PAGE)
  c.add(`${label}: ${alias}'s row put back as it was`, back.status === 200 && JSON.stringify((await hostsNow())[alias]) === JSON.stringify(now[alias]), `${back.status}`)
}

async function stopWithWatch(k: StandbyStopKit, label: string, watch: RehearsalWatch, facts: () => Promise<any>): Promise<void> {
  const { c } = k
  const L = k.leader
  const alias = k.otherHost
  // The stop: a 409 before the watch's first note (it leaves one each round that changes, and every 5 min), then 200.
  const refusals: string[] = []
  const r = await k.waitFor(`${label}: the stop to go through`, async () => {
    const s = await k.api(L, 'POST', '/api/leader-hosts/setup/stop', { host: alias })
    if (s.status === 200) return s
    refusals.push(`${s.status} ${s.json?.code}/${s.json?.readBack}`)
    if (s.status !== 409 || s.json?.code !== 'standby_unconfirmed') return s
    return null
  }, 420_000, 15_000).catch(() => null)
  if (refusals.length) k.log(`${label}: the stop answered before it went through: ${refusals.join('; ')}`)
  c.add(`${label}: the stop reads back ${alias}'s watch (off) and stops the copies (200)`, r?.status === 200 && r.json?.stopped === true && typeof r.json?.readBack === 'string',
    `${r?.status} ${JSON.stringify(r?.json)}; before: ${refusals.join('; ') || 'none'}; the watch's last lines: ${(await watch.text()).trim().split('\n').slice(-3).join(' | ').slice(0, 400)}`)
  await afterStop(k, label, facts)
}

/** Once the stop went through: no standby in the config, the page says it stopped, a second stop finds no copy. */
async function afterStop(k: StandbyStopKit, label: string, facts: () => Promise<any>): Promise<void> {
  const { c } = k
  const L = k.leader
  const alias = k.otherHost
  const cfg = (await k.api(L, 'GET', '/api/config')).json?.config
  c.add(`${label}: the leader's config has no standby section, and keeps its witnesses`, cfg?.standby == null && Array.isArray(cfg?.leader_switch?.witnesses) && cfg.leader_switch.witnesses.length >= 3, JSON.stringify({ standby: cfg?.standby, witnesses: cfg?.leader_switch?.witnesses?.length }))
  const after = await facts()
  c.add(`${label}: the page reads no standby, and says the copy stopped`, after?.standby === null && after?.standbyStop?.stopped === true && after.standbyStop.host === alias, JSON.stringify({ standby: after?.standby, stop: after?.standbyStop }))
  const again = await k.api(L, 'POST', '/api/leader-hosts/setup/stop', { host: alias })
  c.add(`${label}: a second stop finds no copy (409 no_standby)`, again.status === 409 && again.json?.code === 'no_standby', `${again.status} ${JSON.stringify(again.json)}`)
}
