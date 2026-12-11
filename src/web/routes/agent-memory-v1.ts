/**
 * A task's own MEMORY.md (src/core/sessions/agent-memory.ts): the overview of its work Main, a lead
 * or a leader keeps for itself, refused whole past AGENT_MEMORY_MAX_CHARS (agent-memory-limits.ts).
 *
 *   GET  /api/v1/tasks/:id/agent-memory   { task_id, title, memory: {text, at} | null, chars, own_chars, kept_chars, soft_limit, limit, tighten_at }
 *   PUT  /api/v1/tasks/:id/agent-memory   { content, mode?: 'append' (default) | 'replace', confirm_drop?: true }
 *        answers { ..., dropped?: [sentences a replace left out], kept?: [lines it left out that were kept],
 *        moved?: n, left_out?: n }: a replace keeps a line another session or the user wrote, or one holding his
 *        words, under the Kept heading unless confirm_drop (agent-memory-keep.ts); `moved` kept lines it had no room
 *        for went to FROM_THE_USER_FILE in the memory folder (agent-memory.ts fitAgentMemory); `left_out` lines of
 *        the file the replace left out (confirm_drop's included) went word for word to LEFT_OUT_FILE beside it.
 *        Another's append carries "(by <writer>)" after its date.
 *   `soft_limit` is the size a client shows `chars` against: since 2026-12-11 the limit itself (the shipped
 *   phone app shows "chars of soft_limit" and reads it against 6,000 with no change); `tighten_at` is where
 *   Walnut starts asking the agent to rewrite it shorter. `own_chars` and `kept_chars` split `chars` into the
 *   writer's own text and the lines Walnut keeps (agent-memory-room.ts): a file over the limit only by kept
 *   lines still takes entries, and every screen that says it is over picks its words by them.
 *
 * Its memory folder (src/core/sessions/memory-folder.ts): the rest of the prompt blocks a cap
 * moved there, and the task's own longer notes. `:id` may be `_shared` for what every node shares.
 *   GET  /api/v1/tasks/:id/memory-files         { task_id, files: [{name, bytes, at, walnut, shared}] }
 *   GET  /api/v1/tasks/:id/memory-files/:name   { name, text, at, walnut, shared, part? }
 *        One of Walnut's appended files (from-the-user.md, left-out.md and their dated earlier parts) answers its
 *        last 12,000 characters, or `?offset=<n>&limit=<n>` that range, never the whole file: `part` is
 *        { offset, end, total } and a line in `text` says what is above and below (memory-folder.ts appendedPart).
 *   PUT  /api/v1/tasks/:id/memory-files/:name   { content } (a note of the task's own; "" removes it)
 *
 * Anyone may read it (the agent, a view that shows it folded). Its own session writes it, and so
 * may a person (no caller header) and another task's session, a lead noting a deadline for its
 * worker, say (2026-10-27, the user: "all human action can be done by agent also"). A write by
 * anyone but its own session records its writer on the file (`by`, `by_name`, `by_at`), so the
 * owner reading it back is told who else wrote in it; the owner's appends keep that, only its
 * replacing the whole file clears it. A write from another task's session is logged too. A write
 * past the limit is refused whole
 * (413 agent_memory_too_long), never cut; a completed task's is not written (409 task_complete:
 * the write would announce the completion again).
 */
import { Router, type Request, type Response } from 'express'
import { isFollower, role } from '../../core/server-role.js'
import {
  AGENT_MEMORY_MAX_CHARS, AGENT_MEMORY_SOFT_CHARS, AgentMemoryTooLongError, agentMemorySizes, agentMemoryWriterAfter, agentMemoryWriterName,
  droppedRecord, fitAgentMemory, hasDroppedRecord, type AgentMemoryWriterStamp,
} from '../../core/sessions/agent-memory.js'
import type { StoredMemory } from '../../core/artifacts/node-memory.js'
import { resolveCaller } from '../../core/sessions/session-send-core.js'
import { stillLeft, writerTag } from '../../core/sessions/agent-memory-keep.js'
import { getTask } from '../../core/task-manager.js'
import { changeNodeMemory, readNodeMemory } from '../../core/artifacts/node-memory.js'
import { log } from '../../logging/index.js'
import { body, header, param, resolveTask, RouteError } from './board-v1.js'
import { sendV1Error as sendError } from './v1-control-relay.js'
import { sendOwnAnswer } from '../middleware/coded-refusal-answer.js'
import { MemoryFolderError, SHARED_FOLDER, listMemoryFiles, readMemoryFile, writeOwnNote } from '../../core/sessions/memory-folder.js'
import { callerSidOrOutside } from './changed-by.js'

export const agentMemoryV1Router = Router()

/** The sizes every answer carries (see the header for what `soft_limit` means now). */
const SIZES = { soft_limit: AGENT_MEMORY_MAX_CHARS, limit: AGENT_MEMORY_MAX_CHARS, tighten_at: AGENT_MEMORY_SOFT_CHARS }

/** A text's size, split into its writer's own and the kept lines'. */
const sizesOf = (text: string | undefined) => {
  const { chars, own, kept } = agentMemorySizes(text ?? '')
  return { chars, own_chars: own, kept_chars: kept }
}

function route(fn: (req: Request, res: Response) => Promise<void>) {
  return (req: Request, res: Response) => {
    fn(req, res).catch((err: unknown) => {
      if (err instanceof RouteError) return sendError(res, err.status, err.code, err.message, err.extra)
      if (err instanceof AgentMemoryTooLongError) {
        return sendError(res, 413, err.code, err.message, {
          chars: err.chars, own_chars: err.own, kept_chars: err.kept, own_room: AGENT_MEMORY_MAX_CHARS - err.kept, limit: AGENT_MEMORY_MAX_CHARS,
          ...(err.overBefore ? { over_before: err.overBefore } : {}),
        })
      }
      if (err instanceof MemoryFolderError) return sendError(res, err.status, err.code, err.message)
      if (sendOwnAnswer(req, res, err)) return
      sendError(res, 500, 'internal', err instanceof Error ? err.message : String(err))
    })
  }
}

agentMemoryV1Router.get('/tasks/:id/agent-memory', route(async (req, res) => {
  const task = await resolveTask(param(req.params.id))
  const memory = (await readNodeMemory(task.id)) ?? null
  res.json({
    task_id: task.id, title: task.title, memory,
    ...sizesOf(memory?.text), ...SIZES,
    // A follower answers from its copy of the task, which can lack a memory the leader holds
    // (2026-12-09: a copy with none answered "is empty" for a memory of 12,000 characters).
    ...(isFollower() ? { from_copy: true } : {}),
  })
}))

agentMemoryV1Router.put('/tasks/:id/agent-memory', route(async (req, res) => {
  if (role() === 'replica') throw new RouteError(501, 'not_supported_cloud', 'A task\'s MEMORY.md is written on the primary box')
  const task = await resolveTask(param(req.params.id))
  // No session named is the person only for his own request; any other such caller is an agent (changed-by.ts).
  const sid = callerSidOrOutside(req)
  const b = body(req)
  if (typeof b.content !== 'string') throw new RouteError(400, 'bad_request', 'content (string) is required')
  const mode = b.mode === 'replace' ? 'replace' as const : 'append' as const
  // Who writes: its own session (stamp null), the user, or another task.
  const caller = sid ? await resolveCaller(sid).catch(() => null) : null
  const callerTaskId = caller?.kind === 'session' ? caller.record.taskId ?? null : null
  const own = !!sid && callerTaskId === task.id
  let stamp: AgentMemoryWriterStamp | null = null
  if (!sid) stamp = { by: 'human' }
  else if (!own) {
    const writer = callerTaskId ? await getTask(callerTaskId).catch(() => undefined) : undefined
    stamp = writer ? { by: `task:${writer.id}`, by_name: agentMemoryWriterName(writer) } : { by: 'agent', by_name: agentMemoryWriterName(undefined) }
  }
  const now = new Date().toISOString()
  let written: StoredMemory = { text: '', at: now }
  let dropped: string[] = []
  let kept: string[] = []
  let moved = 0
  let leftOut = 0
  let complete = false
  // Read-modify-write under the file's lock: an append racing a turn-end answer keeps both.
  const after = await changeNodeMemory(task.id, (current) => {
    // Lines another session or the user wrote, and his own words, stay unless the writer confirms dropping them;
    // what else left is said back (2026-11-29 org reflection, agent-memory-keep.ts). Those past their room move out.
    const f = fitAgentMemory(current?.text ?? '', b.content as string, mode, now, { tag: stamp ? writerTag(stamp) : undefined, confirmDrop: b.confirm_drop === true })
    const text = f.text
    kept = f.kept; dropped = f.dropped; moved = f.moved.length; leftOut = f.leftOut.length
    // The owner's next ask says what its own rewrite left out; any other write leaves that note where it was.
    // An entry the owner put back since is not asked for again (2026-11-29 review: it was appended twice).
    const pending = current?.dropped && !stamp ? { ...current.dropped, items: stillLeft(current.dropped.items, text) } : current?.dropped
    // A record holding only `left` (lines kept in left-out.md) still waits for its note (hasDroppedRecord).
    const left = stamp || mode === 'append' ? (hasDroppedRecord(pending) ? pending : undefined)
      : droppedRecord(f, now)
    written = {
      text, at: now, ...agentMemoryWriterAfter(current, mode, stamp, now), ...(left ? { dropped: left } : {}),
      ...(f.moved.length ? { move_out: f.moved } : {}), ...(f.leftOut.length ? { left_out: f.leftOut } : {}),
    }
    return written
  }, { shouldWrite: async () => { complete = (await getTask(task.id)).phase === 'COMPLETE'; return !complete } })
  if (complete) throw new RouteError(409, 'task_complete', `"${task.title}" is complete: its MEMORY.md is kept as it was. Reopen the task to change it.`)
  if (sid && !own) {
    log.task.info('agent memory written by another task\'s session', { taskId: task.id, mode, callerSid: sid, callerTaskId, chars: written.text.length })
  }
  // As a read now would answer it: `moved` is the file's own count, which the write adds to (node-memory.ts).
  const { move_out: _out, left_out: _left, move_id: _id, ...memory } = written
  res.json({
    task_id: task.id, title: task.title, memory: { ...memory, ...(after?.moved ? { moved: after.moved } : {}) },
    ...sizesOf(written.text), ...SIZES,
    ...(dropped.length ? { dropped } : {}), ...(kept.length ? { kept } : {}), ...(moved ? { moved } : {}), ...(leftOut ? { left_out: leftOut } : {}),
  })
}))

/** The folder's task id: `_shared`, or a task by id or unique prefix. */
async function folderTask(raw: string): Promise<{ id: string | null; title: string }> {
  if (raw === SHARED_FOLDER) return { id: null, title: 'shared' }
  const task = await resolveTask(raw)
  return { id: task.id, title: task.title }
}

agentMemoryV1Router.get('/tasks/:id/memory-files', route(async (req, res) => {
  const { id, title } = await folderTask(param(req.params.id))
  // A follower holds no memory folder: it says so, so an empty list is not read as "no notes".
  res.json({ task_id: id ?? SHARED_FOLDER, title, files: await listMemoryFiles(id), ...(isFollower() ? { not_held: true } : {}) })
}))

/** The host the task's session runs on: the caller's own session when it is the task's, else its newest one. */
async function sessionHostOf(taskId: string, callerSid: string | undefined): Promise<string | undefined> {
  const { getSessionByClaudeId, getSessionsForTask } = await import('../../core/session-tracker.js')
  const caller = callerSid ? await getSessionByClaudeId(callerSid).catch(() => null) : null
  if (caller?.taskId === taskId) return caller.host ?? undefined
  const records = await getSessionsForTask(taskId).catch(() => [])
  const newest = [...records].sort((a, b) => (b.lastActiveAt || b.startedAt || '').localeCompare(a.lastActiveAt || a.startedAt || ''))[0]
  return newest?.host ?? undefined
}

/** A non-negative whole number from the query, or undefined. */
const queryInt = (v: unknown): number | undefined => {
  const n = typeof v === 'string' && /^\d{1,9}$/.test(v) ? Number(v) : NaN
  return Number.isFinite(n) ? n : undefined
}

agentMemoryV1Router.get('/tasks/:id/memory-files/:name', route(async (req, res) => {
  const { id } = await folderTask(param(req.params.id))
  const offset = queryInt(req.query.offset)
  const limit = queryInt(req.query.limit)
  res.json(await readMemoryFile(id, param(req.params.name), {
    range: { ...(offset !== undefined ? { offset } : {}), ...(limit ? { limit } : {}) },
    // A pointer the notice or the compaction hook told before the session's next start wrote its file.
    // Composed from the inputs a spawn reads (its host's directory and fleet, its own notes), so a
    // moved block of the task's state is written again as its session would see it.
    regenerate: async () => {
      if (!id) return []
      const { composeSessionContext } = await import('../../core/sessions/session-context.js')
      const { composed } = await composeSessionContext(id, await sessionHostOf(id, header(req, 'x-walnut-caller-sid')))
      return composed.overflows
    },
  }))
}))

agentMemoryV1Router.put('/tasks/:id/memory-files/:name', route(async (req, res) => {
  if (role() === 'replica') throw new RouteError(501, 'not_supported_cloud', 'Memory folder files are written on the primary box')
  const { id, title } = await folderTask(param(req.params.id))
  const b = body(req)
  if (typeof b.content !== 'string') throw new RouteError(400, 'bad_request', 'content (string) is required')
  // The shared folder, the name, Walnut's files and the length: checkOwnNote, which a follower
  // holding a note for this route runs too (replica/away-calls.ts).
  const out = await writeOwnNote(id, param(req.params.name), b.content)
  const sid = header(req, 'x-walnut-caller-sid')
  log.task.info('memory folder note written', { taskId: id, name: out.name, bytes: out.bytes, removed: out.removed, callerSid: sid ?? null })
  res.json({ task_id: id, title, ...out })
}))
