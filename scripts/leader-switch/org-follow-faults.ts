/**
 * Rehearsal (a)'s org-node faults (`--remote --only org-nodes-faults`; design: leader switch, section 11, acceptance
 * items 7 and 8). Three VPs on the leader's own daemon, then the switch; the new leader's follow
 * (org/agents-follow.ts) meets:
 *
 *   (7) a VP whose move fails before its old session is stopped: its task works in an isolated workspace (a git
 *       worktree of a repository on the old machine), which a move refuses up front (engine-switch.ts
 *       `workspace_task`), before the old session is touched. It stays on the old machine, its CLI never stopped,
 *       and answers there through the new leader; its follow record and `walnut leader switch --status` say
 *       `stayed` and why (the card of the design is not built: they stand in for it). A plain VP moves beside it.
 *   (8) a VP whose new session's start loses its answer: the new leader's own session daemon (a program of its own,
 *       `--in-process-daemon off`) is paused (SIGSTOP) the moment the move's start writes the new session's row, and
 *       resumed (SIGCONT) once the move says the start is in doubt. Meanwhile the move waits (`switching`, the doubt
 *       in its error), the old session is not started again, and a message sent to the VP is held; after it the
 *       start in doubt is stopped through its owner, and the follow moves the VP from its record, the message
 *       answered once. With the daemon in the server's process there is no process to pause: item 8 is left out
 *       and the run says so.
 */
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { ioAt } from './machine-io.js'
import { startOrgNode, type Follow, type OrgKit } from './org-follow-rehearsal.js'

const LOCAL = (h: unknown) => !h || h === '__local__'

/** A machine's permit as GET /api/leader/status gives it (switch/runtime.ts status()). */
export type PermitNow = { mayAct?: boolean; record?: { number?: number; holder?: string } | null } | null | undefined

/**
 * `to` leads by the switch under way: it may act on a record of its own newer than `before`, the record the old leader
 * led with before the switch. Without that number (null) "newer than the old lead" cannot be judged, so nothing leads
 * by this switch: taking any mayAct then would bring back the false red of an older lead of `to` (the scenario stops
 * and says so instead, see ledNumberOf).
 */
export function leadsByThisSwitch(p: PermitNow, to: string, before: number | null): boolean {
  return before !== null && p?.mayAct === true && p.record?.holder === to && (p.record?.number ?? -1) > before
}

/**
 * The number of the record a machine leads with now, read up to `tries` times `waitMs` apart (a status that fails or
 * has no permit yet is not an answer); null when it never gave one.
 */
export async function ledNumberOf(permitOf: () => Promise<PermitNow>, tries = 5, waitMs = 1_000): Promise<number | null> {
  for (let i = 0; i < tries; i++) {
    const n = (await permitOf().catch(() => null))?.record?.number
    if (typeof n === 'number') return n
    if (i < tries - 1) await new Promise((r) => setTimeout(r, waitMs))
  }
  return null
}

export async function orgNodesFaults(k: OrgKit): Promise<void> {
  const { c, w, roles } = k
  const L = roles.leader
  const O = roles.other
  const label = 'org nodes faults'
  const tag = randomBytes(3).toString('hex')
  const io = ioAt(L.dir)

  // ---- (7) a VP whose task works in an isolated workspace: a git worktree of a repository on L ----
  const repo = path.join(L.dir, 'work', `ws-${tag}`)
  await io.op('mkdir', repo)
  await io.op('git', repo, ['init', '-q'])
  await io.op('git', repo, ['-c', 'user.name=Rehearsal', '-c', 'user.email=rehearsal@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'start'])
  const madeW = await w.api(L, 'POST', '/api/v1/org/vps', { name: `Rehearsal VP in a workspace ${tag}` })
  const wTask = madeW.json?.task?.id as string | undefined
  if (!c.add(`${label}: a VP is made on ${L.id}`, !!wTask, `${madeW.status} ${JSON.stringify(madeW.json)?.slice(0, 200)}`)) return
  const cwdSet = await w.api(L, 'PATCH', `/api/tasks/${wTask}`, { cwd: repo })
  const asked = await w.api(L, 'POST', `/api/workspaces/task/${wTask}`, { provider: 'git-worktree' })
  const ws = await k.waitFor('the VP\'s workspace to be ready', async () => {
    const t = (await w.api(L, 'GET', `/api/tasks/${wTask}`)).json?.task
    return t?.workspace?.state === 'ready' && t.workspace.root ? t.workspace as { root: string; state: string } : (t?.workspace?.state === 'failed' ? false : null)
  }, 180_000, 1_000).catch(() => null)
  if (!c.add(`${label}: its task works in an isolated workspace on ${L.id} (a git worktree)`, !!ws, `cwd ${cwdSet.status}; workspace ${asked.status} ${JSON.stringify(asked.json?.task?.workspace ?? asked.json)?.slice(0, 200)}; root ${ws?.root ?? 'none'}`)) return
  const vpW = await startOrgNode(k, L, wTask!, `ROUND vpw ${tag} on A`, { cwd: ws!.root })
  if (!c.add(`${label}: that VP runs on ${L.id}'s own daemon in its workspace, and answers`, !!vpW.sid && vpW.answered && LOCAL(vpW.host), `${vpW.why || vpW.sid}; host ${vpW.host ?? null}; cwd ${vpW.cwd}`)) return
  const pidW = await k.cliPidOf(k.daemonDir(L), vpW.sid)

  // A VP that moves as usual, beside it.
  const vpN = await startOrgNode(k, L, null, `ROUND vpn ${tag} on A`, { name: `Rehearsal VP plain ${tag}` })
  if (!c.add(`${label}: a second VP runs on ${L.id}'s own daemon, and answers`, !!vpN.sid && vpN.answered && LOCAL(vpN.host), vpN.why || vpN.sid)) return

  // ---- (8) a VP whose new session's start loses its answer: only with the daemon a program of its own ----
  const doubt = !k.inProcess
  const vpD = doubt ? await startOrgNode(k, L, null, `ROUND vpd ${tag} on A`, { name: `Rehearsal VP in doubt ${tag}` }) : null
  if (vpD && !c.add(`${label}: a third VP runs on ${L.id}'s own daemon, and answers`, !!vpD.sid && vpD.answered && LOCAL(vpD.host), vpD.why || vpD.sid)) return
  if (!doubt) k.times[`${label}: item 8 (a start whose answer is lost)`] = 'not run: the session daemon runs in the server\'s process here, so no daemon process can be paused; run with --in-process-daemon off'
  // The new leader's own daemon (its program, published in daemon.port), paused at the start's row.
  const dDir = k.daemonDir(O)
  const daemonPid = async () => { const port = await ioAt(dDir).op('daemonPort', dDir); return port ? ioAt(dDir).op('listenerPid', port) : null }
  const pidO = doubt ? await daemonPid() : null
  if (doubt && !c.add(`${label}: ${O.id}'s session daemon is a process of its own`, !!pidO, `pid ${pidO}`)) return
  // Its watch ends when this scenario ends (`cancel`), so it never pauses the daemon later; a resume is sent then too.
  // It reads O's sessions store only once O leads: a reader beside the promotion broke it ("promote: attempt to write a
  // readonly database", the first run of this scenario). O leads by this switch only with a record newer than the one
  // L leads with before it: a server of O that led in an earlier scenario of the run may still say mayAct before the
  // switch replaces it (2026-12-06, the whole off-mode run: the watch began before O's trial, and took the switch's own
  // restarts of O's servers for a server gone).
  const cancel = path.join(O.dir, `org-faults-${tag}.done`)
  const known = vpD ? await io.op('taskSessionIds', path.join(L.home, 'sessions.sqlite'), vpD.taskId) : []
  type Paused = { sid?: string; at?: string; timedOut?: true; why?: string }
  const watch: { pausing: Promise<Paused> | null } = { pausing: null }
  const permitOf = async (m: typeof O): Promise<PermitNow> => (await w.api(m, 'GET', '/api/leader/status').catch(() => null))?.json?.permit
  const ledBefore = { number: null as number | null }
  const serverLog = path.join(O.home, 'local', 'leader-switch', 'server-leader.log')
  let logFrom: number | undefined
  const leadsNow = (p: PermitNow, to: typeof O) => leadsByThisSwitch(p, to.id, ledBefore.number)
  const watchOnceLeading = async (_from: unknown, to: typeof O) => {
    if (!vpD || !pidO) return
    const leads = await k.waitFor(`${to.id} to lead by this switch`, async () => leadsNow(await permitOf(to), to) || null, 300_000, 100).then(() => true).catch(() => false)
    watch.pausing = leads
      // A server of O that dies meanwhile ends the watch, named (its log is the switch's: side.ts spawnServer).
      ? ioAt(O.dir).op('pauseAtNewSession', { db: path.join(O.home, 'sessions.sqlite'), taskId: vpD.taskId, known, pid: pidO, under: O.dir, timeoutMs: 900_000, cancel, server: { port: to.port, log: serverLog, logFrom } })
      : Promise.resolve<Paused>({ timedOut: true, why: `${to.id} did not lead` })
  }
  const resume = async () => { if (pidO) await ioAt(O.dir).op('resumePid', pidO, O.dir).catch(() => false) }

  try {
    // ---- the switch ----
    await k.writeAndBatch('org-nodes-faults')
    ledBefore.number = await ledNumberOf(() => permitOf(L))
    if (!c.add(`${label}: ${L.id}'s record number is known before the switch (without it "leads by this switch" cannot be judged)`, ledBefore.number !== null, ledBefore.number === null ? `GET /api/leader/status on ${L.id} gave no permit record in 5 tries` : `#${ledBefore.number}`)) return
    // O's server log as it is now: a crash between O's mayAct and the start of the watch must still be in what it quotes.
    const size = await ioAt(O.dir).op('size', serverLog).catch(() => undefined)
    logFrom = size === undefined ? undefined : size ?? 0
    const sw = await k.runSwitch(`${label}: switch ${L.id} -> ${O.id}`, watchOnceLeading)
    if (!c.add(`${label}: the switch ${L.id} -> ${O.id} completes`, sw.state?.step === 'done' && sw.target?.step === 'done', `exit ${sw.code}: ${sw.out.trim().split('\n').slice(-2).join(' | ')}`)) return
    const follow = async () => (await w.api(O, 'GET', '/api/leader/agents-follow').catch(() => null))?.json?.follow as Follow | null
    const nodeOf = async (taskId: string) => (await follow())?.nodes.find((n) => n.taskId === taskId)

    // (8) The VP whose start loses its answer.
    if (vpD && pidO) {
      const paused: Paused = await (watch.pausing ?? Promise.resolve<Paused>({ timedOut: true, why: 'no watch' }))
      const t0 = paused.at ? Date.parse(paused.at) : Date.now()
      if (!c.add(`${label}: ${O.id}'s daemon is paused (SIGSTOP) the moment the move's start writes the new session's row`, !!paused.sid, paused.why ?? `${paused.sid} at ${paused.at}`)) return
      const inDoubt = await k.waitFor('the move to say its start is in doubt', async () => {
        const sw2 = (await w.api(O, 'GET', `/api/tasks/${vpD.taskId}`)).json?.task?.engine_switch
        return sw2?.state === 'switching' && /was not confirmed/.test(sw2.error ?? '') ? sw2 : null
      }, 600_000, 2_000).catch(() => null)
      c.add(`${label}: the move waits: the task's switch stays \`switching\` and its error says the new session's start is in doubt`, !!inDoubt, `${inDoubt?.state}: ${inDoubt?.error?.slice(0, 200) ?? 'no doubt noted'}`)
      const nodeD = await nodeOf(vpD.taskId)
      c.add(`${label}: its follow record says it is moving (not moved, not stayed)`, nodeD?.state === 'moving', `${nodeD?.state} (${nodeD?.why ?? ''})`)
      // A message for the VP meanwhile: it waits, held for the move.
      const held = `ROUND held ${tag}`
      const sent = await w.api(O, 'POST', `/api/v1/sessions/${vpD.sid}/messages`, { message: held, text: held })
      await new Promise((r) => setTimeout(r, 15_000))
      const runsA = ((await ioAt(L.dir).op('mockRuns', L.dir)) as Array<{ at: string; sid: string; what: string }>).filter((r) => r.sid === vpD.sid && r.what === 'start' && Date.parse(r.at) >= t0)
      const oldPid = await k.cliPidOf(k.daemonDir(L), vpD.sid)
      c.add(`${label}: meanwhile the old session is not started again on ${L.id}, and the message waits (answered by nobody)`,
        sent.status < 300 && runsA.length === 0 && !(await k.pidAlive(L, oldPid)) && (await k.echoes(O, vpD.sid, held)).length === 0,
        `send ${sent.status}; CLI starts of the old session since the pause ${runsA.length}; its pid ${oldPid}`)
      await resume()
      k.times[`${label}: ${O.id}'s daemon paused`] = `${((Date.now() - t0) / 1000).toFixed(0)} s`
      // After it: the start in doubt is stopped through its owner, the move fails the usual way, and the follow
      // moves the VP again from its record.
      const moved = await k.waitFor('the VP in doubt to move once the daemon is back', async () => { const n = await nodeOf(vpD.taskId); return n && (n.state === 'moved' || n.state === 'stayed') ? n : null }, 900_000, 2_000).catch(() => null)
      const f = await follow()
      c.add(`${label}: once the daemon is back the follow moves the VP from its record (a second try), and the follow is done`, moved?.state === 'moved' && (moved.tries ?? 0) >= 2 && !!f?.doneAt,
        `${moved?.state} after ${moved?.tries} tries (${moved?.why ?? ''}); done ${f?.doneAt ?? 'no'}`)
      const s1 = paused.sid!
      const s1Pid = await k.cliPidOf(dDir, s1)
      const s1Row = await k.sessionOn(O, s1)
      c.add(`${label}: the start in doubt does not run on beside it (stopped through its owner)`, !(await k.pidAlive(O, s1Pid)) && moved?.toSession !== s1,
        `${s1}: pid ${s1Pid}; ${s1Row?.process_status ?? 'no row'}${s1Row?.archived ? ', archived' : ''}; the moved session ${moved?.toSession}`)
      if (moved?.toSession) {
        const sids = [vpD.sid, s1, moved.toSession]
        await k.waitFor('the held message to be answered', async () => (await Promise.all(sids.map((s) => k.echoes(O, s, held)))).some((e) => e.length > 0) || null, 120_000).catch(() => null)
        const answers = await Promise.all(sids.map(async (s) => (await k.echoes(O, s, held)).length))
        c.add(`${label}: the message sent meanwhile is answered once (by the old session ${answers[0]}, the one in doubt ${answers[1]}, the moved one ${answers[2]})`, answers.reduce((a, b) => a + b, 0) === 1, JSON.stringify(answers))
        const rowD = await k.sessionOn(O, moved.toSession)
        const a = await k.turnAnswered(O, vpD.taskId, moved.toSession, `ROUND vpd ${tag} on B`)
        c.add(`${label}: the VP answers once on ${O.id}'s own daemon after it`, a.ok && LOCAL(rowD?.host), `${a.why}; host ${rowD?.host ?? null}`)
      }
    }

    // (7) The VP in the workspace stayed: its move refused before anything changed. Looked at after (8): the follow
    // moves one node at a time, and the paused start may come first.
    const stayed = await k.waitFor('the VP in the workspace to settle', async () => { const n = await nodeOf(vpW.taskId); return n && (n.state === 'stayed' || n.state === 'moved') ? n : null }, 300_000, 1000).catch(() => null)
    const rowW = await k.sessionOn(O, vpW.sid)
    c.add(`${label}: the VP whose move is refused before its old session is stopped (its isolated workspace) stays on ${L.id}, and its follow record says why`,
      stayed?.state === 'stayed' && /isolated workspace/.test(stayed.why ?? '') && rowW?.host === L.id && !rowW?.archived, `${stayed?.state}: ${stayed?.why}; host ${rowW?.host}; archived ${rowW?.archived ?? false}`)
    const pidW2 = await k.cliPidOf(k.daemonDir(L), vpW.sid)
    c.add(`${label}: its old session was never stopped (the same CLI runs on ${L.id})`, !!pidW && pidW2 === pidW && await k.pidAlive(L, pidW), `pid before ${pidW}, after ${pidW2}`)
    // The status names each node by its task's title (switch-command.ts), not its id.
    const st = await k.status(O)
    const nodes = ((st?.agents ?? st)?.nodes ?? []) as Array<{ title?: string; state?: string; why?: string }>
    const row = nodes.find((n) => String(n.title ?? '').startsWith(`Rehearsal VP in a workspace ${tag}`))
    c.add(`${label}: \`walnut leader switch --status\` on ${O.id} says it stayed, and why (it stands in for the card, not built)`, row?.state === 'stayed' && /isolated workspace/.test(row?.why ?? ''), row ? JSON.stringify(row).slice(0, 300) : `no such node in ${JSON.stringify(st ?? null).slice(0, 300)}`)
    const aW = await k.turnAnswered(O, vpW.taskId, vpW.sid, `ROUND vpw ${tag} on B`)
    c.add(`${label}: it answers once on ${L.id}, sent through ${O.id}`, aW.ok && await k.transcriptHas(L, vpW.sid, `ROUND vpw ${tag} on B`), aW.why)

    // The plain VP moved beside them, and answers on O.
    const mN = await k.waitFor('the plain VP to move', async () => { const n = await nodeOf(vpN.taskId); return n && (n.state === 'moved' || n.state === 'stayed') ? n : null }, 600_000, 1000).catch(() => null)
    const rowN = mN?.toSession ? await k.sessionOn(O, mN.toSession) : null
    const aN = mN?.toSession ? await k.turnAnswered(O, vpN.taskId, mN.toSession, `ROUND vpn ${tag} on B`) : { ok: false, why: 'not moved' }
    c.add(`${label}: the other VP is not held up: it moves to ${O.id}'s own daemon and answers there once`, mN?.state === 'moved' && LOCAL(rowN?.host) && aN.ok, `${mN?.state} (${mN?.why ?? ''}); host ${rowN?.host ?? null}; ${aN.why}`)
  } finally {
    // Never leave the daemon paused, whatever failed: the watch ends first, then the daemon goes on.
    if (watch.pausing) { await k.write(cancel, 'done'); await watch.pausing.catch(() => null) }
    await resume()
  }
}
