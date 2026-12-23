/**
 * Project routes — the single grouping layer (`task_projects` registry).
 *
 * A project is identified case-insensitively, carries at most ONE provider
 * claim (`source`), and owns its settings in the registry row's `metadata`
 * blob (default_cwd, default_host, summary, remote_list, …).
 *
 * Inbox is the ABSENCE of a project ('' / null on the task). It has no registry
 * row, so it is never listed here, never renamable, and never claimable — its
 * task counts ride along on GET / as a separate `inbox` field.
 *
 * Express 5 ALREADY percent-decodes route params, so `req.params.name` is the
 * literal project name. Do NOT wrap it in decodeURIComponent(): a name with a
 * literal '%' (e.g. "50% done") double-decodes and throws URIError → 500.
 */

import { endForGoneClient } from '../client-gone.js'
import { Router, type Request, type Response, type NextFunction } from 'express'
import {
  ensureProject,
  renameProject,
  deleteProject,
  deleteProjectCascade,
  ProjectRemoteDeleteUnsupportedError,
  derivedFromTasks,
  slimTaskOf,
  getStoreProjects,
  getProjectRecord,
  getProjectMetadata,
  setProjectMetadata,
  ProjectSourceConflictError,
  InvalidProjectNameError,
} from '../../core/task-manager.js'
import { getProjectSummary } from '../../core/project-memory.js'
import { getConfig } from '../../core/config-manager.js'
import { listedProjects } from '../../core/test-run.js'
import { registry } from '../../core/integration-registry.js'
import type { TaskSource } from '../../core/types.js'
import type { SlimTask } from '../../core/task-manager.js'
import { orgDisplayTitle, pickLead } from '../../core/org/org-tree.js'
import { INBOX_PROJECT, isInboxProject } from '../../core/inbox-project.js'
import { ProjectSettingsError } from '../../core/sessions/project-launch-defaults.js'
import { callerSidOrOutside } from './changed-by.js'

export const projectsRouter = Router()

interface Counts { todo: number; active: number; done: number }

function emptyCounts(): Counts {
  return { todo: 0, active: 0, done: 0 }
}

function tally(counts: Counts, phase: string): void {
  if (phase === 'TODO') counts.todo++
  else if (phase === 'COMPLETE') counts.done++
  else counts.active++
}

/** 409 body for a project claim conflict. */
function conflictBody(err: ProjectSourceConflictError) {
  return {
    error: err.message,
    project: err.project,
    intended_source: err.intendedSource,
    existing_source: err.existingSource,
  }
}

/** Per-project + Inbox task counts and the open leads, one pass over the store per state of it. */
const COUNTS = Symbol('project counts')
async function collectCounts(): Promise<{ byProject: ReadonlyMap<string, Counts>; inbox: Counts; leads: readonly SlimTask[] }> {
  // Every task's project, phase and title only: derived once per state of the store, never a
  // projection of every task per call (listTasksSlim: 30 to 60 ms of JS on 8.9k tasks, 2026-12-12).
  return derivedFromTasks(COUNTS, (tasks) => {
    const byProject = new Map<string, Counts>()
    const inbox = emptyCounts()
    const leads: SlimTask[] = []
    for (const t of tasks) {
      // Every open lead, a plugin's or a metadata row too, as the list before the derivation had them.
      if (t.org_role === 'lead' && t.phase !== 'COMPLETE') leads.push(slimTaskOf(t))
      // A plugin's own task (Task.plugin_only) is in no project count.
      if ((t.title ?? '').startsWith('.metadata') || t.plugin_only) continue
      const project = (t.project || '').trim()
      // The Inbox (its name, or the '' an older row has) counts in its own slot, as before.
      if (isInboxProject(project)) { tally(inbox, t.phase); continue }
      const key = project.toLowerCase()
      let entry = byProject.get(key)
      if (!entry) { entry = emptyCounts(); byProject.set(key, entry) }
      tally(entry, t.phase)
    }
    // Shared by every caller until the store changes: frozen, so none can change it for the next.
    for (const c of byProject.values()) Object.freeze(c)
    return { byProject, inbox: Object.freeze(inbox), leads: Object.freeze(leads) }
  }, { minimal: true })
}

/** A project's open lead (its VP in the org chart), the same one the Org page names. */
function leadOf(leads: readonly SlimTask[], project: string): { id: string; title: string } | undefined {
  const lead = pickLead(leads, project)
  return lead ? { id: lead.id, title: orgDisplayTitle(lead) } : undefined
}

/**
 * Build the projects listing payload — registry rows + task counts + favorite
 * flag, plus Inbox counts. Envelope (NOT a bare array): the Inbox keeps its own slot. It is a
 * registry row now (inbox-project.ts), but every client already shows it as the one fixed
 * entry, so it stays out of `projects` (an older client listing it twice) and its slot names
 * it and carries its settings:
 *   { projects: [{ name, source, order_index?, metadata?, favorite, counts, lead?, start_source }],
 *     inbox: { counts, name?, metadata?, start_source? } }
 * `lead` (additive): the project's open lead, `{ id, title }`, when it has one.
 * `start_source` (additive): where a new task of it gets its code, or null (project-source.ts).
 * Shared by GET /api/projects and GET /api/v1/projects.
 */
export async function buildProjectsPayload(): Promise<{
  projects: Array<Record<string, unknown>>
  inbox: { counts: Counts; name: string; metadata?: Record<string, unknown>; start_source?: unknown }
}> {
  const [storeProjects, { byProject, inbox, leads: openLeads }, config] = await Promise.all([
    getStoreProjects(),
    collectCounts(),
    getConfig(),
  ])
  // A test run reads its own favorites (test-run-prefs.ts), the ones its writes changed.
  const { withTestRunFavorites } = await import('./favorites.js')
  const starred = withTestRunFavorites({ projects: config.favorites?.projects ?? [], notes: [] }).projects
  const favorites = new Set(starred.map((p) => p.toLowerCase()))

  // A test run's project (src/core/test-run.ts) is in no list while only test work lives in it.
  const inboxKey = Object.keys(storeProjects).find((name) => isInboxProject(name))
  const inboxRecord = inboxKey ? storeProjects[inboxKey] : undefined
  const listed = Object.fromEntries(Object.entries(storeProjects).filter(([name]) => !isInboxProject(name)))
  const shown = listedProjects(listed, (name) => {
    const c = byProject.get(name.toLowerCase())
    return !!c && c.todo + c.active + c.done > 0
  })
  const leads = openLeads
  // Where a new task of the project gets its code (core/workspaces/project-source.ts); local reads only.
  const { startSourceReader } = await import('../../core/workspaces/project-source.js')
  const startSourceOf = await startSourceReader()
  const projects = Object.entries(shown).map(([name, record]) => {
    const lead = leadOf(leads, name)
    return {
      name,
      source: record.source,
      // The outside service's name, for a client that shows it without the plugin list (the phone's
      // Local / <service> choice). Additive.
      ...(record.source !== 'local' ? { source_name: registry.get(record.source)?.name ?? registry.getTombstone(record.source)?.name ?? record.source } : {}),
      ...(record.order_index !== undefined ? { order_index: record.order_index } : {}),
      ...(record.metadata ? { metadata: record.metadata } : {}),
      favorite: favorites.has(name.toLowerCase()),
      counts: byProject.get(name.toLowerCase()) ?? emptyCounts(),
      ...(lead ? { lead } : {}),
      start_source: startSourceOf(record.metadata),
    }
  })

  return {
    projects,
    inbox: {
      counts: inbox,
      name: inboxKey ?? INBOX_PROJECT,
      ...(inboxRecord?.metadata ? { metadata: inboxRecord.metadata } : {}),
      start_source: startSourceOf(inboxRecord?.metadata),
    },
  }
}

// GET /api/projects
projectsRouter.get('/', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    res.json(await buildProjectsPayload())
  } catch (err) {
    next(err)
  }
})

// POST /api/projects — create a project registry row { name, source? }.
// IDEMPOTENT (ensureProject): re-posting an existing name is a 200 with
// created:false and the EXISTING row's source — a second caller can never
// steal a claim.
projectsRouter.post('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { name, source } = req.body as { name?: unknown; source?: unknown }

    if (typeof name !== 'string' || name.trim() === '') {
      res.status(400).json({ error: 'name must be a non-empty string' })
      return
    }
    if (source !== undefined) {
      // Any registered SYNC plugin id (plus 'local') is valid — no hardcoded
      // list, so an installed third-party plugin can claim a project. A plugin
      // without the sync capability (ui/tools/skills only) is excluded: it would
      // accept the binding and then never push anything.
      const validSources = new Set(['local', ...registry.getSyncPlugins().map((p) => p.id)])
      if (typeof source !== 'string' || !validSources.has(source)) {
        res.status(400).json({ error: `source must be one of: ${[...validSources].join(', ')}` })
        return
      }
    }

    const { projectSourceRefusal } = await import('../../core/plugins/integration-list.js')
    const refusal = await projectSourceRefusal(typeof source === 'string' ? source : 'local',
      callerSidOrOutside(req), (req.body as { user_words?: unknown }).user_words)
    if (refusal) {
      res.status(403).json({ error: refusal, code: 'user_decision' })
      return
    }

    // `human: true` — this route IS the explicit human create, so it is the one
    // door back from a project tombstone (see project-tombstones.ts). Every other
    // writer that names a deleted project gets Inbox instead.
    const result = await ensureProject(name, (source as TaskSource | undefined) ?? 'local', {
      writer: 'POST /api/projects', human: true,
    })
    res.status(result.created ? 201 : 200).json(result)
  } catch (err) {
    if (err instanceof ProjectSourceConflictError) {
      res.status(409).json(conflictBody(err))
      return
    }
    // Bad NAME SHAPE (path separators, '..', NUL, leading '.') is a client error.
    if (err instanceof InvalidProjectNameError) {
      res.status(400).json({ error: err.message, project: err.project })
      return
    }
    next(err)
  }
})

// PATCH /api/projects/:name — rename (merges on collision, case-insensitive).
projectsRouter.patch('/:name', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const from = req.params.name as string
    const { name } = req.body as { name?: unknown }

    if (typeof name !== 'string' || name.trim() === '') {
      res.status(400).json({ error: 'name must be a non-empty string' })
      return
    }

    const result = await renameProject(from, name)
    res.json(result)
  } catch (err) {
    if (err instanceof ProjectSourceConflictError) {
      res.status(409).json(conflictBody(err))
      return
    }
    if (err instanceof InvalidProjectNameError) {
      res.status(400).json({ error: err.message, project: err.project })
      return
    }
    const msg = err instanceof Error ? err.message : String(err)
    if (/^No project /.test(msg)) {
      res.status(404).json({ error: msg })
      return
    }
    if (msg.includes('mixed sources')) {
      res.status(409).json({ error: msg })
      return
    }
    next(err)
  }
})

// DELETE /api/projects/:name — drop the registry row; its tasks fall back to
// the Inbox (which itself is never deleted).
//
// Provider-claimed projects: a plain DELETE is refused (409) because the remote
// container still exists and the next pull would just recreate the project.
// `?remote=1` opts into the CASCADE: the plugin deletes the remote container
// (MS To-Do: the list itself), local tasks detach to source='local' + Inbox
// (never deleted — the cascade removes the container, not the data), and the
// registry row goes. The flag is required precisely because the remote half is
// irreversible — a bare DELETE must never reach into the user's provider account.
//
// The move + row removal MUST be one transaction (a half-applied delete leaves
// tasks pointing at a project with no row), which only the storage layer can do,
// hence core's deleteProject / deleteProjectCascade.
projectsRouter.delete('/:name', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const name = req.params.name as string
    if (isInboxProject(name)) {
      res.status(400).json({ error: 'The Inbox cannot be deleted: it is where every task without another project goes.' })
      return
    }
    const cascade = req.query.remote === '1' || req.query.remote === 'true'
    const record = await getProjectRecord(name)
    if (!record) {
      res.status(404).json({ error: `No project "${name}" found` })
      return
    }

    if (record.source !== 'local' && !cascade) {
      res.status(409).json({
        error: `Project "${record.name}" is claimed by ${record.source}. Its remote container still exists — deleting only locally would desync (the next pull recreates it). Re-request with ?remote=1 to also delete the remote container (irreversible), or delete the container in the provider's app first.`,
        project: record.name,
        existing_source: record.source,
        cascade_available: !!registry.get(record.source)?.sync.deleteProjectRemote,
      })
      return
    }

    if (record.source !== 'local') {
      const result = await deleteProjectCascade(record.name)
      res.json({ project: record.name, ...result })
      return
    }

    const result = await deleteProject(record.name)
    res.json({ project: record.name, ...result, remoteDeleted: false, source: 'local' })
  } catch (err) {
    if (err instanceof ProjectRemoteDeleteUnsupportedError) {
      res.status(409).json({ error: err.message, project: err.project, existing_source: err.source })
      return
    }
    // The plugin's remote call failed (auth expired, Graph 5xx…) — nothing local
    // changed (cascade deletes remote-first), so surface it as a gateway error
    // and let the client retry.
    const msg = err instanceof Error ? err.message : String(err)
    if (/^No project /.test(msg)) {
      res.status(404).json({ error: msg })
      return
    }
    next(err)
  }
})

/**
 * Everything the project detail pane needs in one call: registry settings,
 * memory summary, task counts, claim. Shared by GET /api/projects/:name/metadata
 * and GET /api/v1/projects/:name/metadata.
 */
export async function buildProjectMetadataPayload(name: string): Promise<Record<string, unknown>> {
  const record = await getProjectRecord(name)
  const canonical = record?.name ?? name
  const { byProject } = await collectCounts()
  const { startSourceReader } = await import('../../core/workspaces/project-source.js')
  return {
    name: canonical,
    source: record?.source ?? 'local',
    metadata: record?.metadata ?? {},
    start_source: (await startSourceReader())(record?.metadata),
    // MEMORY.md header for memory/projects/<project>/ — a FLAT one-segment
    // path (memory-dir-migration flattened the old two-segment layout).
    memorySummary: getProjectSummary(canonical)?.description ?? null,
    counts: byProject.get(canonical.toLowerCase()) ?? emptyCounts(),
  }
}

// GET /api/projects/:name/metadata — everything the project detail pane needs
// in one call: registry settings, memory summary, task counts, claim.
projectsRouter.get('/:name/metadata', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const name = req.params.name as string
    if (!name.trim()) {
      res.status(400).json({ error: 'Inbox has no project settings' })
      return
    }
    res.json(await buildProjectMetadataPayload(name))
  } catch (err) {
    next(err)
  }
})

// PUT /api/projects/:name/metadata — MERGE settings into the registry row
// (default_cwd / default_host / …). Creates the row when absent. Returns the
// merged blob.
//
// A field is cleared by sending it as JSON `null` — NOT `undefined`, which
// JSON.stringify drops client-side so the field never reaches the server (the
// old value merged straight back and the clear looked like a self-revert).
// `null` is normalized to `undefined` here because the merge is a spread: a key
// whose value is undefined disappears on serialization, which is exactly
// delete-key semantics, whereas a stored literal `null` would linger as a
// falsy-but-present setting.
projectsRouter.put('/:name/metadata', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const name = req.params.name as string
    const settings = req.body as Record<string, unknown>

    if (!name.trim()) {
      res.status(400).json({ error: 'Inbox has no project settings' })
      return
    }
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
      res.status(400).json({ error: 'body must be a JSON object' })
      return
    }

    const normalized: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(settings)) {
      normalized[key] = value === null ? undefined : value
    }

    const result = await setProjectMetadata(name, normalized)
    res.json(result)
  } catch (err) {
    // A launch default that does not check out (project-launch-defaults.ts) is the caller's to fix.
    if (err instanceof ProjectSettingsError) {
      res.status(400).json({ error: err.message })
      return
    }
    next(err)
  }
})

// POST /api/projects/:name/summary/regenerate — rebuild the fast-model project
// summary on demand (backfill for pre-existing projects; the automatic path is
// the task-count thresholds in project-summary.ts).
projectsRouter.post('/:name/summary/regenerate', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const name = req.params.name as string
    if (!name.trim()) {
      res.status(400).json({ error: 'Inbox has no AI summary' })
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
      res.status(422).json({ error: 'summary generation produced nothing (no tasks, or model unavailable)' })
      return
    }
    const metadata = await getProjectMetadata(name)
    res.json({
      summary: metadata?.summary ?? null,
      summary_task_count: metadata?.summary_task_count ?? null,
    })
  } catch (err) {
    next(err)
  }
})
