/**
 * Task workspaces at the start paths. Each start path calls ONE function here:
 *
 *   quick-start route   workspaceLaunchPlan: a draft that asked for an isolated
 *                       workspace files its task now and starts the session once
 *                       the workspace is ready, in it; an existing task with a
 *                       ready workspace launches in it.
 *   task-start          deferTaskStart (a start of a task whose workspace is not
 *                       ready waits for it) and workspaceStartPlace (a ready one
 *                       is where it runs: cwd and host as one pair).
 *   mobile launch       mobileWorkspacePlace (same rule; a phone does not wait).
 *
 * A session never starts half-way: until the workspace is ready the task shows
 * "Preparing workspace…", and a failure shows the provider's error with Retry.
 */

import { isInboxProject } from '../inbox-project.js'
import { thisMachine } from '../own-machine.js'
import type { Task } from '../types.js'
import type { TaskWorkspace, WorkspacePendingStart } from './types.js'
import { QuickStartError } from '../sessions/quick-start.js'
import { WorkspaceError } from './daemon-client.js'
import { findProvider, validateInputs } from './registry.js'
import { belongsToWorkspace, insideRoot, isLaunchReady, leftWorkspace, needsCreation, setupBlocksLaunch, setupHoldsLaunch } from './decisions.js'
import { deferStart, managerDeps, recordRequestFailure, requestWorkspace } from './manager.js'
import { role } from '../server-role.js'
import type { VouchedJob } from '../plugin-jobs/job-caller.js'
import type { ProgramCaller } from '../program-owner.js'

function normHost(host: string | undefined | null): string {
  return !host || host === 'local' ? '__local__' : host
}


async function organizeUnfiled(taskId: string, cwd: string, message: string): Promise<void> {
  try {
    const { backgroundAiDisabled } = await import('../cheap-model.js')
    if (backgroundAiDisabled()) return
    const { organizeQuickStartTask } = await import('../session-organize.js')
    await organizeQuickStartTask(taskId, cwd, message)
  } catch { /* best effort, like the quick-start pass it stands in for */ }
}

function asQuickStartError(err: unknown): unknown {
  return err instanceof WorkspaceError ? new QuickStartError(err.message, err.status, { error: err.message, code: err.code, ...(err.data ?? {}) }) : err
}

/** A ready workspace's cwd, for a task in the parent chain (recordedCwd). */
export function workspaceCwdOf(task: Pick<Task, 'workspace'>): string | undefined {
  return isLaunchReady(task.workspace) && !leftWorkspace(task.workspace) ? task.workspace.cwd : undefined
}

/** Where a start of this task runs when its workspace is ready; null when it is not, or the start names another place. */
export function workspaceStartPlace(task: Pick<Task, 'workspace'>, params: { cwd?: string; host?: string }): { cwd: string; host: string } | null {
  const ws = task.workspace
  if (!isLaunchReady(ws) || leftWorkspace(ws)) return null
  if (params.cwd !== undefined && !belongsToWorkspace(ws, params.cwd)) return null
  if (params.host !== undefined && normHost(params.host) !== ws.host) return null
  return { cwd: insideRoot(ws.root, params.cwd) ? params.cwd! : ws.cwd, host: ws.host === '__local__' ? '' : ws.host }
}

export interface DeferredTaskStart { taskId: string; title: string; started: false; preparing: true }

/** What a task-start hands a workspace to replay once it is ready. */
export interface TaskStartAsk {
  message?: string; model?: string; mode?: string; effort?: string; engine?: string; cwd?: string
  requestedAt?: string; callerSid?: string; callerJob?: VouchedJob; callerProgram?: ProgramCaller; callerUnproven?: boolean; userRequest?: string; expectReply?: boolean; replyTimeoutSecs?: number; handsOn?: string; source: string
}

export function taskStartPending(task: Task, params: TaskStartAsk): WorkspacePendingStart {
  return {
    via: 'task-start',
    message: params.message?.trim() || task.description || `Working on task: ${task.title}`,
    ...(params.model ? { model: params.model } : {}),
    ...(params.mode ? { mode: params.mode } : {}),
    ...(params.effort ? { effort: params.effort } : {}),
    ...(params.engine ? { engine: params.engine } : {}),
    ...(params.callerSid ? { caller_sid: params.callerSid } : {}),
    ...(params.callerSid && params.callerJob ? { caller_job: { plugin: params.callerJob.plugin, job: params.callerJob.job, host: params.callerJob.host } } : {}),
    // The outside program that asked it (core/program-owner.ts): its key's hash, never the key.
    ...(params.callerProgram ? { caller_program: { label: params.callerProgram.label, host: params.callerProgram.host, key_hash: params.callerProgram.keyHash } } : {}),
    ...(params.callerUnproven ? { caller_unproven: true as const } : {}),
    ...(params.userRequest ? { user_request: params.userRequest } : {}),
    ...(params.expectReply !== undefined ? { expect_reply: params.expectReply } : {}),
    ...(params.replyTimeoutSecs !== undefined ? { reply_timeout_secs: params.replyTimeoutSecs } : {}),
    ...(params.handsOn ? { hands_on: params.handsOn } : {}),
    source: params.source,
    at: params.requestedAt ?? new Date().toISOString(),
  }
}

/** Would deferTaskStart take this start (its workspace is on the way, or must be made again)? */
export function willDeferStart(task: Pick<Task, 'workspace'>, params: { cwd?: string }): boolean {
  const ws = task.workspace
  if (!ws || (params.cwd !== undefined && !belongsToWorkspace(ws, params.cwd))) return false
  return ws.state === 'removing' || ws.state === 'creating' || needsCreation(ws) || setupHoldsLaunch(ws) || setupBlocksLaunch(ws)
}

/** task_start of a task whose workspace is not ready: remember the start, make the workspace, start then. */
export async function deferTaskStart(task: Task, params: TaskStartAsk): Promise<DeferredTaskStart | null> {
  const ws = task.workspace
  if (!ws || !willDeferStart(task, params)) return null
  if (ws.state === 'removing') throw new QuickStartError('This task\'s workspace is being removed; start the session after it is gone.', 409)
  try {
    await deferStart(task.id, taskStartPending(task, params))
  } catch (err) {
    throw asQuickStartError(err)
  }
  return { taskId: task.id, title: task.title, started: false, preparing: true }
}

/**
 * task_start that asks for an isolated workspace (`workspace: { provider, inputs? }`,
 * the draft's "Isolated workspace" row): the same requestWorkspace the draft's
 * launch reaches, with the start waiting in it. `place` is where the start would
 * run without one (the anchor folder and host). Null = nothing to make: the task
 * already has a ready workspace (the start runs in it) or one on the way
 * (deferTaskStart queues the start).
 */
export async function requestTaskStartWorkspace(
  task: Task, params: TaskStartAsk, asked: { provider: string; inputs?: unknown; byDefault?: boolean }, place: { cwd: string; host?: string },
): Promise<DeferredTaskStart | null> {
  const ws = task.workspace
  if (ws?.left) {
    throw new QuickStartError(`This task left its isolated workspace (${ws.root ?? ws.cwd ?? 'its worktree'} on ${ws.host === '__local__' ? 'this machine' : ws.host}) when it moved or changed folder; it gets a new one only once that one is cleaned up (the task's completion).`, 409)
  }
  if (ws && (isLaunchReady(ws) || ws.state === 'creating')) return null
  if (ws?.state === 'removing') throw new QuickStartError('This task\'s workspace is being removed; start the session after it is gone.', 409)
  if (role() === 'replica') throw new QuickStartError('Isolated workspaces are made by the Walnut on your Mac.', 409)
  try {
    await requestWorkspace(task.id, {
      provider: asked.provider, host: normHost(place.host), anchor: place.cwd, inputs: asked.inputs,
      pending: taskStartPending(task, params), ...(asked.byDefault ? { byDefault: true } : {}),
    })
  } catch (err) {
    throw asQuickStartError(err)
  }
  return { taskId: task.id, title: task.title, started: false, preparing: true }
}

/** The phone's launch on an existing task: a ready workspace is where it runs; a phone does not wait for one. */
export async function mobileWorkspacePlace(taskId: string, cwd: string, host: string | undefined): Promise<{ cwd: string; host: string | undefined } | null> {
  const task = await managerDeps().getTask(taskId)
  const ws = task?.workspace
  if (!ws || !belongsToWorkspace(ws, cwd)) return null
  if (!isLaunchReady(ws)) {
    const what = ws.state === 'creating' ? 'is still being prepared; try again in a moment'
      : ws.state === 'removing' ? 'is being removed'
        : ws.state === 'removed' ? 'was removed (start the task on your Mac to make a new one)'
          : 'is not ready (open the task on your Mac to retry it)'
    throw new QuickStartError(`This task's isolated workspace ${what}.`, 409)
  }
  if (host !== undefined && normHost(host) !== ws.host) {
    throw new QuickStartError(`This task's workspace lives on ${ws.host === '__local__' ? thisMachine() : ws.host}.`, 409)
  }
  return { cwd: insideRoot(ws.root, cwd) ? cwd : ws.cwd, host: ws.host === '__local__' ? undefined : ws.host }
}

export interface QuickStartWorkspacePlan {
  /** Answer this instead (a refusal). */
  refuse?: { status: number; body: Record<string, unknown> }
  /** Launch now, here (an existing task's ready workspace). */
  cwd?: string
  /** File the task without starting; `begin` makes the workspace and answers the route. */
  defer?: true
  begin?: (task: Task, pending: Omit<WorkspacePendingStart, 'via' | 'at'> & { at?: string }) => Promise<Record<string, unknown>>
}

/** The quick-start route's workspace step (body field `workspace: { provider, inputs? }`, or `{ auto: true }`). */
export async function workspaceLaunchPlan(body: Record<string, unknown>, ctx: {
  cwd: string; host?: string; existingTaskId?: string; isWalnutAgent: boolean
}): Promise<QuickStartWorkspacePlan | null> {
  let asked = body.workspace && typeof body.workspace === 'object' ? body.workspace as Record<string, unknown> : null
  const refuse = (status: number, error: string, code: string) => ({ refuse: { status, body: { error, code } } })
  let existing: Task | null = null
  // A bound draft's Start (▶ on an existing task): the task's own row decides.
  if (ctx.existingTaskId) existing = await managerDeps().getTask(ctx.existingTaskId)
  const ws = existing?.workspace
  // `{ auto: true }`: the draft's default, sent before the host answered which provider claims the
  // folder. Decided here as a task_start's default is: the claiming provider, or the folder itself.
  if (asked && asked.auto === true && typeof asked.provider !== 'string') {
    asked = ctx.isWalnutAgent || ws ? null : await (await import('./default-isolation.js')).draftDefaultAsk(ctx.cwd, normHost(ctx.host))
  }
  const begin = (request: { provider: string; inputs?: unknown } | null): QuickStartWorkspacePlan => ({
    defer: true,
    begin: async (task, pending) => {
      const full: WorkspacePendingStart = { ...pending, via: 'quick-start', at: pending.at ?? new Date().toISOString() }
      try {
        const cur = task.workspace
        // A ready one (its setup held the start at plan time) takes the start on the row too.
        const updated = cur && (cur.state === 'creating' || needsCreation(cur) || isLaunchReady(cur)) && (!request || request.provider === cur.provider)
          ? await deferStart(task.id, full)
          : await requestWorkspace(task.id, { provider: request!.provider, host: normHost(ctx.host), anchor: ctx.cwd, inputs: request?.inputs, pending: full })
        // quickStartSession returned before its auto-organize pass (the real start is a
        // retry on this task, which skips it), so an unfiled new task gets it here.
        if (!ctx.existingTaskId && isInboxProject(updated.project)) void organizeUnfiled(updated.id, ctx.cwd, pending.message)
        return { taskId: updated.id, task: updated, preparing: true }
      } catch (err) {
        if (err instanceof WorkspaceError) {
          // The row records the refusal (with the launch) so the task shows it with Retry.
          const cur = task.workspace
          const req = request ?? (cur ? { provider: cur.provider, inputs: cur.inputs } : null)
          const latest = req
            ? await recordRequestFailure(task.id, { provider: req.provider, host: normHost(ctx.host), anchor: ctx.cwd, inputs: req.inputs }, full, err).catch(() => null)
            : null
          return { taskId: task.id, task: latest ?? task, preparing: false, workspaceError: err.message }
        }
        throw err
      }
    },
  })

  if (asked) {
    if (ctx.isWalnutAgent) return refuse(400, 'A quick question has no isolated workspace.', 'bad-request')
    const providerId = typeof asked.provider === 'string' ? asked.provider : ''
    if (ws && isLaunchReady(ws)) {
      if (normHost(ctx.host) !== ws.host) return refuse(409, `This task's workspace lives on ${ws.host === '__local__' ? thisMachine() : ws.host}.`, 'host-mismatch')
      // Its setup script still holds the first session, or waits for the person's choice:
      // this start waits with it (a person's start then shows that choice; an agent's goes on).
      return setupHoldsLaunch(ws) || setupBlocksLaunch(ws) ? begin(null) : { cwd: ws.cwd }
    }
    if (ws?.state === 'removing') return refuse(409, 'This task\'s workspace is being removed.', 'busy')
    if (!ws || ws.state === 'removed' || !(ws.state === 'creating' || needsCreation(ws)) || ws.provider !== providerId) {
      const provider = await findProvider(providerId)
      if (!provider) return refuse(400, `Unknown workspace provider: ${providerId || '(none)'}`, 'unknown-provider')
      const inputs = validateInputs(provider.inputSchema, asked.inputs)
      if (typeof inputs === 'string') return refuse(400, inputs, 'bad-inputs')
      if (role() === 'replica') return refuse(409, 'Isolated workspaces are made by the Walnut on your Mac.', 'cloud')
      return begin({ provider: providerId, inputs })
    }
    return begin(null)
  }
  // A removed workspace is made again (same provider and inputs): the task asked for isolation.
  if (!ws || !belongsToWorkspace(ws, ctx.cwd)) return null
  if (isLaunchReady(ws)) {
    if (normHost(ctx.host) !== ws.host) return refuse(409, `This task's workspace lives on ${ws.host === '__local__' ? thisMachine() : ws.host}.`, 'host-mismatch')
    if (setupHoldsLaunch(ws) || setupBlocksLaunch(ws)) return begin(null)
    return { cwd: insideRoot(ws.root, ctx.cwd) ? ctx.cwd : ws.cwd }
  }
  if (ws.state === 'removing') return refuse(409, 'This task\'s workspace is being removed.', 'busy')
  return begin(null)
}
