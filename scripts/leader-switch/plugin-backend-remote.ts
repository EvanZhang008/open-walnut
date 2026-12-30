/**
 * The scenario `plugin-backend-remote` (remote-rehearsal.ts; docs/reference/leader-switch.md, "Plugin backends on another
 * machine"): a plugin's backend placed on the other machine of the world (the experiment `plugin_backend_on_host`), the
 * leader's host replica there running it, with every machine's files read on that machine (machine-io.ts ioAt) and the
 * lease at its real length. In rehearsal (a) the other machine is a folder of this computer, in (b) another computer.
 *
 *   flag off     a "Runs on" choice moves nothing: nothing is placed, the plugin runs on the leader, no row;
 *   placed       the installed relay stand-in (its code installed on that machine by hand, as a person does): the machine's
 *                replica reports it live, the leader holds it and does not run it, never two runners at any sample;
 *   built-in     the tracker keeps its sign-in in its settings, which never leave the leader: refused there, with the words;
 *   sends        one send from the placed plugin reaches the stand-in once, asked again with the same id it is not sent again,
 *                and the leader's ledger says sent;
 *   moved back   the stage words the row shows, the plugin stopped there and confirmed before it starts here;
 *   cut off      every link between the two machines cut at once (a silent drop), the lease at its real length: when the
 *                replica stops the plugin, when the leader starts it, and the gap between them on the run's measured clock offset;
 *                a send attempted there meanwhile is held and never sent twice; after the link is back, where the plugin runs;
 *   one-way cut  REHEARSAL_PLUGIN_ONE_WAY=<link of the world> cuts that one link (a single proxy) and measures the same.
 *
 * The other machine never led, so it signs in on its own (a plugin placed on a machine that led before reads its handed-over
 * home: plugin-backend-rehearsal.ts, the one-box console world). The leader is stopped and started again with the knobs
 * that let its host-server manager run a follower on that machine (a tree of its own, its own root: kit's hostingOn), and
 * once more at the end with everything as the world had it. Fake data only; nothing outside the rehearsal's roots.
 */
import path from 'node:path'
import type { Checks } from './rehearsal.js'
import { ioAt } from './machine-io.js'
import type { RemoteWorld } from './remote-world.js'
import type { Machine } from './world.js'
import { RELAY_ID, recordVia, reportVia, sleep, startStandIns, until } from './plugin-backend-world.js'
import { BeatWatch, beatFile, assertLive, heldOnOther, hostingOn, hostView, installRelayCode, json, leaderApi, ms, placementNow, replicaDataDir, runsOnOneClock, sampleRunners, text, watchRow, type Scene } from './plugin-backend-remote-kit.js'
import { gapMs, latestRun, overlaps } from './plugin-backend-remote-timing.js'
import { cutOff } from './plugin-backend-remote-cut.js'

const LABEL = 'plugin-backend-remote'

/** What the scenario takes from remote-rehearsal.ts's context. */
export interface Kit {
  c: Checks
  w: RemoteWorld
  roles: { leader: Machine; other: Machine }
  log: (s: string) => void
  times: Record<string, string>
}

/** The whole scenario ends by itself after this: a stuck wait must not hold the machines of the world indefinitely. The limit leaves ample room for a normal run. */
export const SCENARIO_DEADLINE_MS = 60 * 60_000

export async function pluginBackendRemote(x: Kit): Promise<void> {
  const { c, w } = x
  const L = x.roles.leader
  const O = x.roles.other
  // A machine that led before reads its handed-over home for the plugin (plugin-backend-rehearsal.ts runs that one-box): not this scenario.
  const former = await ioAt(L.home).op('formerLeaderHosts', L.home)
  if (former.includes(O.id)) { c.add(`${LABEL}: not run here: ${O.id} led before, so a plugin placed there reads its handed-over home (the one-box console rehearsal, plugin-backend-rehearsal.ts, covers that); this one places it on a machine that never led`, true, `former leaders of ${L.id}'s home: ${former.join(', ')}`); return }
  // The relay stand-in is reversed to the other computer under its number there: a port no OS hands out on either (two machines).
  const stand = await startStandIns({ loopback: true, ...(w.kind === 'two-machines' && w.reversePort ? { relayPort: await w.reversePort('the plugin relay stand-in') } : {}) })
  const hold: { restore?: () => Promise<void> } = {}
  const mends: Array<() => void> = []
  let scene = null as Scene | null
  let deadline: NodeJS.Timeout | undefined
  try {
    const body = (async () => {
      // A process on the other computer reaches the stand-in at the same port through a tunnel.
      if (w.kind === 'two-machines') await w.reverse(Number(new URL(stand.relayUrl).port))
      await hostingOn(w, L, O, { service_url: stand.relayUrl }, hold)
      const api = leaderApi(w, L)
      const s: Scene = {
        c, w, L, O, api, stand, times: x.times, log: x.log, mends, dead: false,
        here: new BeatWatch(beatFile(L.home)), there: new BeatWatch(''),
        relay: (method, p, body) => w.api(L, method, `/api/plugins/${RELAY_ID}${p}`, body),
        runOn: (plugin, host) => w.api(L, 'PUT', `/api/plugin-runtime/${plugin}/jobs/run-on`, { runOn: host }),
        leaderPid: () => w.side(L).runningPid(),
      }
      scene = s
      if (await prepare(s)) {
        if (await place(s)) {
          await sends(s)
          await movedBack(s)
          await cutOffPhase(s)
        }
      }
    })()
    // The scenario's own deadline: it jumps to the end below, which puts the world back whatever the body was waiting for.
    const over = new Promise<never>((_, reject) => { deadline = setTimeout(() => reject(new Error(`the scenario passed its deadline of ${SCENARIO_DEADLINE_MS / 60_000} minutes`)), SCENARIO_DEADLINE_MS) })
    body.catch(() => {})
    await Promise.race([body, over])
  } catch (err) {
    c.add(`${LABEL}: ran to its end`, false, err instanceof Error ? err.stack ?? err.message : String(err))
  } finally {
    clearTimeout(deadline)
    if (scene) scene.dead = true
    // Every link mended and the leader as the world had it, on every path (a throw, the deadline).
    for (const mend of mends) { try { mend() } catch { /* a proxy already closed */ } }
    try {
      await w.api(L, 'PUT', `/api/plugin-runtime/${RELAY_ID}/jobs/run-on`, { runOn: '' }).catch(() => null)
      await w.api(L, 'PUT', `/api/host-servers/${O.id}`, { enabled: false }).catch(() => null)
      await sleep(5_000)
      if (hold.restore) await hold.restore()
      c.add(`${LABEL}: the world is as it was (the leader started again with its own environment, its config, files and ${O.id}'s row put back)`, true, hold.restore ? 'restored' : 'nothing had been changed yet')
    } catch (err) {
      c.add(`${LABEL}: the world is as it was`, false, err instanceof Error ? err.stack ?? err.message : String(err))
    }
    await stand.close().catch(() => {})
  }
}

/** The follower on the other machine up, the flag off: a pick moves nothing. False: the rest cannot run. */
async function prepare(s: Scene): Promise<boolean> {
  const { c, O, api } = s
  assertLive(s)
  const put = await api('PUT', `/api/host-servers/${O.id}`, { enabled: true })
  const dataDir = await until(async () => {
    const v = await hostView(s)
    return v?.phase === 'running' && v.program === 'replica' ? replicaDataDir(O) : null
  }, 300_000, 2_000)
  if (!c.add(`${LABEL}: the leader's manager runs its replica on ${O.id}, which keeps its data in a dir of its own`, put.status < 300 && !!dataDir, `put ${put.status}; data dir ${dataDir}; view ${json(await hostView(s), 500)}`)) return false
  s.there = new BeatWatch(beatFile(dataDir!))
  await s.here.poll()
  const baseline = await s.relay('GET', '/whoami')
  const leaderPid = await s.leaderPid()
  // Flag off: a "Runs on" choice is only the jobs' meaning; nothing moves, nothing is placed, no row.
  const pick = await s.runOn(RELAY_ID, O.id)
  await sleep(20_000)
  const after = await s.relay('GET', '/whoami')
  const row = (await api('GET', `/api/plugin-runtime/${RELAY_ID}/runs-on`)).json as { applies?: boolean; placedElsewhere?: boolean; options?: unknown[] } | null
  const report = await reportVia(api, O.id)
  c.add(`${LABEL}: flag off: "Runs on ${O.id}" moves nothing: the leader runs the relay, ${O.id}'s replica loads none, the row places nothing`,
    pick.status === 200 && baseline.json?.pid === leaderPid && after.json?.pid === leaderPid && !report && row?.placedElsewhere !== true && s.stand.sends().length === 0,
    `put ${pick.status}; whoami ${baseline.json?.pid} -> ${after.json?.pid} (leader ${leaderPid}); report ${json(report)}; row applies ${row?.applies} placedElsewhere ${row?.placedElsewhere} options ${row?.options?.length ?? 0}; sends ${s.stand.sends().length}`)
  await s.runOn(RELAY_ID, '')
  return true
}

/** Check 1: the code gap, Automatic, the built-in's refusal, then the pick: placed there, held here, never two runners. */
async function place(s: Scene): Promise<boolean> {
  const { c, O, api } = s
  assertLive(s)
  const on = await api('PUT', '/api/config', { experimental: { plugin_backend_on_host: true } })
  const greyed = await until(async () => {
    const r = await api('GET', `/api/plugin-runtime/${RELAY_ID}/runs-on`)
    const row = ((r.json?.options ?? []) as Array<{ key?: string; enabled?: boolean; detail?: string }>).find((o) => o.key === O.id)
    return row && row.enabled === false && /Its code is not on/.test(row.detail ?? '') ? row : null
  }, 180_000, 2_000)
  const codeless = greyed ? await s.runOn(RELAY_ID, O.id) : null
  const stays = (await placementNow(s)).rec?.state
  c.add(`${LABEL}: code gap: ${O.id} does not hold the relay's code, so picking it is refused with the reason, and the relay keeps running on ${s.L.id}`,
    on.status < 300 && !!greyed && codeless?.status === 400 && /Its code is not on/.test(JSON.stringify(codeless.json)) && stays === 'active', `row ${json(greyed)}; put ${codeless?.status}; ${json(codeless?.json, 200)}; leader's record ${stays}`)
  if (!greyed) return false
  // A person installs the relay on that machine by hand: its code goes into its replica's own plugins folder.
  const dataO = (await replicaDataDir(O))!
  await installRelayCode(dataO)
  await until(async () => {
    const r = await api('GET', `/api/plugin-runtime/${RELAY_ID}/runs-on`)
    return ((r.json?.options ?? []) as Array<{ key?: string; enabled?: boolean }>).find((o) => o.key === O.id)?.enabled ? true : null
  }, 180_000, 2_000)
  await sleep(5_000)
  const who = await s.relay('GET', '/whoami')
  c.add(`${LABEL}: automatic: with ${O.id} up and fitting, the relay stays on ${s.L.id} (Automatic never picks a machine that never led)`, who.json?.pid === await s.leaderPid() && !(await reportVia(api, O.id)), `whoami pid ${who.json?.pid}; ${O.id}'s report ${json(await reportVia(api, O.id))}`)
  // The built-in tracker keeps its sign-in in its settings, which never leave the leader.
  const jira = await s.runOn('jira', O.id)
  c.add(`${LABEL}: built-in: the tracker is refused on ${O.id} with the words (it keeps its sign-in in its settings, which are never sent), nothing moves`,
    jira.status === 400 && /sign[- ]in/i.test(JSON.stringify(jira.json)), `put ${jira.status}; ${json(jira.json, 400)}`)
  await s.runOn('jira', '')

  const samples = sampleRunners(s.here, s.there, 1_000, { filesExist: false })
  const row = watchRow(api, RELAY_ID)
  const t0 = Date.now()
  const pick = await s.runOn(RELAY_ID, O.id)
  const live = await until(async () => {
    const n = await placementNow(s)
    return n.report?.[RELAY_ID]?.state === 'live' && heldOnOther(s, n.rec) ? n : null
  }, 300_000, 500)
  const placedMs = Date.now() - t0
  await sleep(3_000)
  const sampled = await samples.stop()
  const words = await row.stop()
  const one = await runsOnOneClock(s)
  const together = overlaps(one.here, one.there, one.boundMs)
  const there = latestRun(one.there)
  const who2 = await s.relay('GET', '/whoami')
  s.times['plugin placed: pick to live on the other machine'] = ms(placedMs)
  c.add(`${LABEL}: placed: the relay is accepted on ${O.id}, its replica reports it live there with its own sign-in, ${s.L.id} holds it and stops running it first, never both (sampled every second, each machine read on that machine)`,
    pick.status === 200 && !!live && live.report?.[RELAY_ID]?.own === true && sampled.both === 0 && sampled.ok && together.length === 0 && !!there && who2.json?.pid === there.pid,
    `put ${pick.status}; report ${json(live?.report)}; leader's record ${json(live?.rec)}; both beating in ${sampled.both} of ${sampled.samples} samples (${sampled.states.join(' ')}); reads: ${sampled.said}; overlapping runs ${together.length}; relay answers from pid ${who2.json?.pid}, its beat there pid ${there?.pid}; row words ${json(words, 600)}; in ${ms(placedMs)}; clocks ${one.said.join('; ')}`)
  return !!live
}

/** Check 2: one send counted once, asked again not sent again, the leader's ledger says sent. */
async function sends(s: Scene): Promise<void> {
  const { c, L } = s
  assertLive(s)
  const first = await s.relay('POST', '/send', { id: 'rr-send-1' })
  const again = await s.relay('POST', '/send', { id: 'rr-send-1' })
  const auth = s.stand.sends().find((x) => x.id === 'rr-send-1')?.auth ?? ''
  // The permit's outcomes reach the leader's data file when it reads the witnesses' record (a few seconds).
  const entry = await until(async () => {
    const ledger = JSON.parse((await text(path.join(L.home, 'cache', 'leader-op-outcomes.json')).catch(() => null)) ?? '[]') as Array<{ id?: string; state?: string }>
    return ledger.find((e) => e.id === `plugin-backend:${RELAY_ID}:rr-send-1`) ?? null
  }, 180_000, 2_000)
  c.add(`${LABEL}: sends: one send from the placed plugin reaches the stand-in once with no credential of the leader's; asked again with the same id it is refused and not sent; ${L.id}'s ledger says sent`,
    first.json?.ok === true && again.json?.ok === false && s.stand.sent('rr-send-1') === 1 && !auth.includes('fake-relay-token') && entry?.state === 'sent',
    `first ${json(first.json)}; again ${json(again.json, 240)}; stand-in saw ${s.stand.sent('rr-send-1')} with "${auth}"; ledger ${json(entry)}`)
}

/** Check 3: back to the leader (Automatic lands there): stopped there, confirmed, then started here, with the stage words. */
async function movedBack(s: Scene): Promise<void> {
  const { c, O, api } = s
  assertLive(s)
  const samples = sampleRunners(s.here, s.there)
  const row = watchRow(api, RELAY_ID, 250)
  const t0 = Date.now()
  const back = await s.runOn(RELAY_ID, '')
  const home = await until(async () => {
    const n = await placementNow(s)
    return n.rec?.state === 'active' && !n.report?.[RELAY_ID] ? n : null
  }, 300_000, 500)
  const movedMs = Date.now() - t0
  await sleep(4_000)
  const sampled = await samples.stop()
  const words = await row.stop()
  const one = await runsOnOneClock(s)
  const together = overlaps(one.here, one.there, one.boundMs)
  const stoppedThere = latestRun(one.there)
  const startedHere = latestRun(one.here)
  const gap = stoppedThere && startedHere ? gapMs(stoppedThere, startedHere) : NaN
  s.times['plugin moved back: pick to running on the leader'] = ms(movedMs)
  c.add(`${LABEL}: moved back: Automatic puts the relay on ${s.L.id}: it stops on ${O.id} and is confirmed stopped, then starts here, never both; `,
    back.status === 200 && !!home && sampled.both === 0 && sampled.ok && together.length === 0 && gap > one.boundMs,
    `put ${back.status}; both beating in ${sampled.both} of ${sampled.samples} samples (${sampled.states.join(' ')}); reads: ${sampled.said}; stopped there at ${new Date(stoppedThere?.lastAt ?? NaN).toISOString()}, started here ${ms(gap)} later (clock bound ${one.boundMs.toFixed(1)} ms); in ${ms(movedMs)}`)
  // While the plugin is handed back (stopped there, not yet running here) the row says where it stands: the words are shown as seen.
  c.add(`${LABEL}: moved back: while the plugin is between the two machines the row shows a stage sentence (waiting for ${O.id} to confirm it stopped), not only the settled words`,
    words.some((x) => /Waiting for|Stopping here|confirm/i.test(x)), `stage words seen, each change once: ${json(words, 1200)}`)
}

/** Check 4 (and 5): see plugin-backend-remote-cut.ts. */
async function cutOffPhase(s: Scene): Promise<void> {
  const { c, O } = s
  assertLive(s)
  const again = await s.runOn(RELAY_ID, O.id)
  const live = await until(async () => { const n = await placementNow(s); return n.report?.[RELAY_ID]?.state === 'live' && heldOnOther(s, n.rec) ? n : null }, 300_000, 500)
  if (!c.add(`${LABEL}: placed again to be cut off`, again.status === 200 && !!live, `put ${again.status}; report ${json(live?.report)}`)) return
  await cutOff(s)
}
