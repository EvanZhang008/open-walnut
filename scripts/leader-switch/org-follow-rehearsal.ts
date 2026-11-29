/**
 * Rehearsal (a)'s org-node scenario (`--remote --only org-nodes`; docs/reference/leader-switch.md, "Org nodes follow
 * the leader"): a VP and a lead run on the leader's own daemon in their own task folders, each with Claude Code's own
 * records of that folder (its memory, a task list, a folder cron), and a plain task beside them. After the switch the
 * new leader moves the two org nodes onto its own daemon one at a time (org/agents-follow.ts) with those records
 * (transfer/engine-records.ts); the lead is mid-turn at the switch and moves only once its turn ends. The plain task
 * stays on the old machine. Every check reads the machine that holds what it checks (machine-io.ts).
 */
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import type { Checks } from './rehearsal.js'
import type { RemoteWorld } from './remote-world.js'
import type { Machine } from './world.js'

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
  runSwitch(label: string): Promise<{ code: number | null; out: string; state: { step?: string; id?: string } | null; target: { step?: string } | null }>
  daemonDir(m: Machine): string
  text(p: string): Promise<string | null>
  exists(p: string): Promise<boolean>
  write(p: string, content: string): Promise<void>
  ls(p: string): Promise<string[] | null>
  cliPidOf(daemonDir: string, sid: string): Promise<number | null>
  pidAlive(m: Machine, pid: number | null): Promise<boolean>
  transcriptHas(m: Machine, sid: string, t: string): Promise<boolean>
}

const enc = (p: string) => p.replace(/[^a-zA-Z0-9]/g, '-')
const LOCAL = (h: unknown) => !h || h === '__local__'

export async function orgNodes(k: OrgKit): Promise<void> {
  const { c, w, roles } = k
  const L = roles.leader
  const O = roles.other
  const label = 'org nodes'
  const tag = randomBytes(3).toString('hex')

  // ---- before: a VP (idle) and a lead (mid-turn at the switch) on L's own daemon, and a plain task there ----
  const node = async (name: string, word: string) => {
    const made = await w.api(L, 'POST', '/api/v1/org/vps', { name: `${name} ${tag}` })
    const taskId = made.json?.task?.id as string | undefined
    if (!taskId) return { taskId: '', sid: '', cwd: '', why: `create ${made.status} ${JSON.stringify(made.json)?.slice(0, 200)}` }
    const started = await w.api(L, 'POST', `/api/v1/tasks/${taskId}/start`, { mode: 'bypass', host: '__local__', message: `ROUND ${word} on A` })
    let sid = started.json?.sessionId as string | undefined
    // Org autostart may have started it first: its session takes the message instead.
    if (!sid) {
      sid = (await w.api(L, 'GET', `/api/tasks/${taskId}`)).json?.task?.session_id
      if (sid) await w.api(L, 'POST', `/api/v1/sessions/${sid}/messages`, { message: `ROUND ${word} on A`, text: `ROUND ${word} on A` })
    }
    if (!sid) return { taskId, sid: '', cwd: '', why: `start ${started.status} ${JSON.stringify(started.json)?.slice(0, 200)}` }
    const answered = await k.waitFor(`${name} to answer`, async () => (await k.transcriptHas(L, sid!, `echo: ROUND ${word} on A`)) || null, 120_000).then(() => true).catch(() => false)
    const row = await k.sessionOn(L, sid)
    return { taskId, sid, cwd: String(row?.cwd ?? ''), host: row?.host, answered, why: '' }
  }
  const vp = await node('Rehearsal VP', `vp ${tag}`)
  if (!c.add(`${label}: a VP runs on ${L.id}'s own daemon in its own task folder, and answers`, !!vp.sid && !!vp.answered && LOCAL(vp.host) && vp.cwd.startsWith(L.dir) && vp.cwd.includes(`${path.sep}tasks${path.sep}`), `${vp.why || vp.sid}; host ${vp.host ?? null}; cwd ${vp.cwd}`)) return
  const lead = await node('Rehearsal lead', `lead ${tag}`)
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

  // ---- the switch ----
  await k.writeAndBatch('org-nodes')
  const sw = await k.runSwitch(`${label}: switch ${L.id} -> ${O.id}`)
  if (!c.add(`${label}: the switch ${L.id} -> ${O.id} completes`, sw.state?.step === 'done' && sw.target?.step === 'done', `exit ${sw.code}: ${sw.out.trim().split('\n').slice(-2).join(' | ')}`)) return

  // ---- after: the VP moves to O at once; the lead waits for its turn, then moves; the plain task stays ----
  type Follow = { switchId: string; oldMachine: string; doneAt?: string; nodes: Array<{ taskId: string; state: string; toSession?: string; why?: string; records?: { memory: number; missed: string[] } }> }
  const follow = async () => (await w.api(O, 'GET', '/api/leader/agents-follow').catch(() => null))?.json?.follow as Follow | null
  const vpMoved = await k.waitFor('the VP to move to the new leader', async () => (await follow())?.nodes.find((n) => n.taskId === vp.taskId && n.state === 'moved') ?? null, 300_000, 1000).catch(() => null)
  const f1 = await follow()
  c.add(`${label}: the new leader moves the VP onto its own daemon after the commit (its follow record names the old machine)`, !!vpMoved && f1?.oldMachine === L.id,
    `${JSON.stringify(f1?.nodes.map((n) => [n.taskId === vp.taskId ? 'vp' : n.taskId === lead.taskId ? 'lead' : n.taskId, n.state, n.why ?? '']))}; old machine ${f1?.oldMachine}`)
  const leadNode = f1?.nodes.find((n) => n.taskId === lead.taskId)
  c.add(`${label}: the lead, mid-turn, waits for its turn to end (not cut)`, !!leadNode && leadNode.state !== 'moved' && (await k.sessionOn(O, lead.sid))?.process_status === 'running',
    `${leadNode?.state} (${leadNode?.why ?? ''})`)
  c.add(`${label}: the plain task is not among the moved nodes`, !f1?.nodes.some((n) => n.taskId === plainTask))
  if (!vpMoved) return
  const newSid = vpMoved.toSession!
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

  // The next message: the new CLI reads the carried context first (the old turn, the memory's place, the open item).
  const next = await k.turnAnswered(O, vp.taskId, newSid, `ROUND vp ${tag} on B`)
  c.add(`${label}: a message to the VP is answered once on ${O.id}`, next.ok, next.why)
  const carried = await Promise.all([`ROUND vp ${tag} on A`, projO, `Reply to the board ${tag}`].map((t) => k.transcriptHas(O, newSid, t)))
  c.add(`${label}: the new session got the earlier conversation, the memory's place and the open task item`, carried.every(Boolean), `old turn ${carried[0]}, memory dir ${carried[1]}, task item ${carried[2]}`)

  // The lead's turn ends: it moves then, and answers on O once.
  await k.write(gate, 'go')
  const leadMoved = await k.waitFor('the lead to move once its turn ended', async () => (await follow())?.nodes.find((n) => n.taskId === lead.taskId && n.state === 'moved') ?? null, 300_000, 1000).catch(() => null)
  const f2 = await follow()
  c.add(`${label}: once its turn ended the lead moves too, and the follow is done`, !!leadMoved && !!f2?.doneAt, JSON.stringify(f2?.nodes.map((n) => [n.state, n.why ?? ''])))
  if (leadMoved?.toSession) {
    // The message that waited behind its turn: the old CLI already had it (a long-running CLI reads its input as it
    // comes), so it answers it as its turn ends, and the move goes after that. Answered once, by one of the two, and
    // the new session's context holds that turn.
    const byNew = async () => (await k.echoes(O, leadMoved.toSession!, queued)).length
    const byOld = async () => (await k.echoes(O, lead.sid, queued)).length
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
  // Both follow back, one after the other: the follow is done once every node settled.
  const fb = await k.waitFor('the VP and the lead to follow back', async () => { const f = await followL(); return f?.oldMachine === O.id && f.doneAt ? f : null }, 300_000, 1000).catch(() => followL())
  const vpBack = fb?.nodes.find((n) => n.taskId === vp.taskId && n.state === 'moved') ?? null
  c.add(`${label}: after the switch back the VP and the lead follow back to ${L.id}`, !!vpBack && fb?.oldMachine === O.id && fb.nodes.filter((n) => n.state === 'moved').length === 2,
    JSON.stringify(fb?.nodes.map((n) => [n.state, n.why ?? ''])))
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
}
