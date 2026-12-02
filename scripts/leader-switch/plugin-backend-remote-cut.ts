/**
 * The cuts of plugin-backend-remote.ts: the machine that runs the plugin cut off from the leader at the lease's real
 * length (INSTALLED_PLUGIN_LEASE_MS, no shortened lease and no test clock), measured on each machine's own clock with the
 * run's measured clock offset (clocks.ts), and what the plugin does afterwards. The proxies are remote-world.ts's links (a
 * silent drop: nothing closes, nothing is forwarded).
 *
 *   4   every link between the two machines at once: when the replica there stops the plugin, when the leader starts it,
 *       the gap; a send tried there meanwhile is held; the link back (5b: how long the leader's new word takes to reach the
 *       machine, and whether its old copy starts again meanwhile);
 *   5a  one direction of the link that carries the leader's session (the machine's answers lost, the leader's words still
 *       arriving: a stalled one-way pipe, tests/helpers/silent-link-proxy.ts dropOneWay), sampling both runners every second;
 *   5c  the same full cut, and once the leader runs the plugin, the machine's replica restarted while the leader is silent.
 *
 * Each asserts never two runners, and reports the measured overlap. (docs: the analysis of the one-way cut, cases B, F, G.)
 */
import { INSTALLED_PLUGIN_LEASE_MS, INSTALLED_PLUGIN_LEASE_SLACK_MS, REPLICA_STOP_WORST_MS } from '../../src/lib/plugin-backend-names.js'
import { ioAt } from './machine-io.js'
import { RELAY_ID, sleep, until } from './plugin-backend-world.js'
import { heldOnOther, hostView, json, ms, placementNow, runsOnOneClock, sampleRunners, watchRow, type Scene } from './plugin-backend-remote-kit.js'
import { BEAT_PERIOD_MS, gapMs, latestRun, overlaps, type Run } from './plugin-backend-remote-timing.js'
import type { RemoteWorld } from './remote-world.js'

const LABEL = 'plugin-backend-remote'
type Proxy = RemoteWorld['links'][keyof RemoteWorld['links']]

/** One way to cut and mend. */
export interface Cut { name: string; says: string; apply(): void; mend(): void }

/** The proxies between the two machines: the leader's link to the other machine's daemon and back, and the other machine's witness door. */
function betweenTheMachines(w: RemoteWorld, other: 'a' | 'b'): NonNullable<Proxy>[] {
  const l = w.links
  return [l.copy, l.aToBService, l.bToA, other === 'a' ? l.doorA : l.doorB].filter((p): p is NonNullable<Proxy> => !!p)
}

/** Every link between the two machines at once, a silent drop (nothing closes: both ends go on believing the link is up). */
export function everyLink(w: RemoteWorld, other: 'a' | 'b'): Cut {
  const links = betweenTheMachines(w, other)
  return { name: 'every link', says: 'every link between the two machines (daemon links both ways and the other machine\'s witness door) dropped silently', apply: () => links.forEach((p) => p.setMode('blackhole')), mend: () => links.forEach((p) => p.setMode('pass')) }
}

/** The link that carries the leader's session to the other machine's daemon, and the direction named. */
export function oneWayCut(w: RemoteWorld, other: 'a' | 'b', dir: 'up' | 'down', link?: string): Cut | null {
  const proxy = link ? (w.links as unknown as Record<string, NonNullable<Proxy> | null>)[link] : other === 'b' ? w.links.copy : w.links.bToA
  if (!proxy) return null
  const says = dir === 'down' ? 'the daemon\'s answers back to the leader dropped, the leader\'s words still arriving' : 'the leader\'s words to the daemon dropped, the daemon\'s still arriving'
  return { name: `one way (${link ?? (other === 'b' ? 'copy' : 'bToA')}, ${dir})`, says, apply: () => proxy.dropOneWay(dir), mend: () => proxy.dropOneWay(null) }
}

interface Measured { cutAt: number; leaderStarted: boolean; sampled: { samples: number; both: number; states: string[] }; words: string[]; sentDuring: number; queueId: string }

/** The overlap of the machines' runs, summed (ms) and counted, on one clock. */
async function togetherNow(s: Scene): Promise<{ one: Awaited<ReturnType<typeof runsOnOneClock>>; list: ReturnType<typeof overlaps>; totalMs: number }> {
  const one = await runsOnOneClock(s)
  const list = overlaps(one.here, one.there, one.boundMs)
  return { one, list, totalMs: list.reduce((n, o) => n + o.ms, 0) }
}

const seconds = (n: number) => (Number.isFinite(n) ? ms(n) : 'never')

/**
 * Queues a send the plugin tries three seconds later, cuts, and samples both machines until the leader runs the plugin
 * and the other machine's copy has been still for 8 s (or the wait ends). `during` runs once the leader runs it.
 */
async function cutAndWatch(s: Scene, cut: Cut, waitMs: number, during?: () => Promise<void>): Promise<Measured> {
  const queueId = `rr-cut-${s.stand.sends().length}`
  // Every run already on either machine is known before the cut: a run found later is a new one.
  await Promise.all([s.here.poll().catch(() => false), s.there.poll().catch(() => false)])
  const before = s.here.runs.size
  const samples = sampleRunners(s.here, s.there)
  const row = watchRow(s.api, RELAY_ID, 1_000)
  await s.relay('POST', '/queue', { id: queueId, afterMs: 3_000 })
  const cutAt = Date.now()
  cut.apply()
  const leaderStarted = !!(await until(async () => (s.here.runs.size > before ? true : null), waitMs, 1_000))
  const sentDuring = s.stand.sent(queueId)
  if (during) await during()
  await until(async () => (Date.now() - s.there.movedAt > 8_000 ? true : null), 180_000, 1_000)
  await sleep(2_000)
  const sampled = await samples.stop()
  return { cutAt, leaderStarted, sampled, words: await row.stop(), sentDuring, queueId }
}

/** Placed on the other machine again from a clean start (the leader's fall-back cleared), live there, its copy beating. */
async function placeAgain(s: Scene, what: string): Promise<boolean> {
  await s.runOn(RELAY_ID, '')
  await until(async () => ((await placementNow(s)).rec?.state === 'active' ? true : null), 300_000, 1_000)
  await sleep(10_000)
  const pick = await s.runOn(RELAY_ID, s.O.id)
  const live = await until(async () => { const n = await placementNow(s); return n.report?.[RELAY_ID]?.state === 'live' && heldOnOther(s, n.rec) ? n : null }, 300_000, 500)
  await sleep(5_000)
  return s.c.add(`${LABEL}: ${what}: the plugin is placed on ${s.O.id} and live there`, pick.status === 200 && !!live, `put ${pick.status}; report ${json(live?.report)}`)
}

const lastRuns = (r: Awaited<ReturnType<typeof runsOnOneClock>>): { there: Run | null; here: Run | null } => ({ there: latestRun(r.there), here: latestRun(r.here) })

export async function cutOff(s: Scene): Promise<void> {
  if (await fullCut(s)) {
    const one = process.env.REHEARSAL_PLUGIN_ONE_WAY?.trim()
    const [link, dir] = (one ? one.split(':') : [undefined, 'down']) as [string | undefined, 'up' | 'down']
    if (await placeAgain(s, 'one-way cut')) await oneWay(s, dir === 'up' ? 'up' : 'down', link)
    if (await placeAgain(s, 'restart while cut')) await restartWhileCut(s)
  }
}

/** Check 4 (every link, the lease at its real length), then the link back (5b). */
async function fullCut(s: Scene): Promise<boolean> {
  const { c, w, O } = s
  const full = everyLink(w, O === w.a ? 'a' : 'b')
  const m = await cutAndWatch(s, full, REPLICA_STOP_WORST_MS + INSTALLED_PLUGIN_LEASE_MS + INSTALLED_PLUGIN_LEASE_SLACK_MS + 300_000)
  const t = await togetherNow(s)
  const { there, here } = lastRuns(t.one)
  const stoppedAfter = there ? there.lastAt + BEAT_PERIOD_MS - m.cutAt : NaN
  const startedAfter = here ? here.firstAt - m.cutAt : NaN
  const gap = there && here ? gapMs(there, here) : NaN
  s.times['cut off: the replica stopped the plugin, from the cut'] = seconds(stoppedAfter)
  s.times['cut off: the leader started the plugin, from the cut'] = seconds(startedAfter)
  s.times['cut off: from stopped there to started here'] = seconds(gap)
  const lease = INSTALLED_PLUGIN_LEASE_MS
  c.add(`${LABEL}: cut off: the replica on ${O.id} stops the plugin by itself at the real lease (${ms(lease)} of silence, its own check every 10 s): within ${ms(REPLICA_STOP_WORST_MS)} of the cut, and not before the lease could have run out`,
    m.leaderStarted && stoppedAfter >= lease - 15_000 && stoppedAfter <= REPLICA_STOP_WORST_MS + t.one.boundMs,
    `stopped ${seconds(stoppedAfter)} after the cut (its last heartbeat ${new Date(there?.lastAt ?? NaN).toISOString()} on this computer's clock); expected ${ms(lease - 15_000)} to ${ms(REPLICA_STOP_WORST_MS)}; ${full.says}; clocks ${t.one.said.join('; ')}`)
  c.add(`${LABEL}: cut off: ${s.L.id} starts the plugin itself only after the lease and the slack (${ms(lease + INSTALLED_PLUGIN_LEASE_SLACK_MS)} of silence), and the gap from "stopped there" to "started here" is never negative (never two runners)`,
    m.leaderStarted && startedAfter >= lease + INSTALLED_PLUGIN_LEASE_SLACK_MS - t.one.boundMs && gap > t.one.boundMs && t.list.length === 0 && m.sampled.both === 0,
    `started ${seconds(startedAfter)} after the cut; stopped there ${seconds(stoppedAfter)} after it; gap ${seconds(gap)} (clock bound ${t.one.boundMs.toFixed(1)} ms); overlapping runs ${t.list.length} (${ms(t.totalMs)}); both beating in ${m.sampled.both} of ${m.sampled.samples} samples (${m.sampled.states.join(' ')}); row words ${json(m.words, 700)}`)
  c.add(`${LABEL}: cut off: a send the plugin tried on ${O.id} while it could not reach the leader was held: nothing reached the stand-in`, m.sentDuring === 0, `${m.queueId} reached it ${m.sentDuring} time(s) by the time ${s.L.id} ran the plugin`)
  await linkBack(s, full, m)
  return m.leaderStarted
}

/** The link back (5b): the plugin stays on the leader, the machine's copy stays stopped (its old spec must not start it again), a send is never made twice. */
async function linkBack(s: Scene, cut: Cut, m: Measured): Promise<void> {
  const { c, O, api } = s
  const stoppedRuns = s.there.runs.size
  const healedAt = Date.now()
  cut.mend()
  const samples = sampleRunners(s.here, s.there)
  const row = watchRow(api, RELAY_ID, 2_000)
  // When the leader hears the machine's replica again: a report newer than the heal. (Its new spec rides the same link; the
  // machine's applied list is not in the view while it names nothing.)
  const arrived = await until(async () => {
    const at = (await hostView(s))?.lastReportAt
    return typeof at === 'number' && at > healedAt ? at : null
  }, 120_000, 1_000)
  await sleep(Math.max(0, 120_000 - (Date.now() - healedAt)))
  const sampled = await samples.stop()
  const words = await row.stop()
  const now = await placementNow(s)
  const t = await togetherNow(s)
  const stays = s.there.runs.size === stoppedRuns && sampled.states.at(-1) === 'leader/-' && now.rec?.state === 'active' && !now.report?.[RELAY_ID]
  s.times['link back: the leader heard the machine\'s replica again, from the heal'] = arrived ? ms(arrived - healedAt) : 'not within 120 s'
  c.add(`${LABEL}: link back: the plugin stays on ${s.L.id} (the leader's fall-back holds until the plugin is picked again, its code appears on ${O.id}, or the leader restarts: backend-handover-gate.ts:117-119, set at :132-137), ${O.id} does not start it from its old spec, never two runners, the held send is sent at most once`,
    stays && t.list.length === 0 && sampled.both === 0 && s.stand.sent(m.queueId) <= 1,
    `120 s after the link came back: leader's record ${json(now.rec)}; ${O.id}'s report ${json(now.report)}; the leader heard ${O.id}'s replica again ${arrived ? ms(arrived - healedAt) : 'never'} after the heal; new runs on ${O.id} ${s.there.runs.size - stoppedRuns}; overlapping runs ${t.list.length} (${ms(t.totalMs)}); runners seen ${sampled.states.join(' ')}; row words ${json(words, 700)}; ${m.queueId} reached the stand-in ${s.stand.sent(m.queueId)} time(s)`)
}

/** 5a: one direction of the session link dropped; the leader counts its silence from a poll that needs both, the machine from the leader's words. */
async function oneWay(s: Scene, dir: 'up' | 'down', link?: string): Promise<void> {
  const { c, w, O } = s
  const cut = oneWayCut(w, O === w.a ? 'a' : 'b', dir, link)
  if (!c.add(`${LABEL}: one-way cut: the world has the link to drop`, !!cut, `links: ${Object.keys(w.links).join(', ')}`)) return
  const m = await cutAndWatch(s, cut!, REPLICA_STOP_WORST_MS + INSTALLED_PLUGIN_LEASE_MS + INSTALLED_PLUGIN_LEASE_SLACK_MS + 300_000)
  const t = await togetherNow(s)
  const { there, here } = lastRuns(t.one)
  s.times[`one-way cut (${cut!.name}): the replica stopped the plugin, from the cut`] = there ? seconds(there.lastAt + BEAT_PERIOD_MS - m.cutAt) : 'it did not stop'
  s.times[`one-way cut (${cut!.name}): the leader started the plugin, from the cut`] = m.leaderStarted && here ? seconds(here.firstAt - m.cutAt) : 'it did not'
  c.add(`${LABEL}: one-way cut (5a): ${cut!.says}: never two runners (the leader starts the plugin only after the machine stopped it)`,
    m.leaderStarted && t.list.length === 0 && m.sampled.both === 0,
    `the leader started it ${m.leaderStarted}; overlapping runs ${t.list.length}, ${ms(t.totalMs)} in all${t.list[0] ? ` (the machine stopped ${seconds(t.list[0].a.lastAt + BEAT_PERIOD_MS - m.cutAt)} after the cut, the leader started ${seconds(t.list[0].b.firstAt - m.cutAt)} after it)` : ''}; both beating in ${m.sampled.both} of ${m.sampled.samples} samples (${m.sampled.states.join(' ')}); row words ${json(m.words, 500)}; clock bound ${t.one.boundMs.toFixed(1)} ms`)
  cut!.mend()
  await sleep(30_000)
}

/** 5c: the full cut, and once the leader runs the plugin, the machine's replica ended and started again while the leader is silent. */
async function restartWhileCut(s: Scene): Promise<void> {
  const { c, w, O } = s
  const full = everyLink(w, O === w.a ? 'a' : 'b')
  const pid = (await hostView(s))?.daemon?.pid
  if (!c.add(`${LABEL}: restart while cut: the replica's process on ${O.id} is known`, typeof pid === 'number', `view ${json(await hostView(s), 400)}`)) return
  let restarted: number | null = null
  const m = await cutAndWatch(s, full, REPLICA_STOP_WORST_MS + INSTALLED_PLUGIN_LEASE_MS + INSTALLED_PLUGIN_LEASE_SLACK_MS + 300_000, async () => {
    // The leader runs the plugin and has been silent past the lease and the slack: the machine's service starts again.
    await sleep(5_000)
    await ioAt(O.dir).op('endPid', pid!, O.dir).catch(() => false)
    restarted = Date.now()
    // The restarted replica loads whatever its daemon cached; its lease then runs from its own start.
    await sleep(150_000)
  })
  const t = await togetherNow(s)
  const afterRestart = t.one.there.filter((r) => restarted !== null && r.firstAt > restarted).length
  s.times['restart while cut: the machine\'s service ended, from the cut'] = restarted ? ms(restarted - m.cutAt) : 'never'
  c.add(`${LABEL}: restart while cut (5c): the replica's service on ${O.id} ended and started again while ${s.L.id} runs the plugin and is silent to it: never two runners`,
    m.leaderStarted && restarted !== null && t.list.length === 0 && m.sampled.both === 0,
    `the service ended ${restarted ? ms(restarted - m.cutAt) : 'never'} after the cut; runs on ${O.id} started after the service ended ${afterRestart}; overlapping runs ${t.list.length}, ${ms(t.totalMs)} in all${t.list[0] ? ` (the machine ran it from ${seconds(t.list[0].a.firstAt - m.cutAt)} to ${seconds(t.list[0].a.lastAt - m.cutAt)} after the cut, the leader from ${seconds(t.list[0].b.firstAt - m.cutAt)})` : ''}; both beating in ${m.sampled.both} of ${m.sampled.samples} samples (${m.sampled.states.join(' ')}); clock bound ${t.one.boundMs.toFixed(1)} ms`)
  full.mend()
  await sleep(30_000)
}
