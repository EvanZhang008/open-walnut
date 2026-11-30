/**
 * The experiment turned off on a leader that ran with the automatic takeover (docs/reference/leader-switch.md,
 * "Turning the takeover off"). The old leader stands down through the witnesses, never through its standby: until a
 * majority took a record of it with no progress stamp, its doors stay governed by the permit, and a standby that
 * reads that record never takes over. One scenario, four ways (`STAND_DOWN_WAYS`), each in a world of its own with
 * the takeover on (remote-takeover.ts):
 *
 *   reachable     B reaches A (the copy link up) and the witnesses;
 *   standby-cut   B reaches no link of A's (A's copy link to B and B's link to A cut), the witnesses it does;
 *   leader-cut    A reaches no witness (its cut file) when the experiment goes off, and again later. B's watch is
 *                 paused meanwhile, so A's own path is what is measured (B taking over a leader cut off from the
 *                 witnesses is the takeover's own `cut` scenario).
 *   host-off      the service that keeps w-b runs with the experiment off in its copy of the config too, and A reaches
 *                 w-b only over it (way c; w-b's direct door and w-k out of reach until A stood down): A's stand-down
 *                 stands only if that witness answers its record's machine with the experiment off
 *                 (docs/reference/leader-switch.md, "A witness while the experiment is off"). Rehearsal (a) only.
 *
 * Each turns the experiment off as Settings does (PUT /api/config on A), and later restarts A with it still off (a
 * deploy). It checks that A stands down through the witnesses (in leader-cut: its doors closed until it reaches them
 * again), that B's watch reads that as a stand-down and never takes over, before or after the restart, and that the
 * two machines never both may act: A's time running with no permit counts as acting, from the first moment its status
 * says it runs with none (`walnut leader status`: no permit, not a standby).
 */
import path from 'node:path'
import { Checks, status, waitFor, waitForBatch } from './rehearsal.js'
import { AFTER_S, cutFile, type TakeoverStage } from './takeover-rehearsal.js'
import { clockGap, clockOf } from './clocks.js'
import type { MayActLine } from '../../src/core/leader/switch/records.js'

export const STAND_DOWN_WAYS = ['reachable', 'standby-cut', 'leader-cut', 'host-off'] as const
export type StandDownWay = typeof STAND_DOWN_WAYS[number]

/** What the scenario needs beyond the takeover's stage: the cut between B and A, and each witness's record. */
export interface StandDownStage extends TakeoverStage {
  /** B reaches no link of A's (true), or every one again (false). */
  cutStandby?(cut: boolean): void
  /** host-off: w-b's service with the experiment off and the other doors cut ('cut'), the doors back ('mend'); false when the world cannot. */
  hostOff?(step: 'cut' | 'mend'): boolean
  /** The record each witness holds, read where it is kept. */
  witnessRecords?(): Promise<Array<{ witness: string; number?: number; kind?: string; holder?: string; by?: string; stampedBy?: string } | null>>
  /**
   * leader-cut, right before the cut: the services that keep A's witnesses run with the experiment off from here, as
   * the leader's Settings write reaching their config copies would leave them, so A's stand-down stands only if those
   * witnesses answer their record's machine with the experiment off. Its own checks go to `c`. Absent where no service
   * keeps a witness A needs (the dev shape's leader-cut).
   */
  hostsOff?(h: { label: string; watchText(): Promise<string>; restartWatch(): Promise<void> }): Promise<void>
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const iso = (t: number) => (Number.isFinite(t) ? new Date(t).toISOString() : String(t))
const lastLines = (t: string, n: number) => t.trim().split('\n').slice(-n).join(' | ')

/**
 * Each span [from, to] a machine may act in, from its lines: a lease to its `until` (or to the line after it that says
 * it may not act, a planned stop's release), a door it passed at its moment; and its time with no permit. Not
 * one-leader.ts actingSpans, which runs a span to the next line that may not act: a killed or asleep leader writes none
 * after its last lease, which ends at its `until`.
 */
export function leaseSpans(lines: MayActLine[], openFrom?: number, openTo?: number): Array<[number, number]> {
  const spans: Array<[number, number]> = []
  lines.forEach((l, i) => {
    if (!l.mayAct) return
    if (l.event !== 'lease' || !l.until) { spans.push([l.t, l.t]); return }
    const ended = lines.slice(i + 1).find((x) => !x.mayAct && x.event !== 'door')
    spans.push([l.t, Math.min(l.until, ended?.t ?? Infinity)])
  })
  if (openFrom !== undefined) spans.push([openFrom, openTo ?? Infinity])
  return spans
}

/** The first moment two machines' spans meet, or null: never two leaders. */
export function firstOverlap(a: Array<[number, number]>, b: Array<[number, number]>): { a: [number, number]; b: [number, number] } | null {
  for (const x of a) for (const y of b) if (x[0] <= y[1] && y[0] <= x[1]) return { a: x, b: y }
  return null
}

interface LeaderStatusJson { standby?: boolean; leader?: string; permit?: { mayAct?: boolean; state?: string } | null; standDown?: { state?: string; at?: string; record?: number; why?: string } | null; takeover?: { state?: string; why?: string } }

/**
 * The scenario, from "A leads with the takeover on, seeded, its copy at B": `pidA` is A's server (the rehearsal's own).
 * Every check goes to `c`, every measured time to `times`.
 */
export async function standDown(c: Checks, s: StandDownStage, way: StandDownWay, pidA: number, times: Record<string, string>, log: (s: string) => void = () => {}, name: string = way): Promise<void> {
  const { a: A, b: B } = s
  const ioA = s.io(A)
  const ioB = s.io(B)
  const label = `stand-down (${name})`
  // B's own lines from here on: in the Mac shape B led before the switch that made A the leader.
  const since = Date.now()
  let watch: { handle: string; log: string } | null = null
  let aAgain: Awaited<ReturnType<TakeoverStage['byHand']>> | null = null
  // The watch's log is appended to by every watch started there: its text is the running watch's lines only.
  let watchFrom = 0
  const watchText = async () => (watch ? ((await ioB.op('text', watch.log)) ?? '').slice(watchFrom) : '')
  const startWatch = async () => {
    watchFrom = ((await ioB.op('text', path.join(B.dir, 'leader-watch.log'))) ?? '').length
    watch = await ioB.op('startWatch', { dir: B.dir, standbyDir: B.standbyDir, env: B.env ?? {} })
    await waitFor('the watch on B to watch', async () => /watching/.test(await watchText()), 60_000)
  }
  const stopWatch = async () => { if (watch) await ioB.op('stopKept', watch.handle).catch(() => {}); watch = null }
  const statusOf = async (): Promise<LeaderStatusJson | null> => ((await s.api(A, 'GET', '/api/leader/status').catch(() => null))?.json as LeaderStatusJson | null) ?? null
  // When A first runs with no permit: up, no permit, no standby. Read every second until the scenario ends.
  let openSince: number | undefined
  let polling = true
  const poll = (async () => {
    while (polling) {
      const st = await statusOf()
      if (openSince === undefined && st && !st.standby && !st.permit) { openSince = Date.now(); log(`${label}: A runs with no permit from ${iso(openSince)}`) }
      await sleep(1_000)
    }
  })()
  const witnesses = async () => (s.witnessRecords ? JSON.stringify(await s.witnessRecords()) : 'not read in this world')
  const bNeverLed = async () => {
    const lines = (await ioB.op('readMayAct', B.home)) as MayActLine[]
    const took = await ioB.op('readTakeovers', B.home).catch(() => [])
    // B's times against this computer's `since`, at their latest (clocks.ts: the direction that fails).
    const cb = await clockOf(ioB)
    return { led: lines.some((l) => l.mayAct && l.t - cb.offsetMs + cb.boundMs >= since), took: took.length, lines }
  }
  try {
    await sleep(17_000)
    await waitForBatch(B.standbyDir, Date.now(), 120_000)
    await startWatch()
    c.add(`${label}: B's watch watches A, which leads with the takeover on`, (await status(s, A))?.mayAct === true, lastLines(await watchText(), 1))
    if (way === 'standby-cut') { s.cutStandby!(true); log(`${label}: B cut from A's links`) }
    if (way === 'host-off') {
      const can = s.hostOff?.('cut') ?? false
      c.add(`${label}: w-b's service runs with the experiment off in its config copy, and A reaches w-b only over it (w-b's door and w-k out of reach)`, can, can ? '' : 'this world has no way c to w-b')
      if (!can) return
      log(`${label}: w-b's service off, w-b's door and w-k cut`)
      // Two renew rounds: A keeps leading on w-a and w-b alone, w-b answering its renewals with the experiment off there.
      await sleep(2 * 15_000 + 3_000)
      const st = await status(s, A)
      c.add(`${label}: A still leads on w-a and w-b alone, w-b's service answering its renewals with the experiment off`, st?.mayAct === true, JSON.stringify(st))
    }
    if (way === 'leader-cut') {
      if (s.hostsOff) await s.hostsOff({ label, watchText, restartWatch: async () => { await stopWatch(); await startWatch() } })
      await stopWatch()
      await ioA.op('write', cutFile(A), `cut at ${new Date().toISOString()}\n`)
      const closed = await waitFor('A to lose its lease', async () => (await status(s, A))?.mayAct === false, s.validMs + 30_000).then(() => true, () => false)
      c.add(`${label}: cut off from every witness, A loses its lease and its doors close (B's watch paused)`, closed, JSON.stringify(await status(s, A)))
    }

    // The experiment off, as Settings writes it.
    const t0 = Date.now()
    const put = await s.api(A, 'PUT', '/api/config', { experimental: { switchable_leader: false } }).catch((err: unknown) => ({ status: 0, json: String(err) }))
    c.add(`${label}: the experiment goes off on A (PUT /api/config, as Settings writes it)`, put.status === 200, `${put.status}`)
    log(`${label}: experiment off at ${iso(t0)}`)

    if (way === 'leader-cut') {
      // Still cut off: no majority can take the stand-down, so the doors stay as the permit has them (closed).
      await sleep(Math.max(20_000, s.validMs / 2))
      const st = await statusOf()
      c.add(`${label}: still cut off, A has not stood down and its doors stay closed, as the permit has them`, !!st?.permit && st.permit.mayAct === false && st.standDown?.state !== 'stood-down' && openSince === undefined,
        JSON.stringify({ permit: st?.permit, standDown: st?.standDown }))
      await ioA.op('rm', cutFile(A))
      log(`${label}: A reaches the witnesses again at ${iso(Date.now())}`)
    }
    // The stand-down takes one renew while A leads; once A reaches the witnesses again in leader-cut, a grant.
    const stood = await waitFor('A to stand down', async () => { const st = await statusOf(); return st?.standDown?.state === 'stood-down' ? st : null }, way === 'leader-cut' ? 2 * s.validMs + 60_000 : 60_000, 500).catch(() => null)
    times[`${way}: experiment off -> A stood down`] = stood ? `${((Date.now() - t0) / 1000).toFixed(1)} s` : 'never'
    // From A's own record of the moment, never the poll's (a second late): its time with no permit starts there.
    const stoodAt = stood?.standDown?.at ? Date.parse(stood.standDown.at) : NaN
    if (Number.isFinite(stoodAt)) openSince = Math.min(openSince ?? Infinity, stoodAt)
    c.add(`${label}: A stands down through the witnesses, then runs with no permit`, !!stood && !stood.permit && Number.isFinite(stoodAt),
      JSON.stringify(stood ? { standDown: stood.standDown, permit: stood.permit } : await statusOf()))
    const held = s.witnessRecords ? await s.witnessRecords() : null
    const standDownOfA = (h: (typeof held & {})[number]) => !!h && (h.kind === 'release' ? h.by : h.holder) === A.id && h.stampedBy !== A.id
    if (held) {
      const ofA = held.filter(standDownOfA)
      c.add(`${label}: a majority of the witnesses holds A's record with no progress stamp (its stand-down)`, ofA.length * 2 > held.length, JSON.stringify(held))
    }
    if (way === 'host-off') {
      const wb = held?.find((h) => h?.witness === 'w-b') ?? null
      c.add(`${label}: w-b, kept by a service with the experiment off, took A's stand-down (A's record with no stamp of its own)`, standDownOfA(wb), JSON.stringify(wb))
      s.hostOff!('mend')
      log(`${label}: w-b's door and w-k back (w-b's service still off)`)
    }
    if (way === 'leader-cut') await startWatch()
    const read = await waitFor('B\'s watch to read the stand-down', async () => /stood down/.test(lastLines(await watchText(), 1)), 30_000, 1_000).then(() => true, () => false)
    c.add(`${label}: B's watch reads A's record as a stand-down`, read, lastLines(await watchText(), 2))

    // A deploy soon after (the copy still within max_behind_s: a standby that does not read the stand-down takes over
    // now): A stopped as planned and started again, the experiment still off.
    // From its start again A may act with no permit (a server that never stood down would): counted from then.
    const restartAt = Date.now()
    if (await ioA.op('alive', pidA)) await ioA.op('stopPid', pidA, 30_000)
    aAgain = await s.byHand(A, `stand-down-${way}-again`)
    openSince = Math.min(openSince ?? Infinity, restartAt)
    // No permit wired: no /api/leader route at all (404); a write passes (no standby, which refuses it with 409).
    const st2 = aAgain.ok ? await s.api(A, 'GET', '/api/leader/status').catch(() => null) : null
    const write = aAgain.ok ? await s.api(A, 'POST', '/api/tasks', { title: 'written on A after it stood down', project: 'Rehearsal' }).catch(() => null) : null
    c.add(`${label}: A started again with the experiment off runs with no permit, never a standby`, aAgain.ok && st2?.status === 404 && !!write && write.status < 300,
      aAgain.ok ? `status route ${st2?.status}; a write ${write?.status}` : lastLines(await aAgain.logText(), 4))
    // B never takes over: past after_s, two leases and a margin after the restart.
    const quiet = AFTER_S * 1000 + 2 * s.validMs + 15_000
    await sleep(quiet)
    const b2 = await bNeverLed()
    const w2 = await watchText()
    // And its watch still reads the stand-down (not an unread witness or a watch turned off).
    c.add(`${label}: B never takes over, before A's restart or ${(quiet / 1000).toFixed(0)} s after it, its watch still reading the stand-down`, !b2.led && b2.took === 0 && /stood down/.test(lastLines(w2, 1)),
      `${lastLines(w2, 2)}; B's lines that may act since the scenario began: ${b2.lines.filter((l) => l.mayAct && l.t >= since).length}, takeovers ${b2.took}; witnesses: ${await witnesses()}`)

    // Never two leaders: A's leases and its time with no permit against B's.
    const la = (await ioA.op('readMayAct', A.home)) as MayActLine[]
    // B's spans on A's clock, widened by the measured bound on both ends (clocks.ts; 0 on one computer).
    const gap = await clockGap(A.home, B.home)
    const o = firstOverlap(leaseSpans(la, openSince), leaseSpans(b2.lines).map(([y1, y2]) => [y1 - gap.offsetMs - gap.boundMs, y2 - gap.offsetMs + gap.boundMs] as [number, number]))
    c.add(`${label}: A and B never both may act (A's time with no permit counted as acting)`, !o,
      `${o ? `A ${iso(o.a[0])}..${iso(o.a[1])} meets B ${iso(o.b[0])}..${iso(o.b[1])}` : `A with no permit from ${iso(openSince ?? NaN)} (its stand-down, or its start again); B's lines that may act since the scenario began: ${b2.lines.filter((l) => l.mayAct && l.t >= since).length}`}; ${gap.said}`)
  } finally {
    polling = false
    await poll.catch(() => {})
    if (way === 'standby-cut') s.cutStandby?.(false)
    if (way === 'host-off') s.hostOff?.('mend')
    await ioA.op('rm', cutFile(A)).catch(() => {})
    await stopWatch()
    await aAgain?.stop().catch(() => {})
  }
}
