/**
 * Transfer a task to another engine or host, and the host profiles that make
 * a transfer start well (core/transfer/, core/hosts/host-profile.ts).
 *
 *   GET   /tasks/:id/transfer-options   what the task can move to: blocked pairs carry a reason, a host not
 *                                       connected now `connected: false` (from what is known, transfer-known.ts)
 *   POST  /tasks/:id/transfer           do it, in the same task (in-task.ts; waits up
 *                                       to wait_ms, default 20s, then 202 with the transfer id)
 *   GET   /transfers/:id                that transfer: 200 result, its error, 202 still running, or 200
 *                                       unconfirmed (a restart lost it while its new task was pending)
 *   GET   /hosts/:host/profile          what Walnut knows about a host (+ a few-line summary)
 *   PATCH /hosts/:host/profile          the user names the host's kind or leaves a note
 */
import { Router, type Request, type Response, type NextFunction } from 'express'
import { log } from '../../logging/index.js'
import { ENGINE_REGISTRY, isKnownEngine } from '../../core/agents/engine-registry.js'
import { hostDisplayName } from '../../core/hosts/host-display-name.js'
import { TransferError, transferOptions, LOCAL_HOST, normalizeHost } from '../../core/transfer/planner.js'
import type { HostKind } from '../../core/hosts/host-profile.js'
import type { SessionEffort, SessionEngine, SessionMode } from '../../core/types.js'
import type { TransferJob } from '../../core/transfer/transfer-jobs.js'
import { isFollower } from '../../core/server-role.js'
import { thisMachine } from '../../core/own-machine.js'
import { missingIsNull } from '../../lib/id-ref.js'
import { callerUnprovenOf } from '../../lib/caller-unproven.js'
import { callerSidOrOutside } from './changed-by.js'
import { NEEDS_MAIN_COMPUTER, tellLateFailure } from './session-switch-route.js'
import { startRouteSource } from '../../core/sessions/send-sent-by.js'

export const transferV1Router = Router()

const KINDS: readonly HostKind[] = ['laptop', 'public-cloud-vm', 'private-cloud-vm', 'dev-box', 'unknown']

function sendError(res: Response, err: unknown, next: NextFunction): void {
  const status = (err as { status?: number }).status
  if (err instanceof TransferError || typeof status === 'number') {
    res.status(status ?? 500).json({ ...((err as { detail?: Record<string, unknown> }).detail ?? {}), error: err instanceof Error ? err.message : String(err), code: (err as { code?: string }).code })
    return
  }
  next(err)
}

async function enabledHosts(): Promise<string[]> {
  const { getConfig } = await import('../../core/config-manager.js')
  const { pickableHosts } = await import('../../core/hosts/joined-twins.js')
  const config = await getConfig()
  return pickableHosts(config.hosts ?? {}, config.net, config).map(([alias]) => alias)
}

transferV1Router.get('/tasks/:id/transfer-options', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { getTask } = await import('../../core/task-manager.js')
    const task = await getTask(String(req.params.id)).catch(missingIsNull)
    if (!task) { res.status(404).json({ error: 'Task not found' }); return }
    const { taskConversation } = await import('../../core/sessions/task-session-claim.js')
    const session = await taskConversation(task.id)
    const hosts = await enabledHosts()
    const engines = [...ENGINE_REGISTRY.values()].map((c) => ({ id: c.id, displayName: c.displayName }))
    const { readHostProfile } = await import('../../core/hosts/host-profile.js')
    const { getConfig } = await import('../../core/config-manager.js')
    const { defaultCarry } = await import('../../core/sessions/engine-switch-loss.js')
    const hostRows = (await getConfig()).hosts ?? {}
    const { knownAgainstTransfer } = await import('../../core/transfer/transfer-known.js')
    const nameOf = (alias: string): string => hostDisplayName(alias, (hostRows[alias] as { label?: unknown } | undefined)?.label)
    const known = await knownAgainstTransfer(engines.map((e) => e.id), hosts.map((alias) => ({ alias, name: nameOf(alias) })))
    const profiles = await Promise.all([LOCAL_HOST, ...hosts].map(async (alias) => {
      const p = await readHostProfile(alias).catch(() => null)
      // The name a person knows the host by (the cloud box's alias is internal).
      const label = alias === LOCAL_HOST ? undefined : nameOf(alias)
      return { alias, ...(label && label !== alias ? { label } : {}), kind: p?.kind ?? 'unknown', probedAt: p?.probed?.probedAt ?? null, ...(known.away.has(alias) ? { connected: false as const } : {}), ...(known.askingOf.has(alias) ? { asking: true as const } : {}) }
    }))
    res.json({
      taskId: task.id,
      source: session ? {
        sessionId: session.claudeSessionId,
        engine: session.engine ?? 'claude',
        host: normalizeHost(session.host),
        cwd: session.cwd ?? task.cwd ?? null,
        // What the new session starts with unless the person picks otherwise.
        model: session.cliModel || session.model || null,
        // The model it runs on, for a label when `model` is the CLI's own 'default'.
        runningModel: session.model ?? null,
        effort: session.effort ?? null,
        permissionMode: session.mode ?? null,
        ...(session.process_status === 'running' ? { running: true as const } : {}),
      } : null,
      engines,
      hosts: profiles,
      options: transferOptions(engines.map((e) => e.id), hosts, known.why),
      // A machine is being asked about its engines behind this answer: read it once more in a moment.
      ...(known.asking ? { asking: true as const } : {}),
      // How the conversation goes when the person picks no way (POST with no `mode`).
      defaultMode: (await defaultCarry()).carry ? 'brief' : 'carry',
    })
  } catch (err) { next(err) }
})

/** One answer shape for POST and GET: 200 the result, the job's error status, or 202 still running. */
async function sendJob(res: Response, job: TransferJob): Promise<void> {
  if (job.state === 'done') { res.json({ transferId: job.id, state: job.state, ...job.result }); return }
  if (job.state === 'unconfirmed') {
    res.json({ transferId: job.id, state: job.state, sourceTaskId: job.taskId, taskId: job.newTaskId, ...(job.error ? { error: job.error.message } : {}) })
    return
  }
  if (job.state === 'error') {
    res.status(job.error?.status ?? 500).json({ ...(job.error?.detail ?? {}), transferId: job.id, state: job.state, error: job.error?.message, code: job.error?.code })
    return
  }
  const [{ getTask }, { stillChecking }] = await Promise.all([import('../../core/task-manager.js'), import('../../core/transfer/transfer-jobs.js')])
  const checking = stillChecking(job, await getTask(job.taskId).catch(() => null))
  // It ended meanwhile.
  if (job.state !== 'running') return sendJob(res, job)
  res.status(202).json({ transferId: job.id, state: job.state, sourceTaskId: job.taskId, startedAt: job.startedAt, ...(checking ? { checking: true as const } : {}) })
}

/**
 * A transfer moves files between the Mac's daemons and writes the Mac's task
 * store, so no replica runs one itself. (A host replica's front forwards every
 * write to the Mac by its route table's default, and answers needs_leader while
 * the Mac is away; this refusal is the backstop.)
 */
transferV1Router.use(['/tasks/:id/transfer', '/hosts/:host/profile'], (req: Request, res: Response, next: NextFunction) => {
  if (req.method === 'GET' || !isFollower()) { next(); return }
  res.status(501).json({ error: NEEDS_MAIN_COMPUTER, code: 'not_supported_cloud' })
})

function waitMs(raw: unknown, fallback: number): number {
  const n = typeof raw === 'string' ? Number(raw) : typeof raw === 'number' ? raw : NaN
  return Number.isFinite(n) ? n : fallback
}

transferV1Router.post('/tasks/:id/transfer', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>
    const engine = body.engine
    if (engine !== undefined && !isKnownEngine(engine)) { res.status(400).json({ error: `Walnut has no engine named ${String(engine)}.` }); return }
    const mode = body.mode
    if (mode !== undefined && mode !== 'carry' && mode !== 'brief') { res.status(400).json({ error: 'mode is carry or brief' }); return }
    const str = (k: string) => (typeof body[k] === 'string' && (body[k] as string).trim() ? (body[k] as string).trim() : undefined)
    // Every transfer keeps its task (in-task.ts, 2026-12-18): keep_source is read no more.
    const { transferInTask } = await import('../../core/transfer/in-task.js')
    const jobs = await import('../../core/transfer/transfer-jobs.js')
    const job = jobs.startTransferJob({
      taskId: String(req.params.id),
      ...(engine ? { engine: engine as SessionEngine } : {}),
      ...(str('host') ? { host: str('host') } : {}),
      ...(str('cwd') ? { cwd: str('cwd') } : {}),
      ...(mode ? { mode } : {}),
      ...(str('model') ? { model: str('model') } : {}),
      ...(str('effort') ? { effort: str('effort') as SessionEffort } : {}),
      ...(str('permission_mode') ? { permissionMode: str('permission_mode') as SessionMode } : {}),
      ...(str('message') ? { message: str('message') } : {}),
      // No session named: the person only for his own request, else an outside caller (changed-by.ts).
      callerSid: callerSidOrOutside(req),
      source: startRouteSource('api-v1', req),
      callerUnproven: callerUnprovenOf(req),
    }, transferInTask)
    await jobs.waitForTransferJob(job, waitMs(body.wait_ms, 20_000))
    // Answered while it still runs: a failure from here on is told to the session that asked.
    const early = (job.answeredEarly ??= new Set())
    const who = callerSidOrOutside(req) ?? ''
    if ((job.state === 'running' || res.destroyed) && !early.has(who)) {
      // One that joined another's transfer is told of its own words, not that one's.
      const joined = early.size > 0
      early.add(who)
      void jobs.transferJobEnd(job).then(() => {
        if (job.state !== 'error') return
        tellLateFailure(req, joined && job.error?.code !== 'server_restarting' ? new Error(job.error?.message) : job.failure, {
          taskId: job.taskId, kind: 'transfer', ...(str('message') ? { text: str('message') } : {}),
        })
      })
    }
    await sendJob(res, job)
  } catch (err) {
    log.web.warn('transfer failed', { taskId: req.params.id, error: err instanceof Error ? err.message : String(err) })
    sendError(res, err, next)
  }
})

transferV1Router.get('/transfers/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const jobs = await import('../../core/transfer/transfer-jobs.js')
    const job = jobs.getTransferJob(String(req.params.id)) ?? await jobs.unconfirmedTransferJob(String(req.params.id))
    if (!job) { res.status(404).json({ error: 'No such transfer on this server (it finished over an hour ago, or the server restarted); check the task instead', code: 'transfer_not_found' }); return }
    await sendJob(res, await jobs.waitForTransferJob(job, waitMs(req.query.wait_ms, 0)))
  } catch (err) { next(err) }
})

transferV1Router.get('/hosts/:host/profile', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const host = normalizeHost(String(req.params.host))
    const { readHostProfile, hostProfileSummary } = await import('../../core/hosts/host-profile.js')
    const profile = await readHostProfile(host)
    const [{ getConfig }, { experimentalEnabled }] = await Promise.all([import('../../core/config-manager.js'), import('../../core/experimental.js')])
    if (!experimentalEnabled((await getConfig({ view: true })).experimental, 'machine_descriptions')) {
      res.json({ profile, summary: hostProfileSummary(profile, host === LOCAL_HOST ? thisMachine() : host) })
      return
    }
    // The leader's own machine is a Mac only where it runs on one (a leader switch can move it to Linux).
    const label = host === LOCAL_HOST ? thisMachine() : host
    const { pluginLinesFor, pluginsOnHosts } = await import('../../core/plugins/plugins-on-hosts.js')
    const plugins = pluginLinesFor(host, await pluginsOnHosts().catch(() => []))
    res.json({ profile, summary: [hostProfileSummary(profile, label), ...plugins].join('\n') })
  } catch (err) { sendError(res, err, next) }
})

transferV1Router.patch('/hosts/:host/profile', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const host = normalizeHost(String(req.params.host))
    const body = (req.body ?? {}) as { kind?: unknown; user_note?: unknown; refresh?: unknown }
    if (body.kind !== undefined && body.kind !== null && !KINDS.includes(body.kind as HostKind)) {
      res.status(400).json({ error: `kind is one of ${KINDS.join(', ')}` }); return
    }
    const hp = await import('../../core/hosts/host-profile.js')
    if (body.refresh === true) {
      const [{ probeHostFacts }, { hostFailure }] = await Promise.all([import('../../core/transfer/daemon-transfer-client.js'), import('../../core/transfer/transfer.js')])
      // A host away (no link, no door) answers as a transfer's does: 502 host_offline, never a 500.
      await hp.recordProbedFacts(host, await probeHostFacts(host).catch(async (err: unknown) => { throw await hostFailure(err) }))
    }
    const profile = await hp.updateHostProfile(host, (p) => {
      if (body.kind === null) {
        p.kindSetByUser = false
        if (p.probed) { const c = hp.classifyHost(p.probed); p.kind = c.kind; p.kindReasons = c.reasons }
      } else if (typeof body.kind === 'string') {
        p.kind = body.kind as HostKind
        p.kindSetByUser = true
        p.kindReasons = ['set by the user']
      }
      if (typeof body.user_note === 'string') p.userNote = body.user_note.trim().slice(0, 600) || undefined
    })
    res.json({ profile })
  } catch (err) { sendError(res, err, next) }
})
