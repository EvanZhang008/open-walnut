/**
 * /api/v1 projects + ordering + project favorites (additive, Wave 2).
 * Semantics identical to the web routes (projects.ts / ordering.ts /
 * favorites.ts) — same core functions, zero duplicated logic.
 *
 *   GET    /projects                     → { projects, inbox }
 *   POST   /projects { name, source? }   → 200/201 ensureProject result
 *   PATCH  /projects/:name { name }      → rename result
 *   DELETE /projects/:name[?remote=1]    → delete/cascade result
 *   GET    /ordering                     → { projects }
 *   PUT    /ordering/projects { order }  → { projects }
 *   POST   /favorites/projects/:name     → { projects }
 *   DELETE /favorites/projects/:name     → { projects }
 *   GET    /projects/:name/metadata      → detail-pane payload    (Wave 3)
 *   PUT    /projects/:name/metadata      → merged settings blob   (Wave 3; REPLICA 501)
 *   POST   /projects/:name/summary/regenerate → { summary, summary_task_count } (Wave 3; REPLICA 501)
 *
 * Replica classes:
 * - Listing/create: Class A. The replica has a real local task store; a new
 *   project registry row also materializes on the primary the moment a task
 *   op naming it rides the outbox (same path POST /v1/tasks uses).
 * - Rename/delete: Class C — 501 not_supported_cloud on a REPLICA. The
 *   registry has NO outbox channel, so a replica-local rename/delete would be
 *   silently reverted by the next projection import, and cascade delete needs
 *   the primary's provider plugin auth. Doing it wrong is worse than a clear
 *   501 (same single-writer lesson as routines).
 * - Ordering/favorites: Class A — config-backed, same as the Wave-1 note
 *   favorites (config rides git-sync between the boxes).
 *
 * Frozen-contract note: everything here is additive (docs/reference/api-v1.md).
 */

import { endForGoneClient } from '../client-gone.js'
import { logRouteError } from './route-error-log.js'
import { Router, type Request, type Response, type NextFunction } from 'express'
import { CLOUD_MODE } from '../../constants.js'
import { isFollower } from '../../core/server-role.js'
import { log } from '../../logging/index.js'
import { sendV1Error as sendError } from './v1-control-relay.js'
import { handsToAppErrorHandler } from '../middleware/link-failure-answer.js'
import { isInboxProject } from '../../core/inbox-project.js'
import { callerSidOrOutside } from './changed-by.js'

export const projectsV1Router = Router()

/**
 * Map the task-manager's project errors onto the frozen v1 vocabulary.
 * Returns true when the error was handled (response sent).
 */
async function sendProjectError(res: Response, err: unknown): Promise<boolean> {
  const tm = await import('../../core/task-manager.js')
  if (err instanceof tm.ProjectSourceConflictError) {
    sendError(res, 409, 'conflict', err.message, {
      project: err.project,
      intended_source: err.intendedSource,
      existing_source: err.existingSource,
    })
    return true
  }
  if (err instanceof tm.InvalidProjectNameError) {
    sendError(res, 400, 'bad_request', err.message, { project: err.project })
    return true
  }
  if (err instanceof tm.ProjectRemoteDeleteUnsupportedError) {
    sendError(res, 409, 'conflict', err.message, { project: err.project, existing_source: err.source })
    return true
  }
  const msg = err instanceof Error ? err.message : String(err)
  if (/^No project /.test(msg)) {
    sendError(res, 404, 'not_found', msg)
    return true
  }
  if (msg.includes('mixed sources')) {
    sendError(res, 409, 'conflict', msg)
    return true
  }
  return false
}

// GET /api/v1/projects — registry rows + task counts + favorite flags + Inbox.
projectsV1Router.get('/projects', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const { buildProjectsPayload } = await import('./projects.js')
    res.json(await buildProjectsPayload())
  } catch (err) {
    next(err)
  }
})

// POST /api/v1/projects { name, source? } — idempotent create (ensureProject):
// re-posting an existing name is a 200 with created:false and the EXISTING
// row's source — a second caller can never steal a claim.
projectsV1Router.post('/projects', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { name, source } = (req.body ?? {}) as { name?: unknown; source?: unknown }
    if (typeof name !== 'string' || name.trim() === '') {
      sendError(res, 400, 'bad_request', 'name must be a non-empty string')
      return
    }
    const { registry } = await import('../../core/integration-registry.js')
    if (source !== undefined) {
      // Any registered SYNC plugin id (plus 'local') is valid — no hardcoded
      // list. A ui/tools/skills-only plugin can't be a task source (no sync).
      const validSources = new Set(['local', ...registry.getSyncPlugins().map((p) => p.id)])
      if (typeof source !== 'string' || !validSources.has(source)) {
        sendError(res, 400, 'bad_request', `source must be one of: ${[...validSources].join(', ')}`)
        return
      }
    }
    const { projectSourceRefusal } = await import('../../core/plugins/integration-list.js')
    const refusal = await projectSourceRefusal(typeof source === 'string' ? source : 'local',
      callerSidOrOutside(req), (req.body as { user_words?: unknown }).user_words)
    if (refusal) {
      sendError(res, 403, 'user_decision', refusal)
      return
    }
    const tm = await import('../../core/task-manager.js')
    try {
      // `human: true` — an explicit create is the ONE way back from a project
      // tombstone (see project-tombstones.ts).
      const result = await tm.ensureProject(name, (source as import('../../core/types.js').TaskSource | undefined) ?? 'local', {
        writer: 'POST /api/v1/projects', human: true,
      })
      res.status(result.created ? 201 : 200).json(result)
    } catch (err) {
      if (await sendProjectError(res, err)) return
      throw err
    }
  } catch (err) {
    next(err)
  }
})

// PATCH /api/v1/projects/:name { name } — rename (merges on collision,
// case-insensitive). REPLICA: 501 — see the header comment.
projectsV1Router.patch('/projects/:name', async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (isFollower()) {
      sendError(res, 501, 'not_supported_cloud', 'Project rename runs on the primary box only (the registry has no replica write-back channel)')
      return
    }
    const from = String(req.params.name ?? '')
    const { name } = (req.body ?? {}) as { name?: unknown }
    if (typeof name !== 'string' || name.trim() === '') {
      sendError(res, 400, 'bad_request', 'name must be a non-empty string')
      return
    }
    const tm = await import('../../core/task-manager.js')
    try {
      res.json(await tm.renameProject(from, name))
    } catch (err) {
      if (await sendProjectError(res, err)) return
      throw err
    }
  } catch (err) {
    next(err)
  }
})

// DELETE /api/v1/projects/:name[?remote=1] — drop the registry row; tasks fall
// back to Inbox. Provider-claimed projects refuse a plain DELETE (409) because
// the remote container still exists; ?remote=1 opts into the irreversible
// cascade (plugin deletes the remote container, local tasks detach to Inbox).
// REPLICA: 501 — see the header comment.
projectsV1Router.delete('/projects/:name', async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (isFollower()) {
      sendError(res, 501, 'not_supported_cloud', 'Project delete runs on the primary box only (cascade needs the primary\'s provider plugins)')
      return
    }
    const name = String(req.params.name ?? '')
    if (isInboxProject(name)) {
      sendError(res, 400, 'bad_request', 'The Inbox cannot be deleted: it is where every task without another project goes.')
      return
    }
    const cascade = req.query.remote === '1' || req.query.remote === 'true'
    const tm = await import('../../core/task-manager.js')
    const { registry } = await import('../../core/integration-registry.js')
    try {
      const record = await tm.getProjectRecord(name)
      if (!record) {
        sendError(res, 404, 'not_found', `No project "${name}" found`)
        return
      }
      if (record.source !== 'local' && !cascade) {
        sendError(res, 409, 'conflict',
          `Project "${record.name}" is claimed by ${record.source}. Re-request with ?remote=1 to also delete the remote container (irreversible), or delete the container in the provider's app first.`, {
            project: record.name,
            existing_source: record.source,
            cascade_available: !!registry.get(record.source)?.sync.deleteProjectRemote,
          })
        return
      }
      if (record.source !== 'local') {
        const result = await tm.deleteProjectCascade(record.name)
        res.json({ project: record.name, ...result })
        return
      }
      const result = await tm.deleteProject(record.name)
      res.json({ project: record.name, ...result, remoteDeleted: false, source: 'local' })
    } catch (err) {
      if (await sendProjectError(res, err)) return
      throw err
    }
  } catch (err) {
    next(err)
  }
})

// ─── Project metadata + AI summary (Wave 3) ──────────────────────────────────

// GET /api/v1/projects/:name/metadata — the project detail-pane payload
// (registry settings + memory summary + task counts + claim). Works on both
// boxes (the replica reads its local store copy).
projectsV1Router.get('/projects/:name/metadata', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const name = String(req.params.name ?? '')
    if (!name.trim()) {
      sendError(res, 400, 'bad_request', 'Inbox has no project settings')
      return
    }
    const { buildProjectMetadataPayload } = await import('./projects.js')
    res.json(await buildProjectMetadataPayload(name))
  } catch (err) {
    next(err)
  }
})

// PUT /api/v1/projects/:name/metadata — MERGE settings into the registry row
// (default_cwd / default_host / …); a field is cleared by sending JSON null.
// REPLICA: 501 — registry writes have no write-back channel (same rule as
// rename/delete above).
projectsV1Router.put('/projects/:name/metadata', async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (isFollower()) {
      sendError(res, 501, 'not_supported_cloud', 'Project settings live in the primary box\'s registry (no replica write-back channel)')
      return
    }
    const name = String(req.params.name ?? '')
    const settings = req.body as Record<string, unknown>
    if (!name.trim()) {
      sendError(res, 400, 'bad_request', 'Inbox has no project settings')
      return
    }
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
      sendError(res, 400, 'bad_request', 'body must be a JSON object')
      return
    }
    // null → undefined = delete-key semantics on the merge (matches the web route).
    const normalized: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(settings)) {
      normalized[key] = value === null ? undefined : value
    }
    const tm = await import('../../core/task-manager.js')
    try {
      res.json(await tm.setProjectMetadata(name, normalized))
    } catch (err) {
      const { ProjectSettingsError } = await import('../../core/sessions/project-launch-defaults.js')
      if (err instanceof ProjectSettingsError) {
        sendError(res, 400, 'bad_request', err.message)
        return
      }
      if (await sendProjectError(res, err)) return
      throw err
    }
  } catch (err) {
    next(err)
  }
})

// POST /api/v1/projects/:name/summary/regenerate — rebuild the fast-model
// project summary on demand. REPLICA: 501 (needs the primary's model
// credentials AND writes the registry). An unusable result (no tasks / model
// unavailable) → 422.
projectsV1Router.post('/projects/:name/summary/regenerate', async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (isFollower()) {
      sendError(res, 501, 'not_supported_cloud', 'Project summaries are generated on the primary box (model + registry write)')
      return
    }
    const name = String(req.params.name ?? '')
    if (!name.trim()) {
      sendError(res, 400, 'bad_request', 'Inbox has no AI summary')
      return
    }
    // The user waits on this one (the pane spins), so it is interactive. When
    // the response closes before it is sent (the tab closed, the client gave up),
    // nobody waits: the turn stops unless another request joined it.
    const gone = new AbortController()
    res.on('close', () => { if (!res.writableFinished) gone.abort() })
    const { regenerateSummaryOnDemand } = await import('../../core/project-summary.js')
    const ok = await regenerateSummaryOnDemand(name, gone.signal)
    if (gone.signal.aborted) return endForGoneClient(res)
    if (!ok) {
      sendError(res, 422, 'unprocessable', 'summary generation produced nothing (no tasks, or model unavailable)')
      return
    }
    const tm = await import('../../core/task-manager.js')
    const metadata = await tm.getProjectMetadata(name)
    res.json({
      summary: metadata?.summary ?? null,
      summary_task_count: metadata?.summary_task_count ?? null,
    })
  } catch (err) {
    next(err)
  }
})

// ─── Ordering (project display order, config-backed) ─────────────────────────

// GET /api/v1/ordering → { projects: [names in display order] }
// REPLICA: the order lives in the primary's machine-local config.yaml, so the
// replica serves the copy the primary pushes on its task projection
// (`project_order`), and its own config only when the primary predates that.
projectsV1Router.get('/ordering', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    if (CLOUD_MODE) {
      const { readTaskProjection } = await import('../../core/task-projection.js')
      const pushed = (await readTaskProjection().catch(() => null))?.project_order
      if (Array.isArray(pushed)) {
        const { v1ProjectName } = await import('../../core/inbox-project.js')
        res.json({ projects: pushed.map((p: string) => v1ProjectName(p)) })
        return
      }
    }
    // The web route's read: a test run's own copy, else config.yaml (routes/ordering.ts).
    const { readOrdering } = await import('./ordering.js')
    const { v1ProjectName } = await import('../../core/inbox-project.js')
    res.json({ projects: (await readOrdering()).projects.map(v1ProjectName) })
  } catch (err) {
    next(err)
  }
})

// PUT /api/v1/ordering/projects { order } — replace the flat project order.
projectsV1Router.put('/ordering/projects', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { order } = (req.body ?? {}) as { order?: unknown }
    if (!Array.isArray(order) || !order.every((p) => typeof p === 'string')) {
      sendError(res, 400, 'bad_request', 'order must be an array of strings')
      return
    }
    const { writeOrdering } = await import('./ordering.js')
    res.json({ projects: await writeOrdering('projects', order as string[], 'PUT /api/v1/ordering/projects') })
  } catch (err) {
    next(err)
  }
})

// ─── Project favorites (completes the Wave-1 note-favorites pair) ────────────

// POST /api/v1/favorites/projects/:name — add (idempotent, case-insensitive;
// stored under the registry's canonical spelling when the row exists).
projectsV1Router.post('/favorites/projects/:name', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const raw = String(req.params.name ?? '')
    if (!raw.trim()) {
      sendError(res, 400, 'bad_request', 'project name is required')
      return
    }
    // Resolve to the registry's canonical spelling (project identity is
    // case-insensitive); best-effort — a project with no row keeps the
    // caller's spelling.
    let name = raw
    try {
      const { getProjectRecord } = await import('../../core/task-manager.js')
      name = (await getProjectRecord(raw))?.name ?? raw
    } catch { /* registry unavailable — keep the caller's spelling */ }
    // The web route's write: a test run's own copy, else config.yaml (routes/favorites.ts).
    const { editFavorites } = await import('./favorites.js')
    const lower = name.toLowerCase()
    const f = await editFavorites((f) => {
      if (!f.projects.some((p) => p.toLowerCase() === lower)) f.projects.push(name)
    })
    res.json({ projects: f.projects })
  } catch (err) {
    next(err)
  }
})

// DELETE /api/v1/favorites/projects/:name — remove (case-insensitive).
projectsV1Router.delete('/favorites/projects/:name', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const raw = String(req.params.name ?? '')
    if (!raw.trim()) {
      sendError(res, 400, 'bad_request', 'project name is required')
      return
    }
    const lower = raw.toLowerCase()
    const { editFavorites } = await import('./favorites.js')
    const f = await editFavorites((f) => { f.projects = f.projects.filter((p) => p.toLowerCase() !== lower) })
    res.json({ projects: f.projects })
  } catch (err) {
    next(err)
  }
})

// Router-level error funnel — keeps unexpected failures in the frozen shape.
projectsV1Router.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  // A host replica's refusal of a store it only holds a copy of, or a host link that
  // failed: the app's error handler answers it 503 (needs_leader with its why, or
  // host_reconnecting), never a 500 card (middleware/link-failure-answer.ts).
  if (handsToAppErrorHandler(err) && !res.headersSent) { _next(err); return }
  logRouteError(err, 'api-v1 projects route error', res)
  if (res.headersSent) {
    res.end()
    return
  }
  sendError(res, 500, 'internal', 'Internal server error')
})
