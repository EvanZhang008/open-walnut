/**
 * Commands on another host for a task's session (core/hosts/host-exec.ts), and
 * the user's grants for them (core/hosts/exec-grants.ts). Additive to v1.
 *
 *   POST   /api/v1/hosts/:host/exec                  { command | argv, cwd?, timeout_ms?, background?, allow_prompts?, strict?, resumable?, quick?, keep?, job_id?, wait_for?, wait_ms? } → the run
 *   GET    /api/v1/hosts/:host/exec                  → { jobs } this task's runs there, running and recent
 *   GET    /api/v1/hosts/:host/exec/:jobId?offset=&limit=&wait_ms=&wait_for= → the job's output
 *
 * `wait_for` ({ output?, port?, file? }; JSON in the query of a read) answers as soon as the job's
 * output has a line matching `output` (a regular expression), `port` on that host accepts a
 * connection, or `file` exists there; the answer's `waitedFor` says which ({ matched, match, ms }).
 * A bad one is 400 bad_request before anything runs (core/hosts/host-exec-wait.ts).
 *   POST   /api/v1/hosts/:host/exec/:jobId/stop      → stops it
 *   POST   /api/v1/hosts/:host/daemon-update         → the host's daemon updated to this build (same grant)
 *   POST   /api/v1/hosts/:host/bridge-token/rotate   → its cloud bridge machine token rotated (no grant, no ban)
 *   GET    /api/v1/host-exec/grants                  → { grants, denied } (live grants, ?all=1 adds revoked; the user's Denies)
 *   POST   /api/v1/host-exec/grants                  { task_id, host } → a grant (a person only)
 *   DELETE /api/v1/host-exec/grants/:id              → revoked (a person only)
 *   PUT    /api/v1/host-exec/hosts/:host             { closed } → the hard stop for that host (a person only)
 *
 * The caller is the session in `x-walnut-caller-sid`; a grant is the user's
 * word, so only the person at this computer makes or revokes one
 * (expose.ts isPersonAtThisMachine: a local origin and the person by the one rule,
 * routes/person-caller.ts, so a process on this Mac that leaves the session header off
 * is no person on the user's install; a session on another host never is: its gateway
 * stamps it).
 */
import { Router, type Request, type Response, type NextFunction } from 'express'
import { busyCallId, markHostRefusalRepeat } from '../middleware/handled-failure.js'
import { callerGone } from '../caller-gone.js'
import { isFollower } from '../../core/server-role.js'
import { isPersonAtThisMachine } from './expose.js'
import { ANSWER_MAX_HEADER } from '../../lib/answer-max.js'

export const hostExecV1Router = Router()

function callerSid(req: Request): string | undefined {
  const raw = req.headers['x-walnut-caller-sid']
  const sid = Array.isArray(raw) ? raw[0] : raw
  return typeof sid === 'string' && sid.trim() ? sid.trim() : undefined
}

function leaderOnly(res: Response): boolean {
  if (!isFollower()) return false
  res.status(404).json({ error: 'Commands on other hosts run through the Mac', code: 'leader_only' })
  return true
}

/**
 * The work's answer, or its refusal with its code. When the host the caller named is a found
 * twin of a joined machine, the work went to the joined row (host-exec.ts targetHost) and the
 * answer says so in `note`, the run's and the refusal's alike. The work runs under the caller's
 * deadline when its self-call carries one (src/lib/answer-by.ts: a session on another host,
 * whose gateway gives up at 20 s), so a hold lets go in time for the answer to get back.
 */
async function answer(req: Request, res: Response, next: NextFunction, work: () => Promise<unknown>, hostAsked?: string): Promise<void> {
  const [{ HostExecError, sameMachineNote }, { withCallerAnswerBy }] = await Promise.all([
    import('../../core/hosts/host-exec.js'), import('../../lib/answer-by.js'),
  ])
  const asked = hostAsked ?? param(req.params.host)
  // Read while the work runs: [its note when it ran, its note when it was refused].
  const notes: Promise<[string | null, string | null]> = asked
    ? Promise.all([sameMachineNote(asked), sameMachineNote(asked, true)]).catch(() => [null, null])
    : Promise.resolve([null, null])
  const note = async (refused: boolean) => (await notes)[refused ? 1 : 0]
  try {
    // The header is this request's whole deadline: nothing ambient from another request counts.
    // A trigger check's call acts for its trigger's task (trigger-caller.ts): its token rides along.
    const { CALLER_TRIGGER_HEADER, withTriggerCaller } = await import('../../core/hosts/trigger-caller.js')
    const body = await withCallerAnswerBy(req.headers, () => withTriggerCaller(req.headers[CALLER_TRIGGER_HEADER], work))
    const said = await note(false)
    res.json(said && body && typeof body === 'object' && !Array.isArray(body) ? { note: said, ...body } : body)
  } catch (err) {
    if (err instanceof HostExecError) {
      const said = await note(true)
      // A busy refusal says when to try the call again (host-exec-line.ts): its realistic first try, as a header too.
      const retry = typeof err.data.retry_first_ms === 'number' ? err.data.retry_first_ms : err.data.retry_after_ms
      if (typeof retry === 'number') res.set('Retry-After', String(Math.ceil(retry / 1000)))
      // The same final answer again (a poll of a gone id, a busy call asked again): logged at info (handled-failure.ts).
      await (await import('../../core/pods/resting.js')).notePodAtRest(err, [asked])
      markHostRefusalRepeat(req, res, err)
      res.status(err.status).json({ error: err.message, code: err.code, ...err.data, ...(said ? { note: said } : {}) })
      return
    }
    next(err)
  }
}

/**
 * What a run's call tells host_exec's line (core/hosts/host-exec-line.ts): `signal` ends when the
 * caller stops waiting (the response closed before it was sent), so a call it left never takes a
 * place and runs later for nobody; `callId` is the id its gateway resends it under (busyCallId).
 */
function lineCall(req: Request, res: Response): { signal: AbortSignal; callId?: string } {
  const callId = busyCallId(req)
  return { signal: callerGone(res), ...(callId ? { callId } : {}) }
}

/** A route param as one string (express 5 types allow an array). */
function param(v: unknown): string {
  return Array.isArray(v) ? String(v[0] ?? '') : String(v ?? '')
}

/** A JSON query value (`wait_for={"output":"ready"}`); text that is not JSON stays text, for the check to refuse. */
function json(v: unknown): unknown {
  const s = Array.isArray(v) ? v[0] : v
  if (typeof s !== 'string') return s
  try { return JSON.parse(s) } catch { return s }
}

function num(v: unknown): number | undefined {
  const n = typeof v === 'string' ? Number(v) : typeof v === 'number' ? v : NaN
  return Number.isFinite(n) ? n : undefined
}

/** The run a body asks for, the same on both ways in. */
function runBody(b: Record<string, unknown>) {
  return {
    ...(typeof b.command === 'string' ? { command: b.command } : {}),
    ...(Array.isArray(b.argv) ? { argv: b.argv.map(String) } : {}),
    ...(typeof b.cwd === 'string' ? { cwd: b.cwd } : {}),
    ...(num(b.timeout_ms) !== undefined ? { timeout_ms: num(b.timeout_ms) } : {}),
    background: b.background === true,
    allow_prompts: b.allow_prompts === true,
    strict: b.strict === true,
    ...(b.resumable === true ? { resumable: true } : {}),
    ...(b.quick === true ? { quick: true } : {}),
    // As sent: anything but a boolean is refused before anything runs (host-exec-keep.ts checkKeep).
    ...(b.keep !== undefined ? { keep: b.keep as boolean } : {}),
    ...(typeof b.job_id === 'string' ? { job_id: b.job_id } : {}),
    ...(b.wait_for !== undefined ? { wait_for: b.wait_for } : {}),
    ...(num(b.wait_ms) !== undefined ? { wait_ms: num(b.wait_ms) } : {}),
  }
}

hostExecV1Router.post('/hosts/:host/exec', (req: Request, res: Response, next: NextFunction) => {
  if (leaderOnly(res)) return
  const b = (req.body ?? {}) as Record<string, unknown>
  // A run under one named grant has its own route, which an older server answers with 404; here
  // the field would be the only difference, and an older server drops it without a word.
  if (b.grant_id !== undefined) {
    res.status(400).json({ error: 'grant_id is not a field here: run under one grant with POST /api/v1/host-exec/grants/:id/exec', code: 'bad_request' })
    return
  }
  void answer(req, res, next, async () => (await import('../../core/hosts/host-exec.js')).execOnHost({
    host: param(req.params.host), ...runBody(b),
  }, callerSid(req), lineCall(req, res)))
})

/*
 * POST /api/v1/host-exec/grants/:id/exec { host, command | argv, cwd?, timeout_ms?, background?,
 * allow_prompts?, strict?, resumable?, quick?, keep?, job_id?, wait_for?, wait_ms? }: the same run, under that grant only (host-exec.ts grant_id).
 * No grant is made and no letter sent; the grant must be the calling task's on `host`, live, and
 * the host open, at the start and again right before the run is sent. GET /api/v1/status lists
 * `host-exec-pinned-v1` on a server that has this route.
 */
hostExecV1Router.post('/host-exec/grants/:id/exec', (req: Request, res: Response, next: NextFunction) => {
  if (leaderOnly(res)) return
  const b = (req.body ?? {}) as Record<string, unknown>
  const host = typeof b.host === 'string' ? b.host.trim() : ''
  if (!host) {
    res.status(400).json({ error: 'host is required: the host the grant is for', code: 'bad_request' })
    return
  }
  void answer(req, res, next, async () => (await import('../../core/hosts/host-exec.js')).execOnHost({
    host, ...runBody(b), grant_id: param(req.params.id),
  }, callerSid(req), lineCall(req, res)), host)
})

hostExecV1Router.get('/hosts/:host/exec', (req: Request, res: Response, next: NextFunction) => {
  if (leaderOnly(res)) return
  void answer(req, res, next, async () => (await import('../../core/hosts/host-exec-jobs.js')).listHostJobs({
    host: param(req.params.host),
  }, callerSid(req)))
})

hostExecV1Router.get('/hosts/:host/exec/:jobId', (req: Request, res: Response, next: NextFunction) => {
  if (leaderOnly(res)) return
  void answer(req, res, next, async () => (await import('../../core/hosts/host-exec-jobs.js')).readHostJob({
    host: param(req.params.host), job_id: param(req.params.jobId), offset: num(req.query.offset), limit: num(req.query.limit), wait_ms: num(req.query.wait_ms),
    ...(req.query.wait_for !== undefined ? { wait_for: json(req.query.wait_for) } : {}),
    // An agent's op call reads a cut answer: a read from an offset asks its host for no more than it shows.
    ...answerMaxOf(req),
    gone: lineCall(req, res).signal,
  }, callerSid(req)))
})

hostExecV1Router.post('/hosts/:host/exec/:jobId/stop', (req: Request, res: Response, next: NextFunction) => {
  if (leaderOnly(res)) return
  void answer(req, res, next, async () => (await import('../../core/hosts/host-exec-jobs.js')).stopHostJob({
    host: param(req.params.host), job_id: param(req.params.jobId),
  }, callerSid(req)))
})

/**
 * POST /api/v1/hosts/:host/daemon-update { over_busy? } → the host's daemon updated to this build
 * now (core/hosts/host-daemon-update.ts): a session under the host_exec grant, else only the person
 * at this computer. The body is optional (an older client sends none); `over_busy: true` goes over
 * the work in progress there.
 */
hostExecV1Router.post('/hosts/:host/daemon-update', (req: Request, res: Response, next: NextFunction) => {
  if (leaderOnly(res)) return
  const sid = callerSid(req)
  if (!sid && !isPersonAtThisMachine(req)) {
    res.status(403).json({ error: 'A task\'s session or the user at this computer asks for a Walnut update', code: 'human_only' })
    return
  }
  const overBusy = (req.body as { over_busy?: unknown } | undefined)?.over_busy
  if (overBusy !== undefined && typeof overBusy !== 'boolean') {
    res.status(400).json({ error: 'over_busy is true or false', code: 'bad_request' })
    return
  }
  void answer(req, res, next, async () => (await import('../../core/hosts/host-daemon-update.js')).requestHostDaemonUpdate(param(req.params.host), sid, { overBusy: overBusy === true }))
})

/**
 * POST /api/v1/hosts/:host/bridge-token/rotate → the host's cloud bridge machine token revoked at the
 * companion and a new one pushed to this Walnut's links to it (core/hosts/host-bridge-token.ts). No
 * ban, no grant: a session and a person alike, recorded as `by`. Answers within the caller's deadline.
 */
hostExecV1Router.post('/hosts/:host/bridge-token/rotate', (req: Request, res: Response, next: NextFunction) => {
  if (leaderOnly(res)) return
  void answer(req, res, next, async () => {
    const [{ changedBy }, { rotateHostBridgeToken }] = await Promise.all([import('./changed-by.js'), import('../../core/hosts/host-bridge-token.js')])
    return rotateHostBridgeToken(param(req.params.host), await changedBy(req))
  })
})

hostExecV1Router.get('/host-exec/grants', async (req: Request, res: Response, next: NextFunction) => {
  if (leaderOnly(res)) return
  try {
    const { listGrants, listDenied, closedHosts } = await import('../../core/hosts/exec-grants.js')
    const { getTask } = await import('../../core/task-manager.js')
    const grants = listGrants({ all: req.query.all === '1' })
    const denied = listDenied()
    const titles = new Map<string, string>()
    for (const t of [...grants, ...denied]) {
      if (!titles.has(t.taskId)) titles.set(t.taskId, (await getTask(t.taskId).catch(() => undefined))?.title ?? '')
    }
    res.json({
      grants: grants.map((g) => ({ ...g, taskTitle: titles.get(g.taskId) || null })),
      denied: denied.map((a) => ({ taskId: a.taskId, host: a.host, askedAt: a.askedAt, answeredAt: a.answeredAt ?? null, taskTitle: titles.get(a.taskId) || null })),
      closedHosts: closedHosts(),
    })
  } catch (err) { next(err) }
})

/** A grant write the store refused (its file cannot be read whole: 503 exec_grants_unreadable) answers with its own code. */
async function grantWriteFailed(err: unknown, res: Response, next: NextFunction): Promise<void> {
  const { HostExecError } = await import('../../core/hosts/host-exec-target.js')
  if (err instanceof HostExecError) { res.status(err.status).json({ error: err.message, code: err.code }); return }
  next(err)
}

/** A grant is the user's word: only the person at this computer (a local origin and the person by the one rule: this-machine.ts) makes or revokes one. */
function humanOnly(req: Request, res: Response): boolean {
  if (isPersonAtThisMachine(req)) return false
  res.status(403).json({ error: 'Only the user, at this computer, grants or revokes a task\'s commands on another host', code: 'human_only' })
  return true
}

hostExecV1Router.post('/host-exec/grants', async (req: Request, res: Response, next: NextFunction) => {
  if (leaderOnly(res) || humanOnly(req, res)) return
  try {
    const b = (req.body ?? {}) as Record<string, unknown>
    const taskId = typeof b.task_id === 'string' ? b.task_id.trim() : ''
    const host = typeof b.host === 'string' ? b.host.trim() : ''
    if (!taskId || !host) { res.status(400).json({ error: 'task_id and host are required', code: 'bad_request' }); return }
    const { grant } = await import('../../core/hosts/exec-grants.js')
    res.json({ grant: await grant(taskId, host, 'settings') })
  } catch (err) { await grantWriteFailed(err, res, next) }
})

hostExecV1Router.delete('/host-exec/grants/:id', async (req: Request, res: Response, next: NextFunction) => {
  if (leaderOnly(res) || humanOnly(req, res)) return
  try {
    const { revokeGrant } = await import('../../core/hosts/exec-grants.js')
    const g = await revokeGrant(param(req.params.id))
    if (!g) { res.status(404).json({ error: 'No live grant with that id', code: 'not_found' }); return }
    res.json({ grant: g })
  } catch (err) { await grantWriteFailed(err, res, next) }
})

hostExecV1Router.put('/host-exec/hosts/:host', async (req: Request, res: Response, next: NextFunction) => {
  if (leaderOnly(res) || humanOnly(req, res)) return
  try {
    const host = param(req.params.host)
    const closed = (req.body as { closed?: unknown } | undefined)?.closed
    if (typeof closed !== 'boolean') { res.status(400).json({ error: 'closed (true or false) is required', code: 'bad_request' }); return }
    const { isOwnHost } = await import('../../core/hosts/host-exec.js')
    if (!(await isOwnHost(host))) { res.status(404).json({ error: `Unknown host: ${host}`, code: 'unknown_host' }); return }
    const { setHostClosed } = await import('../../core/hosts/exec-grants.js')
    res.json({ closedHosts: await setHostClosed(host, closed) })
  } catch (err) { await grantWriteFailed(err, res, next) }
})

/*
 * MCP servers and web services on another host (core/hosts/host-mcp.ts, host-http.ts),
 * under the same grant as its commands:
 *
 *   GET  /api/v1/hosts/:host/mcp?cwd=                    → { servers } (names only, no grant)
 *   GET  /api/v1/hosts/:host/mcp/:server/tools?cwd=      → { tools } or { running, callId }
 *   POST /api/v1/hosts/:host/mcp/:server/call            { tool, arguments?, cwd?, timeout_ms? } → the answer or { running, callId }
 *   GET  /api/v1/hosts/:host/mcp-calls/:callId?wait_ms=  → a call's answer
 *   POST /api/v1/hosts/:host/http                        { url, method?, headers?, body? | body_base64?, timeout_ms? } → the response
 */
function str(v: unknown): string | undefined {
  const s = Array.isArray(v) ? v[0] : v
  return typeof s === 'string' && s ? s : undefined
}

hostExecV1Router.get('/hosts/:host/mcp', (req: Request, res: Response, next: NextFunction) => {
  if (leaderOnly(res)) return
  void answer(req, res, next, async () => (await import('../../core/hosts/host-mcp.js')).listHostMcp({
    host: param(req.params.host), ...(str(req.query.cwd) ? { cwd: str(req.query.cwd) } : {}),
  }, callerSid(req)))
})

hostExecV1Router.get('/hosts/:host/mcp/:server/tools', (req: Request, res: Response, next: NextFunction) => {
  if (leaderOnly(res)) return
  void answer(req, res, next, async () => (await import('../../core/hosts/host-mcp.js')).hostMcpTools({
    host: param(req.params.host), server: param(req.params.server), ...(str(req.query.cwd) ? { cwd: str(req.query.cwd) } : {}),
  }, callerSid(req), callerGone(res)))
})

hostExecV1Router.post('/hosts/:host/mcp/:server/call', (req: Request, res: Response, next: NextFunction) => {
  if (leaderOnly(res)) return
  const b = (req.body ?? {}) as Record<string, unknown>
  void answer(req, res, next, async () => (await import('../../core/hosts/host-mcp.js')).hostMcpCall({
    host: param(req.params.host), server: param(req.params.server), tool: typeof b.tool === 'string' ? b.tool : '',
    ...(b.arguments !== undefined ? { arguments: b.arguments as Record<string, unknown> } : {}),
    ...(typeof b.cwd === 'string' ? { cwd: b.cwd } : {}),
    ...(num(b.timeout_ms) !== undefined ? { timeout_ms: num(b.timeout_ms) } : {}),
  }, callerSid(req), callerGone(res)))
})

hostExecV1Router.get('/hosts/:host/mcp-calls/:callId', (req: Request, res: Response, next: NextFunction) => {
  if (leaderOnly(res)) return
  void answer(req, res, next, async () => (await import('../../core/hosts/host-mcp.js')).hostMcpResult({
    host: param(req.params.host), call_id: param(req.params.callId), wait_ms: num(req.query.wait_ms),
  }, callerSid(req)))
})

hostExecV1Router.post('/hosts/:host/http', (req: Request, res: Response, next: NextFunction) => {
  if (leaderOnly(res)) return
  const b = (req.body ?? {}) as Record<string, unknown>
  void answer(req, res, next, async () => (await import('../../core/hosts/host-http.js')).httpOnHost({
    host: param(req.params.host), url: typeof b.url === 'string' ? b.url : '',
    ...(typeof b.method === 'string' ? { method: b.method } : {}),
    ...(b.headers && typeof b.headers === 'object' && !Array.isArray(b.headers) ? { headers: b.headers as Record<string, string> } : {}),
    ...(typeof b.body === 'string' ? { body: b.body } : {}),
    ...(typeof b.body_base64 === 'string' ? { body_base64: b.body_base64 } : {}),
    ...(num(b.timeout_ms) !== undefined ? { timeout_ms: num(b.timeout_ms) } : {}),
  }, callerSid(req), callerGone(res)))
})

function answerMaxOf(req: Request): { answer_max?: number } {
  const raw = req.headers[ANSWER_MAX_HEADER]
  const n = Number(Array.isArray(raw) ? raw[0] : raw)
  return Number.isFinite(n) && n > 0 ? { answer_max: n } : {}
}
