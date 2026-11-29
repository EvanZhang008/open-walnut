/**
 * The automatic takeover's rehearsal (docs/reference/leader-switch.md, "Automatic takeover"), on one computer: real
 * servers on synthetic homes (rehearsal-server.ts), three local witnesses, the permit's clocks scaled
 * (WALNUT_LEADER_PERMIT_VALID_MS, as the live tests run them) and `leader_switch.takeover` on with after_s 10.
 * A leads with a routine and a standby copy to B, where `walnut leader watch` runs as a service would. Then A goes,
 * one way each run:
 *
 *   kill    SIGKILL of A's server (a crash, a power cut): A is started again by hand afterwards;
 *   cut     A's witnesses stop answering A only (the rehearsal's cut file, witness-transport.ts rehearsalCut) while it
 *           runs on, then come back: A learns it was taken over and ends (exit 75) for its launcher;
 *   sleep   SIGSTOP of A's server for as long as the takeover takes, then SIGCONT (the closest a test gets to a laptop
 *           lid: the process's clock runs on while it is stopped): the same as the cut, from inside A.
 *
 * Each run checks: B takes the lead by itself, from its copy, with its watch's proof (the takeover record); A and B
 * never both may act (A's last lease ended before B's first); no routine slot and no send passed a door on both;
 * A comes back as the standby of its home, marked as taken over, and never leads; what A wrote after the copy is
 * saved apart on A (its tail) and read by B, which records it and says so in Walnut Health.
 * Nothing here reads or writes outside `root`: no ~/.open-walnut, no :3456.
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import YAML from 'yaml'
import { makeWorld, switchConfig, REPO, type Machine, type World } from './world.js'
import { Checks, seed, status, waitFor, waitForBatch, type Check } from './rehearsal.js'
import { readMayAct, readMarker, type MayActLine } from '../../src/core/leader/switch/records.js'
import { readTakeovers } from '../../src/core/leader/switch/takeover-job.js'
import { readSettledTail } from '../../src/core/leader/switch/takeover-settle.js'
import { tailName, type TakeoverTail } from '../../src/core/leader/switch/takeover-tail.js'
import { readSwitchFile } from '../../src/core/leader/switch/ticket.js'
import { readTargetState } from '../../src/core/leader/switch/flow.js'

export const TAKEOVER_FAULTS = ['kill', 'cut', 'sleep'] as const
export type TakeoverFault = typeof TAKEOVER_FAULTS[number]

/** The permit's record, scaled (every permit time follows it): 6 s for the product's 60 s. */
const VALID_MS = 6_000
const AFTER_S = 10
/** Kinds whose op id names one operation: one machine only, ever. */
const ONE_OPERATION = new Set(['mail-send', 'mail-unsubscribe', 'cron-fire', 'trigger-fire'])

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const iso = (t: number) => (Number.isFinite(t) ? new Date(t).toISOString() : String(t))
const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }
const cutFile = (m: Machine) => path.join(m.dir, 'network-cut')

/** The world, with the takeover on (or off: the control) and the scaled clocks and the cut file in each machine's env. */
export function takeoverWorld(root: string, ports: { portA: number; portB: number }, on = true): World {
  const extra = { leaderSwitch: on ? { takeover: { enabled: true, after_s: AFTER_S, max_behind_s: 300 } } : {} }
  const w = makeWorld(root, { ...ports, ...extra })
  for (const m of [w.a, w.b]) m.env = { ...m.env, WALNUT_LEADER_PERMIT_VALID_MS: String(VALID_MS), WALNUT_LEADER_SWITCH_CUT_FILE: cutFile(m) }
  fs.writeFileSync(path.join(w.a.home, 'config.yaml'), YAML.stringify(switchConfig(w, w.b.standbyDir, 5, extra)))
  return w
}

/** `walnut leader watch` on a machine, as its service would run it: its own env, no home of this Walnut. */
function startWatch(m: Machine): { log: string; text(): string; stop(): Promise<void> } {
  const log = path.join(m.dir, 'leader-watch.log')
  const fd = fs.openSync(log, 'a', 0o600)
  const child = spawn(process.execPath, [path.join(REPO, 'src/cli.ts'), 'leader', 'watch', '--standby-dir', m.standbyDir], {
    env: { ...process.env, ...m.env, OPEN_WALNUT_HOME: path.join(m.dir, 'watch-home') }, detached: true, stdio: ['ignore', fd, fd],
  })
  fs.closeSync(fd)
  child.unref()
  const text = () => { try { return fs.readFileSync(log, 'utf8') } catch { return '' } }
  return {
    log, text,
    stop: async () => {
      if (!child.pid || !alive(child.pid)) return
      try { process.kill(child.pid, 'SIGTERM') } catch { /* gone */ }
      for (let i = 0; i < 50 && alive(child.pid); i++) await sleep(100)
      if (alive(child.pid)) try { process.kill(child.pid, 'SIGKILL') } catch { /* gone */ }
    },
  }
}

/**
 * A and B never both may act: the end of A's last lease (its own estimate, `until`, on this one clock) and A's last
 * door it passed come before B's first lease line. A line of A's after B leads that may act is the failure.
 */
function checkNeverTwo(c: Checks, label: string, la: MayActLine[], lb: MayActLine[]): void {
  const actA = la.filter((l) => l.mayAct)
  const lastA = Math.max(0, ...actA.map((l) => (l.event === 'lease' && l.until ? l.until : l.t)))
  const firstB = Math.min(Infinity, ...lb.filter((l) => l.mayAct).map((l) => l.t))
  c.add(`${label}: A's last lease ended before B's first (never two leaders)`, lastA < firstB,
    `A's lease to ${iso(lastA)}, B's first at ${iso(firstB)}: ${((firstB - lastA) / 1000).toFixed(1)} s apart; ${actA.length} line(s) of A that may act, none after B's first: ${actA.every((l) => l.t < firstB)}`)
  const ops = new Map<string, Set<string>>()
  for (const l of [...la, ...lb]) {
    if (l.event !== 'door' || !l.mayAct || !ONE_OPERATION.has(l.kind ?? '')) continue
    const k = `${l.kind}:${l.opId}`
    ops.set(k, (ops.get(k) ?? new Set()).add(l.machine))
  }
  const both = [...ops].filter(([, s]) => s.size > 1).map(([k]) => k)
  const on = (m: string) => [...ops.values()].filter((s) => s.has(m)).length
  c.add(`${label}: no routine slot and no send passed a door on both machines (no duplicate)`, both.length === 0,
    both.length ? both.slice(0, 5).join(', ') : `${ops.size} operation(s): ${on('machine-a')} on A, ${on('machine-b')} on B, none on both`)
}

export interface TakeoverRun { checks: Checks; times: Record<string, string> }

export async function rehearseTakeover(root: string, fault: TakeoverFault, print: (c: Check) => void, ports: { portA: number; portB: number }, log: (s: string) => void = () => {}): Promise<TakeoverRun> {
  const c = new Checks(print)
  const times: Record<string, string> = {}
  const w = takeoverWorld(root, ports)
  const a = w.side(w.a)
  const label = `takeover (${fault})`
  let watch: ReturnType<typeof startWatch> | null = null
  let aAgain: Awaited<ReturnType<World['byHand']>> | null = null
  let pidA = 0
  try {
    const started = await a.startServer('leader', 300_000)
    pidA = a.runningServer()?.pid ?? 0
    if (!c.add(`${label}: A starts as the leader with the write permission`, started.ok && !!(await status(w, w.a))?.mayAct, started.why ?? '')) return { checks: c, times }
    const s = await seed(w, w.a, 6)
    c.add(`${label}: seed on A: tasks, notes, a plugin file, a routine every 15 s`, s.tasks.length === 6 && !!s.cronId, `${s.tasks.length} tasks, routine ${s.cronId}`)
    // A routine slot or two on A, then a batch at B taken after them.
    await sleep(17_000)
    await waitForBatch(w.b.standbyDir, Date.now(), 120_000)
    watch = startWatch(w.b)
    await waitFor('the watch on B to watch', async () => /watching/.test(watch!.text()), 60_000)
    c.add(`${label}: \`walnut leader watch\` on B watches A from B's copy`, true, watch.text().trim().split('\n').slice(-1)[0] ?? '')

    // The fault.
    const t0 = Date.now()
    if (fault === 'kill') process.kill(pidA, 'SIGKILL')
    if (fault === 'cut') fs.writeFileSync(cutFile(w.a), `cut at ${new Date(t0).toISOString()}\n`)
    if (fault === 'sleep') process.kill(pidA, 'SIGSTOP')
    log(`${label}: fault at ${new Date(t0).toISOString()}`)
    if (fault === 'cut') {
      // A runs on and loses its lease by its own clock: its doors close.
      await waitFor('A to lose its lease', async () => (await status(w, w.a))?.mayAct === false, 30_000).catch(() => null)
      c.add(`${label}: cut off, A loses its lease by its own clock and runs on with its doors closed`, (await status(w, w.a))?.mayAct === false && alive(pidA), JSON.stringify(await status(w, w.a)))
    }
    // What A writes after the copy (its tail): a plugin's file written outside the gate, after A's last batch.
    const tailRel = 'plugins/rehearsal-plugin/data/after-copy.json'
    fs.writeFileSync(path.join(w.a.home, tailRel), JSON.stringify({ after: new Date().toISOString() }))
    const cutTask = fault === 'cut' ? await w.api(w.a, 'POST', '/api/tasks', { title: 'written on A while it is cut off', project: 'Rehearsal' }).catch(() => null) : null
    if (fault === 'cut') c.add(`${label}: cut off, A still takes a local write (its own data; it becomes A's tail)`, !!cutTask && cutTask.status < 300, `${cutTask?.status}`)

    // B takes over by itself.
    const led = await waitFor('B to lead', async () => (await status(w, w.b))?.mayAct === true, 240_000, 500).then(() => true, () => false)
    const tookMs = Date.now() - t0
    times[`${fault}: fault -> B leads`] = `${(tookMs / 1000).toFixed(1)} s`
    const first = readTakeovers(w.b.home)[0]
    // B may act a moment before its job records the lead and writes its last step: both are read once the job ended.
    const job = first ? await waitFor('the takeover job to end', async () => { const j = readTargetState(w.b.standbyDir, first.id); return j && (j.step === 'done' || j.step === 'rolled-back') ? j : null }, 60_000).catch(() => readTargetState(w.b.standbyDir, first.id)) : null
    const rec = readTakeovers(w.b.home).find((r) => r.id === first?.id) ?? first
    c.add(`${label}: B takes the lead by itself, within after_s + the lease + the job`, led && job?.step === 'done',
      `${(tookMs / 1000).toFixed(1)} s; job ${job?.step ?? 'none'}${job?.rollbackWhy ? ` (${job.rollbackWhy})` : ''}; watch: ${watch.text().trim().split('\n').slice(-3).join(' | ')}`)
    if (!led) return { checks: c, times }
    c.add(`${label}: B's home records the takeover, its proof, and the batch it started from`, !!rec && rec.from === 'machine-a' && rec.to === 'machine-b' && !!rec.ledAt && rec.goneForMs >= AFTER_S * 1000 && typeof rec.behindAtMostMs === 'number',
      JSON.stringify(rec ? { id: rec.id, record: rec.record, commit: rec.commit, batch: rec.batch, takenAt: rec.takenAt, behindAtMostMs: rec.behindAtMostMs, goneForMs: rec.goneForMs, by: rec.by } : null))
    await watch.stop()
    watch = null

    // A comes back.
    if (fault === 'cut' || fault === 'sleep') {
      if (fault === 'cut') fs.rmSync(cutFile(w.a), { force: true })
      if (fault === 'sleep') { await sleep(3_000); process.kill(pidA, 'SIGCONT') }
      const gone = await waitFor('A to end by itself', async () => !alive(pidA), 90_000).then(() => true, () => false)
      const out = (() => { try { return fs.readFileSync(path.join(w.a.home, 'local', 'leader-switch', 'server-leader.log'), 'utf8') } catch { return '' } })()
      c.add(`${label}: back, A learns it was taken over and ends for its launcher (exit 75)`, gone && /REHEARSAL_SERVER_SUPERSEDED/.test(out),
        `${gone ? 'ended' : 'still running'}; ${out.split('\n').filter((l) => /SUPERSEDED|took over/.test(l)).slice(-2).join(' | ').slice(0, 300)}`)
    }
    if (alive(pidA)) { try { process.kill(pidA, 'SIGKILL') } catch { /* gone */ } }
    const marker = readMarker(w.a.home)
    if (fault !== 'kill') c.add(`${label}: A's home is marked as taken over before A ends`, !!marker?.takeover && marker.to === 'machine-b', JSON.stringify(marker))
    aAgain = await w.byHand(w.a, `after-takeover-${fault}`)
    const st = aAgain.ok ? await w.api(w.a, 'GET', '/api/leader/status').catch(() => null) : null
    const after = readMarker(w.a.home)
    c.add(`${label}: A started again comes up as the standby of its home, naming B, marked as taken over`,
      aAgain.ok && st?.json?.standby === true && st.json.leader === 'machine-b' && st.json.permit?.mayAct !== true && !!after?.takeover,
      aAgain.ok ? JSON.stringify({ standby: st?.json?.standby, leader: st?.json?.leader, marker: after ? { to: after.to, takeover: after.takeover, switchId: after.switchId } : null, watch: st?.json?.takeover?.state }) : aAgain.logText().split('\n').slice(-4).join(' | '))
    const write = aAgain.ok ? await w.api(w.a, 'POST', '/api/tasks', { title: 'written on the old leader', project: 'Rehearsal' }).catch(() => null) : null
    c.add(`${label}: a write on A is refused (handed over)`, write?.status === 409, `${write?.status} ${JSON.stringify(write?.json)?.slice(0, 160)}`)

    // A's tail, saved apart on A, then read by B.
    const tail = rec ? await waitFor('A\'s tail', async () => readSwitchFile<TakeoverTail>(w.a.standbyDir, tailName(rec.id)), 180_000, 1_000).catch(() => null) : null
    const entry = tail?.files.find((f) => f.p === tailRel)
    c.add(`${label}: what A wrote after the copy is saved apart on A and listed`, !!entry?.saved && fs.existsSync(path.join(tail!.savedIn, ...tailRel.split('/'))),
      tail ? `${tail.files.length} file(s): ${tail.files.slice(0, 12).map((f) => `${f.p} ${f.how}${f.saved ? ' saved' : ''}`).join(', ')}; sent ${tail.ops.sent.length}, begun ${tail.ops.begun.length}` : 'none captured')
    const settled = rec ? await waitFor('B to read A\'s tail', async () => readSettledTail(w.b.home, rec.id), 180_000, 1_000).catch(() => null) : null
    const health = (() => { try { return JSON.parse(fs.readFileSync(path.join(w.b.home, 'notifications.json'), 'utf8')).notifications as Array<{ dedupKey?: string; title?: string; body?: string }> } catch { return [] } })()
    const told = health.filter((n) => n.dedupKey?.startsWith('leader-takeover'))
    c.add(`${label}: B reads A's tail, records it, and Walnut Health on B says the lead moved and what A left`, !!settled && told.some((n) => n.dedupKey === `leader-takeover:${rec!.id}`) && told.some((n) => n.dedupKey === `leader-takeover-tail:${rec!.id}`),
      `${settled ? JSON.stringify({ files: settled.files, settled: settled.settled.length, leftUnknown: settled.leftUnknown.length }) : 'not read'}; ${told.map((n) => n.title).join(' | ')}`)
    times[`${fault}: fault -> tail read on B`] = settled ? `${((Date.parse(settled.settledAt) - t0) / 1000).toFixed(1)} s` : 'never'

    // B's routine runs on B alone from here: one more period, then the logs of both homes.
    await sleep(16_000)
    checkNeverTwo(c, label, readMayAct(w.a.home), readMayAct(w.b.home))
    const bLead = await status(w, w.b)
    const aEnd = (await w.api(w.a, 'GET', '/api/leader/status').catch(() => null))?.json
    c.add(`${label}: B still leads at the end; A still the standby, its watch now watching B from the copy B sends it`, bLead?.mayAct === true && aEnd?.standby === true && aEnd?.takeover?.state === 'watching',
      JSON.stringify({ b: bLead, aWatch: aEnd?.takeover ? { state: aEnd.takeover.state, why: aEnd.takeover.why } : null }))
  } catch (err) {
    c.add(`${label}: ran to its end`, false, err instanceof Error ? err.message : String(err))
  } finally {
    if (pidA && alive(pidA)) { try { process.kill(pidA, 'SIGCONT') } catch { /* gone */ } }
    await watch?.stop()
    await aAgain?.stop()
    for (const m of [w.a, w.b]) {
      const pid = w.side(m).runningServer()?.pid ?? null
      if (pid) await w.side(m).stopServer(15_000).catch(() => {})
    }
    if (pidA && alive(pidA)) { try { process.kill(pidA, 'SIGKILL') } catch { /* gone */ } }
    const { stopLeftovers } = await import('./world.js')
    await stopLeftovers(w.a.dir)
    await stopLeftovers(w.b.dir)
  }
  return { checks: c, times }
}

/**
 * The control: with the takeover off (the same world, `takeover` not set), A killed: B's watch says off, nobody takes
 * over, the standby copy stays as it was, and A started again leads again.
 */
export async function rehearseTakeoverOff(root: string, print: (c: Check) => void, ports: { portA: number; portB: number }): Promise<Checks> {
  const c = new Checks(print)
  const w = takeoverWorld(root, ports, false)
  const a = w.side(w.a)
  let watch: ReturnType<typeof startWatch> | null = null
  let again: Awaited<ReturnType<World['byHand']>> | null = null
  try {
    const started = await a.startServer('leader', 300_000)
    if (!c.add('takeover off: A starts as the leader', started.ok && !!(await status(w, w.a))?.mayAct, started.why ?? '')) return c
    await waitForBatch(w.b.standbyDir, Date.now(), 120_000)
    watch = startWatch(w.b)
    process.kill(a.runningServer()!.pid, 'SIGKILL')
    await sleep(VALID_MS + AFTER_S * 1000 + 15_000)
    const text = watch.text()
    c.add('takeover off: the watch on B says off and begins nothing', /off: leader_switch\.takeover is off/.test(text) && !/started/.test(text) && !fs.existsSync(w.b.home),
      text.trim().split('\n').slice(-2).join(' | '))
    c.add('takeover off: progress stamps are not written in A\'s home', !fs.existsSync(path.join(w.a.home, 'cache', 'leader-progress.json')))
    again = await w.byHand(w.a, 'takeover-off-again')
    const back = await waitFor('A to lead again', async () => (await status(w, w.a))?.mayAct === true, 120_000).then(() => true, () => false)
    c.add('takeover off: A started again leads again; its home is not marked', back && !readMarker(w.a.home))
  } catch (err) {
    c.add('takeover off: ran to its end', false, err instanceof Error ? err.message : String(err))
  } finally {
    await watch?.stop()
    await again?.stop()
    const pid = a.runningServer()?.pid ?? null
    if (pid) await a.stopServer(15_000).catch(() => {})
    const { stopLeftovers } = await import('./world.js')
    await stopLeftovers(w.a.dir)
    await stopLeftovers(w.b.dir)
  }
  return c
}
