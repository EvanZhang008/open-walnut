/**
 * The automatic takeover between machines: the scenario and checks of the one-computer rehearsal
 * (takeover-rehearsal.ts takeoverFault) in the cross-machine world (remote-world.ts): real daemons, A's copy at B
 * over A's link to B's daemon, the witnesses' doors (w-a A's own server's, w-b B's host replica's, w-k the
 * companion's), the product's 60 s lease (scaled clocks are refused with door witnesses: settings.ts
 * permitParamsFor). Each fault runs in a world of its own with `leader_switch.takeover` on (the shared world keeps it
 * off: its scenarios kill a leader on purpose) and each machine's cut file in its env:
 *
 *   kill    SIGKILL of A's server: its door (w-a) goes with it, and its daemon too while that runs in its process;
 *           B takes over on w-b and w-k.
 *   cut     A's own calls reach no witness, by any way (witness-transport.ts rehearsalCut), while A runs on. Its door
 *           still answers B, so B reaches all three witnesses. It is no cut of A's machine: A's links to the other
 *           daemons (the copy link, H) stay up (with the takeover on A sends no batch once it may not act), and B
 *           still reaches A's door.
 *   sleep   SIGSTOP of A's server, then SIGCONT: its door answers nobody meanwhile; B takes over on w-b and w-k.
 *
 * In the takeover's worlds B's watch is its daemon's (remote-world.ts watchByDaemon, daemon-standby-watch.ts), as on a
 * machine that never led: the rehearsal starts none, and checks it ends by itself once B leads. And a session works in
 * A's data home before the fault: it follows the takeover to B's home and answers there.
 *
 * Every machine is reached through its operations (machine-io.ts), so rehearsal (b) runs it with B on another computer.
 */
import path from 'node:path'
import { Checks, serverLog, waitFor, waitForBatch } from './rehearsal.js'
import { makeRemoteWorld, type InProcessDaemonSetting, type RemoteWorld } from './remote-world.js'
import { answersOn, bootWorld, everyWitnessHoldsLeader, readPermitParams, recordAt, sessionOn, sessionTurn, shortEnough, transcriptIn, turnAnswered, type Held, type MakeWorld } from './remote-rehearsal.js'
import { TAKEOVER_ON, cutFile, takeoverFault, type TakeoverFault, type TakeoverStage, type WatchOnB } from './takeover-rehearsal.js'
import { carryTargetDir } from '../../src/core/standby/target-files.js'
import { parseStandbyWatchPointer, standbyWatchFiles } from '../../src/providers/standby-watch-files.js'
import { standDown, type StandDownStage, type StandDownWay } from './stand-down-rehearsal.js'
import { DEFAULT_PERMIT_PARAMS } from '../../src/core/leader/permit/types.js'

const said = (ids: string[], held: Held[]) => held.map((h, i) => `${ids[i]} #${h?.number} ${h?.kind} of ${h?.holder}`).join('; ')

/**
 * Who answered B while A was gone, from the witnesses' own records (each read where it is kept): cut off, A's own door
 * (w-a, served by A's server that runs on) takes B's record too; killed or asleep it answers nobody and still holds A's,
 * and B leads on the other two.
 */
async function whoAnsweredB(c: Checks, w: RemoteWorld, fault: TakeoverFault, validMs: number): Promise<void> {
  const label = `takeover (${fault})`
  const ids = w.witnessIds
  const read = () => Promise.all(ids.map((id) => recordAt(w.witnessRoot[id]!, w.walnutId, id)))
  const others = (held: Held[]) => held.every((h, i) => ids[i] === 'w-a' || h?.holder === w.b.id)
  if (fault === 'cut') {
    // B's grant went to a majority; w-a takes B's record by the grant or by a renew of B's (every renewEveryMs).
    const ok = await waitFor('w-a to hold B', async () => { const h = await read(); return h[ids.indexOf('w-a')]?.holder === w.b.id && others(h) }, validMs + 2 * DEFAULT_PERMIT_PARAMS.renewEveryMs, 1_000).then(() => true, () => false)
    c.add(`${label}: A's own door (w-a) still answers B while A is cut off: all three witnesses hold B (a majority without A)`, ok, said(ids, await read()))
    return
  }
  const held = await read()
  c.add(`${label}: A's door (w-a) answered nobody while A was ${fault === 'kill' ? 'killed' : 'asleep'}: it still holds A's record, B leads on w-b and w-k`, held[ids.indexOf('w-a')]?.holder === w.a.id && others(held), said(ids, held))
}

type WorldOpts = { portA: number; portB: number; inProcessDaemon: InProcessDaemonSetting; log: (s: string) => void; world?: MakeWorld; watchByDaemon?: boolean }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const lastLines = (t: string, n: number) => t.trim().split('\n').slice(-n).join(' | ')

/**
 * B's daemon's standby watch (daemon-standby-watch.ts), its files beside B's machine id: the pointer the batches'
 * receive keeps, the pid file of the child it runs, and that child's log. Nothing here starts or ends it.
 */
function daemonWatch(c: Checks, w: RemoteWorld, label: string): { watch: () => Promise<WatchOnB>; ended: () => Promise<void> } {
  const io = w.io(w.b)
  // Beside the machine id file B's daemon and its batches' receive run with (remote-world.ts watchByDaemon).
  const files = standbyWatchFiles({ HOME: w.b.dir, WALNUT_MACHINE_ID_FILE: w.b.idFile })
  const text = async () => (await io.op('text', files.log)) ?? ''
  const pid = async (): Promise<number | null> => { try { return (JSON.parse((await io.op('text', files.pid)) ?? '') as { pid?: number }).pid ?? null } catch { return null } }
  const running = async () => { const p = await pid(); return p !== null && p > 1 && await io.op('alive', p) }
  return {
    watch: async () => {
      const pointer = parseStandbyWatchPointer((await io.op('text', files.pointer)) ?? '')
      c.add(`${label}: B's watch pointer, beside its machine id, names B's standby folder (the batches' receive wrote it)`, !!pointer && path.resolve(pointer.standbyDir) === path.resolve(w.b.standbyDir), `${files.pointer}: ${JSON.stringify(pointer)}`)
      const up = await waitFor('B\'s daemon to start its watch', running, 60_000, 1_000).then(() => true, () => false)
      c.add(`${label}: B's daemon starts the standby watch by itself (its pid file names a live child; the rehearsal starts none)`, up, `${files.pid}: ${(await io.op('text', files.pid)) ?? 'none'}`)
      return { by: 'B\'s daemon\'s standby watch', text, end: async () => {} }
    },
    ended: async () => {
      const gone = await waitFor('B\'s daemon watch to end', async () => !(await running()), 90_000, 1_000).then(() => true, () => false)
      // Past the daemon's look (every 15 s): it starts none again on a folder a takeover made this machine lead from.
      await sleep(20_000)
      const again = await running()
      c.add(`${label}: B's daemon's watch ended once the takeover made B the leader, and none started again (20 s later)`, gone && !again,
        `${gone ? 'ended' : 'still running'}${again ? `; running again: ${await pid()}` : ''}; its log: ${lastLines(await text(), 2).slice(0, 300)}`)
    },
  }
}

/**
 * A session working in A's data home (Main, Ask Walnut and the routines run there): it answers on A, and a batch of
 * the sessions' records (the carry) reaches B after that. Once B leads: its row on B names B's home, its records
 * placed, its history in the folder Claude Code names there, and a turn on B answers, the turn on A in its history.
 */
/**
 * What A's logs say ended session `sid`'s CLI: the taken-over stop of A's server (boot.ts), A's daemon's sweep of a
 * handed-over home (daemon-handed-over-sweep.ts), or the last lines of A's daemon about it.
 */
async function howEnded(w: RemoteWorld, sid: string): Promise<string> {
  const io = w.io(w.a)
  const dir = path.join(w.a.dir, 'daemon')
  const names = ((await io.op('ls', dir).catch(() => null)) ?? []).filter((n) => /^daemon-.*\.log$/.test(n)).sort()
  const daemon = (await Promise.all(names.map((n) => io.op('text', path.join(dir, n)).catch(() => null)))).flatMap((t) => (t ?? '').split('\n')).filter((l) => l.includes(sid))
  const swept = daemon.find((l) => /handed-over home: the session is ended/.test(l))
  if (swept) return `A's daemon's sweep of the handed-over home: ${swept.slice(0, 240)}`
  const stop = (await serverLog(w.a, /taken over: the sessions in the data home are stopped here/).catch(() => []))[0]
  if (stop) return `A's server's taken-over stop: ${JSON.stringify(stop).slice(0, 240)}`
  return daemon.length ? `A's daemon's last lines about it: ${daemon.slice(-3).map((l) => l.slice(0, 200)).join(' | ')}` : 'no line of A names it'
}

function dataHomeSession(c: Checks, w: RemoteWorld, label: string, fault: TakeoverFault): { before: () => Promise<void>; onB: () => Promise<void>; leftOnA: () => Promise<void> } {
  const said = `ROUND takeover home on A ${fault}`
  let s: { taskId: string; sid: string } | null = null
  return {
    before: async () => {
      const taskId = (await w.api(w.a, 'POST', '/api/tasks', { title: 'A session in the data home', project: 'Rehearsal' })).json?.task?.id as string
      const t = await sessionTurn(w, w.a, { taskId, message: said, cwd: w.a.home })
      const ok = t.ok && await waitFor('the data-home session to answer on A', async () => ((await answersOn(w, w.a, t.sid)).get(`echo: ${said}`) ?? 0) > 0, 120_000).then(() => true, () => false)
      if (!c.add(`${label}: a session in A's data home answers there`, ok, t.why ?? t.sid)) return
      const since = Date.now()
      const batch = await waitForBatch(carryTargetDir(w.b.standbyDir), since, 180_000).catch(() => null)
      if (!c.add(`${label}: a batch of the sessions' records (the carry) reaches B after that answer`, batch !== null, `carry batch ${batch ?? 'none'} at ${carryTargetDir(w.b.standbyDir)}`)) return
      s = { taskId, sid: t.sid }
    },
    onB: async () => {
      if (!s) return
      const io = w.io(w.b)
      const row = await waitFor('the data-home session placed on B', async () => {
        const r = await sessionOn(w, w.b, s!.sid)
        return r?.cwd === w.b.home && r?.leaderSwitch?.moved?.records === 'placed' ? r : null
      }, 180_000, 1_000).catch(() => null)
      const file = transcriptIn(w.b, w.b.home, s.sid)
      const now = await sessionOn(w, w.b, s.sid)
      c.add(`${label}: the session in A's data home moved with the takeover: on B its folder is B's home, its records placed, its history in the folder Claude Code names there`,
        !!row && (!row.host || row.host === '__local__') && ((await io.op('text', file)) ?? '').includes(said),
        `cwd ${now?.cwd}; host ${now?.host ?? null}; records ${now?.leaderSwitch?.moved?.records ?? 'no stamp'}${now?.leaderSwitch?.why ? ` (${String(now.leaderSwitch.why).slice(0, 200)})` : ''}; transcript ${await io.op('size', file) ?? 'missing'} B at ${file}`)
      if (!row) return
      const next = `ROUND takeover home on B ${fault}`
      const a = await turnAnswered(w, w.b, s.taskId, s.sid, next)
      const t = (await io.op('text', file)) ?? ''
      c.add(`${label}: the session goes on on B, the same id, its turn on A in its history`, a.ok && t.includes(next) && t.includes(said), `${a.why}; ${a.echo.slice(0, 200)}`)
    },
    // At the end, A back as the standby: no process works in its old home (a cut or a sleep: its server stopped the
    // session's CLI when it learned it was taken over, boot.ts stopTakenOverSessions; a kill: the CLI outlived the
    // server, and A's daemon, which the standby keeps, ended it after adopting it, daemon-handed-over-sweep.ts).
    leftOnA: async () => {
      if (!s) return
      let left: unknown[] = []
      const gone = await waitFor('no process in A\'s old home', async () => (left = await w.io(w.a).op('processesIn', [w.a.home])).length === 0, 90_000, 2_000).then(() => true, () => false)
      c.add(`${label}: at the end no process works in A's old home (the data-home session's CLI ended on A)`, gone, `${JSON.stringify(left.slice(0, 5))}; how it ended: ${await howEnded(w, s.sid)}`)
    },
  }
}

/** B's own Hosts page once it leads: "Taken over", from A, the takeover its home recorded (hosts-view.ts takenOverOf). */
async function takenOverOnB(c: Checks, label: string, w: RemoteWorld): Promise<void> {
  const rec = (await w.io(w.b).op('readTakeovers', w.b.home))[0]
  const r = await waitFor('B\'s page to say it took over', async () => {
    const g = await w.api(w.b, 'GET', '/api/leader-hosts').catch(() => null)
    return g?.json?.takenOver ? g.json : null
  }, 60_000, 1_000).catch(() => null) as { takenOver?: { id: string; from: string; to: string; ledAt: string; takenAt: string }; here?: { leads?: boolean } } | null
  c.add(`${label}: B's Hosts page says it took over from A (Taken over), the takeover its home recorded, from the copy's moment`,
    !!rec && r?.takenOver?.id === rec.id && r.takenOver.from === w.a.id && r.takenOver.to === w.b.id && r.takenOver.takenAt === rec.takenAt && r.here?.leads === true,
    JSON.stringify({ page: r?.takenOver ?? null, leads: r?.here?.leads, recorded: rec ? { id: rec.id, takenAt: rec.takenAt } : null }))
}

/**
 * Whether the companion carries a console read to the leader at all: its forward knows the leader only through its
 * backup leader (v1-forward/proxy.ts `primary`, the capability `backup-leader`, on by default on a companion). This
 * world's companion runs without it (remote-world.ts: bridge-door and witness-door only, so it never stands in for A),
 * so here it answers every such read itself, and the reads say so (`no-leader`).
 */
async function companionCarries(w: RemoteWorld): Promise<boolean> {
  const r = await fetch(`http://127.0.0.1:${w.companion.port}/api/leader`, { headers: { authorization: `Bearer ${w.companion.tokens.mac}` }, signal: AbortSignal.timeout(10_000) })
    .then((x) => x.json()).catch(() => null) as Record<string, unknown> | null
  return !!r && 'primaryHeard' in r
}

/** One answer of the companion to a phone's read of the Hosts page (GET /api/leader-hosts), as it came (`t`: when). */
interface PhoneRead { t: number; status: number; on?: boolean; canAct?: boolean; away: boolean; state?: string; leader?: string; gone?: boolean; stale?: boolean; keeps?: boolean }

/**
 * A phone's view while A is gone (docs/reference/leader-switch-hosts.md, "On a phone, with the leader away"): from
 * before the fault until B leads, a phone's read of the Hosts page through the companion, every second. While A answers
 * the companion carries it to A (A's own facts, read as a caller off it); once A is gone the companion answers it
 * itself from the notes B's watch left at its witness (w-k): what it says must be what the watch said, and with A killed
 * it says A's permission ran out while B's watch counted.
 */
function phoneAway(w: RemoteWorld): { stop(): Promise<PhoneRead[]>; forward(): Promise<string>; answered(n: number, ms: number): Promise<boolean> } {
  const reads: PhoneRead[] = []
  let on = true
  let told = () => {}
  // The companion's forward to the Mac as it says it (GET /api/leader): why a read was answered on the box.
  const forward = async () => {
    const r = await fetch(`http://127.0.0.1:${w.companion.port}/api/leader`, { headers: { authorization: `Bearer ${w.companion.tokens.mac}` }, signal: AbortSignal.timeout(10_000) })
      .then((x) => x.json()).catch(() => null) as { leader?: unknown; forward?: { forwarded?: number; answeredHere?: Record<string, number>; lastAnsweredHere?: unknown } } | null
    return JSON.stringify({ leader: r?.leader ?? null, forwarded: r?.forward?.forwarded ?? null, answeredHere: r?.forward?.answeredHere ?? null, last: r?.forward?.lastAnsweredHere ?? null })
  }
  let firstForward = ''
  const loop = (async () => {
    firstForward = await forward()
    while (on) {
      const r = await fetch(`http://127.0.0.1:${w.companion.port}/api/leader-hosts`, { headers: { authorization: `Bearer ${w.companion.tokens.phone}` }, signal: AbortSignal.timeout(10_000) })
        .then(async (x) => ({ status: x.status, json: await x.json().catch(() => null) as any }))
        .catch(() => null)
      // The time it was answered: a read sent before the fault and answered after it is not one A answered.
      const t = Date.now()
      const a = r?.json?.away
      if (r) { reads.push({ t, status: r.status, on: r.json?.on, canAct: r.json?.canAct, away: !!a, ...(a ? { state: a.watch?.state, leader: a.watch?.leader, gone: a.watch?.gone, stale: a.stale, keeps: a.keeps } : {}) }); told() }
      await sleep(1_000)
    }
  })()
  // Whether `n` reads were answered within `ms`: the fault waits for them, so the reads while A answers are there to judge.
  const answered = async (n: number, ms: number) => {
    const end = Date.now() + ms
    while (reads.length < n && on && Date.now() < end) await new Promise<void>((r) => { told = r; setTimeout(r, 1_000) })
    return reads.length >= n
  }
  return { stop: async () => { on = false; await loop; return reads }, forward: async () => `at the start ${firstForward}; now ${await forward()}`, answered }
}

/** The states B's watch said, in its log's order (`<time>  <state>: <why>`, commands/leader.ts runLeaderWatch). */
function watchStates(text: string): string[] {
  return text.split('\n').map((l) => /^\S+\s+(off|watching|gone|waiting-for-person|started|given-up)\b/.exec(l)?.[1]).filter((x): x is string => !!x)
}

function phoneChecks(c: Checks, label: string, fault: TakeoverFault, w: RemoteWorld, reads: PhoneRead[], watchText: string, faultAt: number, forward: string, carries: boolean): void {
  const said = watchStates(watchText)
  const away = reads.filter((r) => r.away)
  // Answered by the fault's own moment: the wait for the phone's reads ends on an answer, and the fault can start in that same ms.
  const before = reads.filter((r) => r.t <= faultAt)
  const shown = [...new Set(away.filter((r) => !r.stale).map((r) => `${r.state} ${r.leader ?? '-'} ${r.gone ?? '-'}`))]
  const summary = `${reads.length} reads (${before.length} before the fault), ${away.length} answered by the companion from the watch's notes; fresh ones: [${shown.join('; ')}]; the watch said: [${[...new Set(said)].join(', ')}]; statuses ${[...new Set(reads.map((r) => r.status))].join(', ')}`
  if (carries) {
    // While A answered, the companion carried each read to A: its own facts, as a caller off it (no key).
    c.add(`${label}: while A answers, a phone's read of the Hosts page through the companion is A's own page, read only`,
      before.length > 0 && before.every((r) => r.status === 200 && r.on === true && !r.away && r.canAct === false), `${summary}; the companion's forward: ${forward}`)
  } else {
    // A companion that carries nothing (companionCarries) answers from the watch's notes even while A answers: never No leader.
    c.add(`${label}: while A answers, the companion (no backup leader in this world, so it carries no read) answers a phone's read itself from B's watch's notes, read only, never a fresh gone`,
      before.length > 0 && before.every((r) => r.status === 200 && r.on === true && r.away && r.canAct === false && !(r.stale === false && r.gone === true)), `${summary}; the companion's forward: ${forward}`)
  }
  // Each fresh reading the phone got is a state B's watch said, with A as the leader it names.
  const unknown = away.filter((r) => !r.stale && (!r.state || !said.includes(r.state) || (r.leader !== undefined && r.leader !== w.a.id)))
  if (fault !== 'kill') {
    // A cut off or asleep may still hold the companion's link: what the phone read is told, not judged.
    c.add(`${label}: what a phone read through the companion while A was gone (told only)`, true, summary)
    return
  }
  c.add(`${label}: with A killed, a phone's read through the companion is answered by the companion itself from B's watch's notes: A's permission ran out (gone), as the watch said`,
    away.some((r) => !r.stale && r.keeps && r.state === 'gone' && r.leader === w.a.id && r.gone === true) && said.includes('gone') && unknown.length === 0, summary)
}

/**
 * A world of its own with the takeover on, booted, A leading on the product's clocks: then `body` with A's server's
 * pid and the lease. The world stops at the end either way.
 */
async function inTakeoverWorld(root: string, c: Checks, label: string, opts: WorldOpts, times: Record<string, string>, notes: string[], body: (w: RemoteWorld, pidA: number, validMs: number, walnutId: string) => Promise<void>): Promise<void> {
  let w: RemoteWorld
  try {
    w = await (opts.world ?? makeRemoteWorld)(root, {
      portA: opts.portA, portB: opts.portB, log: opts.log, inProcessDaemon: opts.inProcessDaemon,
      takeover: { ...TAKEOVER_ON }, machineEnv: (m) => ({ WALNUT_LEADER_SWITCH_CUT_FILE: cutFile(m) }),
      ...(opts.watchByDaemon ? { watchByDaemon: true } : {}),
    })
  } catch (err) {
    c.add(`${label}: the world starts (every machine, daemon and link; leader_switch.takeover on)`, false, err instanceof Error ? err.message : String(err))
    return
  }
  try {
    opts.log(`--- ${label}: a world of its own, the takeover on`)
    if (!shortEnough(c, w)) return
    const boot: Record<string, string> = {}
    const booted = await bootWorld(c, w, { log: opts.log, times: boot, notes })
    for (const [k, v] of Object.entries(boot)) times[`${label}: ${k}`] = v
    if (!booted) return
    const pidA = await w.side(w.a).runningPid()
    const validMs = (await readPermitParams(w.a)).validMs
    if (!c.add(`${label}: A leads on the product's permit clocks (a ${(validMs / 1000).toFixed(0)} s lease), its server the rehearsal's own (the one process a fault signals)`, !!pidA && validMs === DEFAULT_PERMIT_PARAMS.validMs, `pid ${pidA}, lease ${validMs} ms`)) return
    await body(w, pidA!, validMs, booted.walnutId).catch((err: unknown) => {
      c.add(`${label}: ran to its end`, false, err instanceof Error ? err.stack ?? err.message : String(err))
    })
  } finally {
    await w.stop().catch(() => {})
  }
}

export async function rehearseRemoteTakeover(root: string, c: Checks, fault: TakeoverFault, opts: WorldOpts, times: Record<string, string>, notes: string[]): Promise<void> {
  const label = `takeover (${fault})`
  await inTakeoverWorld(root, c, label, { ...opts, watchByDaemon: true }, times, notes, async (w, pidA, validMs, walnutId) => {
    const watch = daemonWatch(c, w, label)
    const session = dataHomeSession(c, w, label, fault)
    let phone: ReturnType<typeof phoneAway> | null = null
    let watchOnB: WatchOnB | null = null
    // With LEADER_HOSTS_BROWSER=<dir>, a phone walks the Hosts page through the companion across the kill (phone-away-browser.ts).
    let faulted = () => {}
    let faultAt = Infinity
    let bLeads = () => {}
    let walk: Promise<string | null> | null = null
    let carries = false
    const startWalk = async () => {
      const out = process.env.LEADER_HOSTS_BROWSER
      if (!out || fault !== 'kill') return
      const { phoneAwayBrowser } = await import('./phone-away-browser.js')
      walk = phoneAwayBrowser({
        c, url: `http://127.0.0.1:${w.companion.port}/`, token: w.companion.tokens.phone, out, label, log: opts.log, carries,
        faulted: new Promise((r) => { faulted = r }), bLeads: new Promise((r) => { bLeads = r }),
      })
    }
    const stage: TakeoverStage = {
      a: w.a, b: w.b, api: (...a) => w.api(...a), io: (m) => w.io(m), validMs, byHand: (m, l, t) => w.byHand(m, l, t),
      watchB: async () => {
        watchOnB = await watch.watch(); carries = await companionCarries(w); phone = phoneAway(w); await startWalk()
        // A watch already watching lets the fault come at once: the phone's first reads come before it (a loaded host
        // answers a read in seconds; 2026-12-03 cut and sleep had none before the fault). Not there in time: the check says so.
        if (!await phone.answered(2, 60_000)) opts.log(`${label}: the phone had fewer than 2 reads answered within 60 s; the fault comes anyway`)
        return watchOnB
      },
      beforeFault: session.before,
      afterFault: (_f, at) => { faultAt = at; faulted() },
      whileGone: async (f) => {
        bLeads()
        if (walk) await walk
        const p = phone as ReturnType<typeof phoneAway> | null
        const reads = p ? await p.stop() : []
        phoneChecks(c, label, f, w, reads, watchOnB ? await watchOnB.text() : '', faultAt, p ? await p.forward() : '', carries)
        await takenOverOnB(c, label, w)
        await whoAnsweredB(c, w, f, validMs)
        await watch.ended()
        await session.onB()
      },
      atEnd: async () => {
        await everyWitnessHoldsLeader({ c, w, roles: { leader: w.b, other: w.a } }, label, walnutId)
        await session.leftOnA()
      },
    }
    try {
      await takeoverFault(c, stage, fault, pidA, times, opts.log)
    } finally {
      // A scenario that ended early: the phone's walk and reads end with it.
      faulted(); bLeads()
      if (walk) await walk
      await (phone as ReturnType<typeof phoneAway> | null)?.stop()
    }
  })
}

/**
 * The experiment turned off on the leader (stand-down-rehearsal.ts), in the same world: B's cut from A is A's copy
 * link and B's link to A (the doors stay: B reaches every witness), and each witness's record is read where it is kept.
 */
export async function rehearseRemoteStandDown(root: string, c: Checks, way: StandDownWay, opts: WorldOpts, times: Record<string, string>, notes: string[]): Promise<void> {
  const label = `stand-down (${way})`
  await inTakeoverWorld(root, c, label, opts, times, notes, async (w, pidA, validMs, walnutId) => {
    const stage: StandDownStage = {
      a: w.a, b: w.b, api: (...a) => w.api(...a), io: (m) => w.io(m), validMs, byHand: (m, l, t) => w.byHand(m, l, t),
      cutStandby: (cut) => { for (const l of [w.links.copy, w.links.bToA]) l.setMode(cut ? 'severed' : 'pass') },
      // host-off: w-b's service runs with the experiment off in its config copy; 'cut' also takes w-b's direct door and
      // w-k out of reach (for everyone: a door is one proxy), so A's stand-down needs w-b's answer over way c; 'mend'
      // brings the doors back (the experiment stays off there).
      hostOff: (step) => {
        if (step === 'cut' && !w.wayCExperiment(false)) return false
        for (const l of [w.links.doorB, w.links.doorK]) l.setMode(step === 'cut' ? 'drop-hold' : 'pass')
        return true
      },
      witnessRecords: async () => Promise.all(w.witnessIds.map(async (id) => {
        const h = await recordAt(w.witnessRoot[id]!, walnutId, id)
        return h ? { witness: id, number: h.number, kind: h.kind, holder: h.holder, ...(h.by ? { by: h.by } : {}), ...(h.progress?.by ? { stampedBy: h.progress.by } : {}) } : null
      })),
    }
    await standDown(c, stage, way, pidA, times, opts.log)
  })
}
