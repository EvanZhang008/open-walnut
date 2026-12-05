/**
 * Rehearsal (a)'s org-node scenario (`--remote --only org-nodes`; docs/reference/leader-switch.md, "Org nodes follow
 * the leader"): a VP and a lead run on the leader's own daemon in their own task folders, each with Claude Code's own
 * records of that folder (its memory, a task list, a folder cron), and a plain task beside them. After the switch the
 * new leader moves the two org nodes onto its own daemon one at a time (org/agents-follow.ts) with those records
 * (transfer/engine-records.ts); the lead is mid-turn at the switch and moves only once its turn ends. The plain task
 * stays on the old machine. Every check reads the machine that holds what it checks (machine-io.ts).
 *
 * Measured beside it (design: leader switch, section 11): the VP's Brief, Threads, Board and open requests are the same
 * on the new leader (item 3), its folder's cron fires on one machine at a time and never twice (item 5, the mock CLI's
 * emulation), the move's transcripts against the original (item 11, org-follow-records.ts), and the old machine's
 * console landing on the new leader (item 9, org-follow-console.ts). The faults (items 7, 8): org-follow-faults.ts.
 */
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import type { Checks } from './rehearsal.js'
import type { RemoteWorld } from './remote-world.js'
import type { Machine } from './world.js'
import { checkMoveTranscripts, cronOnOneMachine, cronFires, describeRecords, nodeRecords, seedNodeRecords } from './org-follow-records.js'
import { consoleLandsOnLeader, startMain } from './org-follow-console.js'

/** What the scenario takes from remote-rehearsal.ts (its helpers, passed in: no import cycle). */
export interface OrgKit {
  c: Checks
  w: RemoteWorld
  roles: { leader: Machine; other: Machine }
  waitFor<T>(what: string, f: () => Promise<T | null | false | undefined>, ms: number, every?: number): Promise<T>
  sessionOn(m: Machine, sid: string): Promise<Record<string, any> | null>
  turnAnswered(m: Machine, taskId: string, sid: string, message: string): Promise<{ ok: boolean; why: string; echo: string }>
  /** The mock CLI's answers holding `words` in a session's history, as `m`'s server reads it. */
  echoes(m: Machine, sid: string, words: string): Promise<string[]>
  /** Write a few tasks on the leader and wait for a standby batch (the switch's preflight wants it caught up). */
  writeAndBatch(label: string): Promise<void>
  /** The switch leader -> other; `during` runs while the command runs (from, to). */
  runSwitch(label: string, during?: (from: Machine, to: Machine) => Promise<void>): Promise<{ code: number | null; out: string; state: { step?: string; id?: string } | null; target: { step?: string } | null }>
  daemonDir(m: Machine): string
  text(p: string): Promise<string | null>
  exists(p: string): Promise<boolean>
  write(p: string, content: string): Promise<void>
  ls(p: string): Promise<string[] | null>
  cliPidOf(daemonDir: string, sid: string): Promise<number | null>
  pidAlive(m: Machine, pid: number | null): Promise<boolean>
  transcriptHas(m: Machine, sid: string, t: string): Promise<boolean>
  /** `walnut leader switch --status` on machine `m`, parsed. */
  status(m: Machine): Promise<Record<string, any> | null>
  /** Whether each machine's servers run its session daemon in their own process (experiment in_process_daemon). */
  inProcess: boolean
  /** The run's measured times and notes (printed after the checks). */
  times: Record<string, string>
}

export type Follow = { switchId: string; oldMachine: string; doneAt?: string; nodes: Array<{ taskId: string; state: string; at?: string; tries?: number; toSession?: string; why?: string; records?: { memory: number; missed: string[] } }> }

export interface OrgNode { taskId: string; sid: string; cwd: string; host?: unknown; answered: boolean; why: string }

/**
 * An org node on `m`'s own daemon answering `message`: the VP task `taskId`, or a new one named `o.name`; its session
 * started there (in `o.cwd`, else where its start puts it), or, when org autostart started it first, sent the message.
 */
export async function startOrgNode(k: OrgKit, m: Machine, taskId: string | null, message: string, o: { name?: string; cwd?: string } = {}): Promise<OrgNode> {
  const { w } = k
  if (!taskId) {
    const made = await w.api(m, 'POST', '/api/v1/org/vps', { name: o.name ?? `Rehearsal VP ${randomBytes(3).toString('hex')}` })
    taskId = made.json?.task?.id as string | undefined ?? null
    if (!taskId) return { taskId: '', sid: '', cwd: '', answered: false, why: `create ${made.status} ${JSON.stringify(made.json)?.slice(0, 200)}` }
  }
  const started = await w.api(m, 'POST', `/api/v1/tasks/${taskId}/start`, { mode: 'bypass', host: '__local__', message, ...(o.cwd ? { cwd: o.cwd } : {}) })
  let sid = started.json?.sessionId as string | undefined
  // Org autostart may have started it first: its session takes the message instead.
  if (!sid) {
    const sessionOf = async () => (await w.api(m, 'GET', `/api/tasks/${taskId}`)).json?.task?.session_id as string | undefined
    sid = await sessionOf()
    // 409 session_exists: the autostart is starting it and has not written the session record yet (about 300 ms on a loaded box,
    // while this start came 48 ms after it): wait for the record, as the answer says.
    if (!sid && started.status === 409 && started.json?.error?.code === 'session_exists') {
      sid = await k.waitFor(`the autostarted session of ${taskId}`, sessionOf, 30_000, 250).catch(() => undefined)
    }
    if (sid) await w.api(m, 'POST', `/api/v1/sessions/${sid}/messages`, { message, text: message })
  }
  if (!sid) return { taskId, sid: '', cwd: '', answered: false, why: `start ${started.status} ${JSON.stringify(started.json)?.slice(0, 200)}` }
  const answered = await k.waitFor(`${taskId} to answer`, async () => (await k.transcriptHas(m, sid!, `echo: ${message}`)) || null, 120_000).then(() => true).catch(() => false)
  const row = await k.sessionOn(m, sid)
  return { taskId, sid, cwd: String(row?.cwd ?? ''), host: row?.host, answered, why: '' }
}

const enc = (p: string) => p.replace(/[^a-zA-Z0-9]/g, '-')
const LOCAL = (h: unknown) => !h || h === '__local__'

export async function orgNodes(k: OrgKit, o: { resume?: boolean } = {}): Promise<void> {
  const { c, w, roles } = k
  const L = roles.leader
  const O = roles.other
  const label = o.resume ? 'org nodes (second tier)' : 'org nodes'
  const tag = randomBytes(3).toString('hex')
  // The second tier: the moves continue the old transcript itself (the mock CLI says it is 2.1.322 and forks as the
  // real one does). The config travels with the home, so the new leader runs its moves with it on too.
  if (o.resume) {
    const on = await w.api(L, 'PUT', '/api/config', { experimental: { move_resumes_transcript: true } })
    if (!c.add(`${label}: the move_resumes_transcript experiment is on`, on.status < 300, `PUT /api/config ${on.status}`)) return
  }

  // ---- before: a VP (idle) and a lead (mid-turn at the switch) on L's own daemon, and a plain task there ----
  const vp = await startOrgNode(k, L, null, `ROUND vp ${tag} on A`, { name: `Rehearsal VP ${tag}` })
  if (!c.add(`${label}: a VP runs on ${L.id}'s own daemon in its own task folder, and answers`, !!vp.sid && !!vp.answered && LOCAL(vp.host) && vp.cwd.startsWith(L.dir) && vp.cwd.includes(`${path.sep}tasks${path.sep}`), `${vp.why || vp.sid}; host ${vp.host ?? null}; cwd ${vp.cwd}`)) return
  const lead = await startOrgNode(k, L, null, `ROUND lead ${tag} on A`, { name: `Rehearsal lead ${tag}` })
  if (!c.add(`${label}: a second org node (a lead) does too`, !!lead.sid && !!lead.answered && LOCAL(lead.host), `${lead.why || lead.sid}; host ${lead.host ?? null}; cwd ${lead.cwd}`)) return

  // Claude Code's own records of the VP's folder, on L, as the CLI keeps them there (fake data).
  const projA = path.join(L.dir, '.claude', 'projects', enc(vp.cwd))
  const memo = `The rehearsal codename is LARCH-${tag}.\n`
  await k.write(path.join(projA, 'memory', 'MEMORY.md'), '- [Codename](codename.md) - the word to remember\n')
  await k.write(path.join(projA, 'memory', 'codename.md'), memo)
  await k.write(path.join(L.dir, '.claude', 'tasks', vp.sid, '1.json'), JSON.stringify({ id: '1', subject: `Reply to the board ${tag}`, status: 'in_progress' }))
  await k.write(path.join(vp.cwd, '.claude', 'scheduled_tasks.json'), JSON.stringify([{ id: `c-${tag}`, cron: '0 9 * * *', prompt: 'morning check', recurring: true }]))

  const plainTask = (await w.api(L, 'POST', '/api/tasks', { title: `A plain task on the old leader ${tag}`, project: 'Rehearsal' })).json?.task?.id as string
  const plainStart = await w.api(L, 'POST', `/api/v1/tasks/${plainTask}/start`, { mode: 'bypass', cwd: path.join(L.dir, 'work'), message: `ROUND plain ${tag} on A` })
  const plainSid = plainStart.json?.sessionId as string
  const plainOk = !!plainSid && await k.waitFor('the plain task to answer', async () => (await k.transcriptHas(L, plainSid, `echo: ROUND plain ${tag} on A`)) || null, 120_000).then(() => true).catch(() => false)
  c.add(`${label}: a plain task runs on ${L.id}'s own daemon too`, plainOk, plainSid ?? `start ${plainStart.status}`)

  // The lead is mid-turn when the switch comes (held until its gate file says go).
  const gate = path.join(L.dir, `gate-org-${tag}`)
  await w.api(L, 'POST', `/api/v1/sessions/${lead.sid}/messages`, { message: `please hold until ${gate}`, text: `please hold until ${gate}` })
  const holding = await k.waitFor('the lead\'s held turn to run', async () => (await k.sessionOn(L, lead.sid))?.process_status === 'running' || null, 90_000, 500).then(() => true).catch(() => false)
  c.add(`${label}: the lead is mid-turn before the switch`, holding)
  // A message for the lead while its turn runs: it waits in its queue, and must be answered once, on the new leader.
  const queued = `ROUND queued ${tag}`
  await w.api(L, 'POST', `/api/v1/sessions/${lead.sid}/messages`, { message: queued, text: queued })

  // (3) The VP's Brief, Threads, Board, and two requests asked of it that stay open: it waits on the lead (mid-turn).
  const seeded = await seedNodeRecords(k, L, { taskId: vp.taskId, sid: vp.sid, askerSid: plainSid, busyTaskId: lead.taskId, tag })
  // (9) Main, to talk to through the old machine's console after the switch.
  const main = await startMain(k, L, `ROUND main ${tag} on A`)
  c.add(`${label}: Main runs in ${L.id}'s data home and answers there before the switch`, !!main?.answered && main.cwd === L.home, main ? `${main.why || main.sid}; cwd ${main.cwd}` : 'no Main task')
  // (5) The VP's folder cron fires on L (the mock CLI's emulation of Claude Code's durable crons).
  const cronId = `c-${tag}`
  const firedA = await k.waitFor('the folder cron to fire on L', async () => (await cronFires(L, cronId)).filter((f) => f.sid === vp.sid).length >= 2 || null, 60_000, 500).then(() => true).catch(() => false)
  c.add(`${label}: before the switch the VP's folder cron fires on ${L.id}, from its CLI there (the mock CLI's emulation of Claude Code's durable crons)`, firedA, `${(await cronFires(L, cronId)).length} fire(s)`)
  // (11) The VP's last turn on L.
  const lastWords = `ROUND vp last ${tag} on A`
  const last = await k.turnAnswered(L, vp.taskId, vp.sid, lastWords)
  const before = await nodeRecords(k, L, vp.taskId, vp.sid)
  // Its 3 seeded Threads, by id: a message of the person to the VP may be filed as a Thread of its own too, later or
  // sooner (2026-11-29: 4 under --in-process-daemon off, 3 by default), which is not what this checks.
  const seededThreads = seeded.threads.filter(Boolean)
  const extraThreads = before.threads.filter((id) => !seededThreads.includes(id))
  c.add(`${label}: before the switch the VP has on ${L.id} a Brief, its 3 Threads, a Board with 2 projects and 2 open requests asked of it (it waits on 1 of its own), and its last turn is answered`,
    seeded.why.length === 0 && !!before.brief && seededThreads.length === 3 && seededThreads.every((id) => before.threads.includes(id)) && before.board?.projects.length === 2 && before.asked.length === 2 && before.waiting.length === 1 && last.ok,
    `${describeRecords(before)}${extraThreads.length ? `; besides its 3: ${extraThreads.join(', ')}` : ''}${seeded.why.length ? `; ${seeded.why.join('; ')}` : ''}; last turn ${last.why}`)

  // ---- the switch ----
  await k.writeAndBatch('org-nodes')
  const sw = await k.runSwitch(`${label}: switch ${L.id} -> ${O.id}`)
  if (!c.add(`${label}: the switch ${L.id} -> ${O.id} completes`, sw.state?.step === 'done' && sw.target?.step === 'done', `exit ${sw.code}: ${sw.out.trim().split('\n').slice(-2).join(' | ')}`)) return

  // ---- after: the VP moves to O at once; the lead waits for its turn, then moves; the plain task stays ----
  const follow = async () => (await w.api(O, 'GET', '/api/leader/agents-follow').catch(() => null))?.json?.follow as Follow | null
  // The rounds share one world: a follow also lists an earlier round's nodes that are on the old machine, by their task id.
  const says = (f: Follow | null | undefined) => JSON.stringify(f?.nodes.map((n) => [n.taskId === vp.taskId ? 'vp' : n.taskId === lead.taskId ? 'lead' : n.taskId, n.state, n.why ?? '']))
  const vpMoved = await k.waitFor('the VP to move to the new leader', async () => (await follow())?.nodes.find((n) => n.taskId === vp.taskId && n.state === 'moved') ?? null, 300_000, 1000).catch(() => null)
  const f1 = await follow()
  c.add(`${label}: the new leader moves the VP onto its own daemon after the commit (its follow record names the old machine)`, !!vpMoved && f1?.oldMachine === L.id,
    `${says(f1)}; old machine ${f1?.oldMachine}`)
  const leadNode = f1?.nodes.find((n) => n.taskId === lead.taskId)
  c.add(`${label}: the lead, mid-turn, waits for its turn to end (not cut)`, !!leadNode && leadNode.state !== 'moved' && (await k.sessionOn(O, lead.sid))?.process_status === 'running',
    `${leadNode?.state} (${leadNode?.why ?? ''})`)
  c.add(`${label}: the plain task is not among the moved nodes`, !f1?.nodes.some((n) => n.taskId === plainTask))
  if (!vpMoved) return
  const newSid = vpMoved.toSession!
  // (11) The move's transcripts against the original on L (read before anything else moves the VP).
  for (const t of await checkMoveTranscripts(k, { from: L, to: O, taskId: vp.taskId, sid: vp.sid, cwd: vp.cwd, lastWords })) c.add(`${label}: ${t.name}`, t.ok, t.detail)
  // (3) Its Brief, Threads, Board and open requests on O, as they were on L.
  const after = await nodeRecords(k, O, vp.taskId, newSid)
  c.add(`${label}: its Brief on ${O.id} is the one it had on ${L.id}`, !!after.brief && after.brief.text === before.brief?.text, `${L.id}: ${before.brief?.chars ?? 'none'} chars; ${O.id}: ${after.brief?.chars ?? 'none'} chars (${after.why})`)
  // Every Thread it had on L is on O (a message filed as a Thread after that look moves with the rest).
  c.add(`${label}: its Threads on ${O.id} are the ones it had (${before.threads.length})`, before.threads.length > 0 && before.threads.every((id) => after.threads.includes(id)), `${L.id}: ${before.threads.join(', ') || 'none'}; ${O.id}: ${after.threads.join(', ') || 'none'}`)
  c.add(`${label}: its Board on ${O.id} is the one it had (${before.board?.projects.length ?? 0} projects)`, !!after.board && after.board.html === before.board?.html && after.board.projects.join() === before.board.projects.join(), `${O.id}: ${after.board?.projects.join(', ') ?? 'none'}`)
  c.add(`${label}: the requests still open for it on ${O.id} are the ones it had (${before.asked.length} asked of it, now of its new session; ${before.waiting.length} it waits on)`,
    after.asked.length === before.asked.length && after.asked.join() === before.asked.join() && after.waiting.join() === before.waiting.join(), `asked ${after.asked.join(', ') || 'none'}; waits on ${after.waiting.join(', ') || 'none'}`)
  const row = await k.sessionOn(O, newSid)
  const taskRootO = path.join(O.dir, '.local', 'state', 'open-walnut', 'tasks')
  c.add(`${label}: the VP's session is on ${O.id}'s own daemon, in its task folder there`, LOCAL(row?.host) && String(row?.cwd ?? '').startsWith(taskRootO), `host ${row?.host ?? null}; cwd ${row?.cwd}`)
  const old = await k.sessionOn(O, vp.sid)
  c.add(`${label}: the VP's old session is archived and names the new one (the old copy stays, read only)`, !!old?.archived && (old?.supersededBy === newSid || old?.superseded_by === newSid), `archived ${old?.archived}; superseded by ${old?.supersededBy ?? old?.superseded_by}`)
  const oldPid = await k.cliPidOf(k.daemonDir(L), vp.sid)
  c.add(`${label}: the VP's old CLI on ${L.id} is not running`, !(await k.pidAlive(L, oldPid)), `pid ${oldPid}`)
  // Its memory, under the new folder's engine name, on O's disk.
  const projO = path.join(O.dir, '.claude', 'projects', enc(String(row?.cwd ?? '')))
  c.add(`${label}: Claude Code's memory of the folder is in place on ${O.id} under the new folder`, (await k.text(path.join(projO, 'memory', 'codename.md'))) === memo && !!(await k.text(path.join(projO, 'memory', 'MEMORY.md')))?.includes('codename.md'), projO)
  c.add(`${label}: and it was checked (the follow record: memory files placed, nothing missed)`, (vpMoved.records?.memory ?? 0) === 2 && (vpMoved.records?.missed.length ?? -1) === 0, JSON.stringify(vpMoved.records))
  const cronO = path.join(String(row?.cwd ?? ''), '.claude', 'scheduled_tasks.json')
  const cronA = path.join(vp.cwd, '.claude', 'scheduled_tasks.json')
  const asideA = ((await k.ls(path.join(vp.cwd, '.claude'))) ?? []).filter((n) => n.startsWith('scheduled_tasks.json.moved-'))
  c.add(`${label}: the folder's cron file is on ${O.id} and set aside on ${L.id} (it runs on one machine)`, !!(await k.text(cronO))?.includes(`c-${tag}`) && !(await k.exists(cronA)) && asideA.length === 1, `${cronO}; ${L.id}: ${asideA.join(', ') || 'still there'}`)
  c.add(`${label}: the old copy stays on ${L.id} (its task folder and Claude Code's records)`, await k.exists(path.join(projA, 'memory', 'codename.md')) && await k.exists(vp.cwd))
  if (o.resume) {
    // The old transcript placed where O's CLI resumes it, the original's bytes, and the new CLI started as a fork of it.
    const { ioAt } = await import('./machine-io.js')
    const placed = path.join(projO, `${vp.sid}.jsonl`)
    const resumed = (await w.api(O, 'GET', `/api/tasks/${vp.taskId}`)).json?.task?.engine_switch?.records?.resumed?.path as string | undefined
    const [shaA, shaP] = await Promise.all([ioAt(L.dir).op('sha256', path.join(projA, `${vp.sid}.jsonl`)), ioAt(O.dir).op('sha256', placed)])
    c.add(`${label}: the old transcript is placed under the new folder on ${O.id}, the original's bytes (sha256)`, resumed === placed && !!shaA && shaA === shaP, `${resumed ?? 'not placed'}; ${String(shaP).slice(0, 16)} vs ${L.id}'s ${String(shaA).slice(0, 16)}`)
    const runs = (await ioAt(O.dir).op('mockRuns', O.dir)) as Array<{ sid: string; what: string; argv?: string[] }>
    const argv = runs.find((r) => r.sid === newSid && r.what === 'start')?.argv ?? []
    const after = (f: string) => argv[argv.indexOf(f) + 1]
    c.add(`${label}: the new session's CLI forks the old one (--resume <old> --fork-session --session-id <new>)`, argv.includes('--fork-session') && after('--resume') === vp.sid && after('--session-id') === newSid, JSON.stringify(argv.filter((a) => a.startsWith('--'))))
  }
  // (5) The cron fires on O from the moved session, none on L since, and no occurrence ran twice.
  const cronMoved = await cronOnOneMachine(k, { id: cronId, from: L, to: O, toSid: newSid, since: Date.parse(vpMoved.at ?? '') || Date.now() })
  c.add(`${label}: after the move its folder cron fires on ${O.id} only, and no occurrence ran on both (the mock CLI's emulation)`, cronMoved.ok, cronMoved.detail)

  if (o.resume) {
    // The fork started idle, so its CLI has written no transcript yet (Claude Code writes a fork's file with its first
    // line). It ends before any message, as an idle timeout or a restart ends it: the next message must fork it again
    // from the placed copy, never start an empty conversation (untouched-fork.ts).
    const { ioAt } = await import('./machine-io.js')
    const pid = await k.cliPidOf(k.daemonDir(O), newSid)
    const unwritten = !(await k.exists(path.join(projO, `${newSid}.jsonl`)))
    const ended = !!pid && await ioAt(O.dir).op('endPid', pid, O.dir) as boolean
    const gone = ended && await k.waitFor('the idle fork\'s CLI to end', async () => !(await k.pidAlive(O, pid)) || null, 30_000, 250).then(() => true).catch(() => false)
    c.add(`${label}: the idle fork wrote no transcript, and its CLI ended before its first message`, unwritten && gone, `pid ${pid}; transcript ${unwritten ? 'not written' : 'written'}; ended ${gone}`)
  }
  // The next message: the new CLI reads the carried context first (the old turn, the memory's place, the open item).
  const next = await k.turnAnswered(O, vp.taskId, newSid, `ROUND vp ${tag} on B`)
  c.add(`${label}: a message to the VP is answered once on ${O.id}`, next.ok, next.why)
  const carried = await Promise.all([`ROUND vp ${tag} on A`, projO, `Reply to the board ${tag}`].map((t) => k.transcriptHas(O, newSid, t)))
  c.add(`${label}: the new session got the earlier conversation, the memory's place and the open task item`, carried.every(Boolean), `old turn ${carried[0]}, memory dir ${carried[1]}, task item ${carried[2]}`)
  if (o.resume) {
    // Its context says only where it runs now and what came along: the turns are its own (the fork's copy), never again as text.
    const short = await k.transcriptHas(O, newSid, 'continued from a copy of the earlier session')
    const asText = await k.transcriptHas(O, newSid, 'Below is everything the earlier session had')
    c.add(`${label}: the new session's context is the short one (no turns repeated as text)`, short && !asText, `short ${short}; as text ${asText}`)
    const { ioAt } = await import('./machine-io.js')
    const runs = ((await ioAt(O.dir).op('mockRuns', O.dir)) as Array<{ sid: string; what: string; argv?: string[] }>).filter((r) => r.sid === newSid && r.what === 'start')
    const again = runs[1]?.argv ?? []
    c.add(`${label}: its next start forked again from the placed copy (the old turns are in its own transcript)`, runs.length >= 2 && again.includes('--fork-session') && again[again.indexOf('--resume') + 1] === vp.sid && carried[0],
      `${runs.length} start(s); the second: ${JSON.stringify(again.filter((a) => a.startsWith('--')))}; old turn in its transcript ${carried[0]}`)
  }

  // (9) The old machine's console: talking to the VP, in its Thread, and to Main lands on O.
  await consoleLandsOnLeader(k, L, O, { vp: { taskId: vp.taskId, sid: newSid, thread: seeded.threads[0] ?? '' }, main: main?.sid ? { taskId: main.taskId, sid: main.sid } : null, walnutId: w.walnutId, tag })

  // The lead's turn ends: it moves then, and answers on O once.
  await k.write(gate, 'go')
  const leadMoved = await k.waitFor('the lead to move once its turn ended', async () => (await follow())?.nodes.find((n) => n.taskId === lead.taskId && n.state === 'moved') ?? null, 300_000, 1000).catch(() => null)
  const f2 = await follow()
  c.add(`${label}: once its turn ended the lead moves too, and the follow is done`, !!leadMoved && !!f2?.doneAt, says(f2))
  if (leadMoved?.toSession) {
    // The message that waited behind its turn: the old CLI already had it (a long-running CLI reads its input as it
    // comes), so it answers it as its turn ends, and the move goes after that. Answered once, by one of the two, and
    // the new session's context holds that turn.
    // A second-tier session starts as a copy of the old transcript (the fork), so the old answers it holds are not its own.
    const byOld = async () => (await k.echoes(O, lead.sid, queued)).length
    const byNew = async () => (await k.echoes(O, leadMoved.toSession!, queued)).length - (o.resume ? await byOld() : 0)
    await k.waitFor('the queued message to be answered', async () => (await byNew()) + (await byOld()) > 0 || null, 120_000).catch(() => null)
    const [nNew, nOld] = [await byNew(), await byOld()]
    const a = await k.turnAnswered(O, lead.taskId, leadMoved.toSession, `ROUND lead ${tag} on B`)
    c.add(`${label}: the lead answers once on ${O.id}`, a.ok, a.why)
    // The new session read its carried context with that first message.
    const inContext = nOld === 0 || await k.transcriptHas(O, leadMoved.toSession, queued)
    c.add(`${label}: the message queued for the lead during its turn is answered once, and the new session on ${O.id} has that turn`, nOld + nNew === 1 && inContext, `answered by the old session ${nOld}, by the new ${nNew}; in the new session's context ${inContext}`)
    const lr = await k.sessionOn(O, leadMoved.toSession)
    c.add(`${label}: the lead is on ${O.id}'s own daemon`, LOCAL(lr?.host), `host ${lr?.host ?? null}`)
  }
  // The plain task stays on the old machine, a host of the new leader now, and answers there.
  const plainRow = await k.sessionOn(O, plainSid)
  const p = await k.turnAnswered(O, plainTask, plainSid, `ROUND plain ${tag} on B`)
  c.add(`${label}: the plain task stays on ${L.id} (host ${L.id}) and answers through ${O.id}`, plainRow?.host === L.id && p.ok, `host ${plainRow?.host}; ${p.why}`)

  // ---- back: the switch back to L, and the VP follows back; its old folder's memory there is kept beside ----
  await k.writeAndBatch('org-nodes-back')
  const back = await k.runSwitch(`${label}: switch back ${O.id} -> ${L.id}`)
  if (!c.add(`${label}: the switch back ${O.id} -> ${L.id} completes`, back.state?.step === 'done' && back.target?.step === 'done', `exit ${back.code}: ${back.out.trim().split('\n').slice(-2).join(' | ')}`)) return
  const followL = async () => (await w.api(L, 'GET', '/api/leader/agents-follow').catch(() => null))?.json?.follow as Follow | null
  // Both follow back, one after the other (with any earlier round's nodes on O): the follow is done once every node settled.
  const fb = await k.waitFor('the VP and the lead to follow back', async () => { const f = await followL(); return f?.oldMachine === O.id && f.doneAt ? f : null }, 300_000, 1000).catch(() => followL())
  const vpBack = fb?.nodes.find((n) => n.taskId === vp.taskId && n.state === 'moved') ?? null
  const leadBack = !!fb?.nodes.some((n) => n.taskId === lead.taskId && n.state === 'moved')
  c.add(`${label}: after the switch back the VP and the lead follow back to ${L.id}, and the follow is done`, !!vpBack && leadBack && fb?.oldMachine === O.id && !!fb.doneAt, says(fb))
  if (!vpBack?.toSession) return
  const rowBack = await k.sessionOn(L, vpBack.toSession)
  c.add(`${label}: the VP is on ${L.id}'s own daemon again`, LOCAL(rowBack?.host), `host ${rowBack?.host ?? null}; cwd ${rowBack?.cwd}`)
  const projBack = path.join(L.dir, '.claude', 'projects', enc(String(rowBack?.cwd ?? '')))
  const memBack = await k.text(path.join(projBack, 'memory', 'codename.md'))
  c.add(`${label}: its memory is in place on ${L.id} under the folder it runs in now`, memBack === memo, projBack)
  const again = await k.turnAnswered(L, vp.taskId, vpBack.toSession, `ROUND vp ${tag} back on A`)
  c.add(`${label}: the VP answers once on ${L.id} after the switch back`, again.ok, again.why)
  const sawB = await k.transcriptHas(L, vpBack.toSession, `ROUND vp ${tag} on B`)
  c.add(`${label}: and it got the turns it had on ${O.id}`, sawB)
  const cronBack = await cronOnOneMachine(k, { id: cronId, from: O, to: L, toSid: vpBack.toSession, since: Date.parse(vpBack.at ?? '') || Date.now() })
  c.add(`${label}: after the switch back its folder cron fires on ${L.id} only, and no occurrence ran on both (the mock CLI's emulation)`, cronBack.ok, cronBack.detail)
}
