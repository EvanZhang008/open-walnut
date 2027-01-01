/**
 * /api/v1 search + memory + notifications + favorites + notes utilities
 * (additive) — the Wave-1 read/utility set. Every endpoint reuses the SAME
 * core/shared functions as the internal web routes; no logic duplication.
 *
 *   GET  /search?q&types&limit        → { results }              (B: relay on replica; its own keyword search while the Mac is away)
 *   GET  /notes/search?q&mode&limit   → { results, folders?, degraded? } (A: string leg on replica)
 *   GET  /memory/browse               → { tree }                 (A: git-synced files)
 *   GET  /memory?category=            → { memories }
 *   GET  /memory/global | /memory/user       → { memory } | 404
 *   PUT  /memory/global | /memory/user { content | edits, expectedHash? } → { ok, updatedAt, changed, size }
 *   GET  /memory/telemetry            → { stores, note }          (Wave 3, A)
 *   POST /memory/daily-log/compact    → compaction result         (Wave 3, A)
 *   GET  /notifications               → { feed, unreadCount }    (B: relay on replica)
 *   POST /notifications/mark-read { ids? }        → { unreadCount }
 *   POST /notifications/dismiss { ids?, dedupKeys? } → { unreadCount, removed }
 *   GET  /favorites                   → { projects, notes }      (A)
 *   POST /favorites/notes { path }    → { notes }
 *   DELETE /favorites/notes { path }  → { notes }
 *   GET  /notes/attachment?path=      → attachment bytes          (A)
 *   POST /notes/attachment { notePath, data, mediaType } → { ok, path, name }
 *   POST /notes/move { from, to }     → { ok }
 *   POST /notes/folder { path }       → { ok }
 *
 * Replica classes: /search needs the search index, which lives on the primary
 * → relayed to it over `server.search`; while the primary is away (or the
 * relay can't serve), the replica's copy of that index when it keeps one
 * (marked `offline`), else a keyword search of its task copy (`offline`,
 * `degraded: 'offline-keyword'`). Notes search degrades
 * gracefully to its string leg
 * (performNotesSearch runs the semantic leg on a replica only while that copy
 * is ready). Favorites ride the git-synced data dir (Class A); on the companion,
 * memory and notes read its copy of the Mac's (stage 4d of
 * docs/plan/walnut-companion-unified-replica.md: replica/companion-copy-routes.ts,
 * core/companion-attachment-copy.ts), never its own disk. Notifications live in the primary's store only → Class B relay
 * over the `session.control` bridge command's `server.*` action family
 * (sessionId is ignored; '__server__' is passed as a placeholder).
 *
 * Frozen-contract note: everything here is additive (docs/reference/api-v1.md).
 */

import { audienceOf } from '../../core/notifications/audience.js'
import { withoutCallsOf } from '../../core/notifications/call-buttons.js'
import { logRouteError } from './route-error-log.js'
import { Router, type Request, type Response, type NextFunction } from 'express'
import { CLOUD_MODE } from '../../constants.js'
import { followerKind, isFollower } from '../../core/server-role.js'
import { log } from '../../logging/index.js'
import { relayControlAction, sendV1Error as sendError } from './v1-control-relay.js'
import { stripEntityRefs } from '../../utils/entity-refs.js'
import { handsToAppErrorHandler } from '../middleware/link-failure-answer.js'
import { companionMemoryRoutes } from '../../replica/companion-copy-routes.js'
import { nameAnswersHere } from '../middleware/answer-name.js'
import { isPersonInOwnWindow } from './person-caller.js'

export const searchMemoryV1Router = Router()
// A middleware below may answer before the route: real use names it as that route (answer-name.ts).
searchMemoryV1Router.use(nameAnswersHere())
// The companion's memory reads and saves take the Mac's copy and its journal (stage 4d); a pass-through elsewhere.
searchMemoryV1Router.use(companionMemoryRoutes('v1'))

/** Placeholder sessionId for the box-level `server.*` relay actions. */
const SERVER_RELAY_SID = '__server__'

/** The Mac is away by the companion's view (web/v1-forward/proxy.ts). Never throws. */
async function primaryAway(): Promise<boolean> {
  try {
    const { getV1Forward } = await import('../v1-forward/proxy.js')
    return await getV1Forward().primaryAway()
  } catch {
    return false
  }
}

// ─── Global search ───────────────────────────────────────────────────────────

// GET /api/v1/search?q=&types=task,memory,session,thread&limit=20
// B-class on replica since 2026-08-22: the search index never
// initializes on the cloud box, but the primary is usually REACHABLE over the
// bridge, so the query is relayed (`server.search`). Since 2026-10 a primary
// that is away (or a relay that can't serve) gets a keyword search of this
// box's copy instead of a 501: the copy holds every task.
searchMemoryV1Router.get('/search', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const q = typeof req.query.q === 'string' ? req.query.q : ''
    if (!q.trim()) {
      sendError(res, 400, 'bad_request', 'q (non-empty string) is required')
      return
    }
    // `type` accepted as an alias of `types` — same rationale as /api/search:
    // a guessed singular param must not silently fall back to default lanes.
    const rawTypes = req.query.types ?? req.query.type
    const typesParam = typeof rawTypes === 'string' ? rawTypes : undefined
    // Additive: `thread` (experiment threads_search) only when asked; the default stays the three.
    const VALID_TYPES = ['task', 'memory', 'session', 'thread'] as const
    let types: Array<(typeof VALID_TYPES)[number]> | undefined
    if (typesParam) {
      const requested = typesParam.split(',')
      const invalid = requested.filter((t) => !(VALID_TYPES as readonly string[]).includes(t))
      if (invalid.length > 0) {
        sendError(res, 400, 'bad_request', `invalid types: ${invalid.join(', ')} (valid: ${VALID_TYPES.join(', ')})`)
        return
      }
      types = [...new Set(requested)] as Array<(typeof VALID_TYPES)[number]>
    }
    const limit = req.query.limit ? Math.max(1, Math.min(100, Number(req.query.limit) || 20)) : undefined
    // The phone's extras (core/search-hit-tasks.ts): a longer semantic wait, and
    // the tasks its rows name, so a completed task can be drawn and opened.
    const [{ search }, extras] = await Promise.all([
      import('../../core/search.js'),
      import('../../core/search-hit-tasks.js'),
    ])
    const semanticDeadlineMs = extras.clampSemanticWaitMs(req.query.semanticWaitMs)
    const wantsTasks = extras.wantsHitTasks(req.query.tasks)
    const withTasks = async (results: Awaited<ReturnType<typeof search>>) => {
      const tasks = wantsTasks ? await extras.searchHitTasks(results) : undefined
      return tasks ? { results, tasks } : { results }
    }
    if (isFollower()) {
      // While the Mac answers, the forward (web/v1-forward/) took this call
      // already; here it is away by the forward's view, or the forward is off.
      // The companion still tries its control relay once; a host server's
      // forward is the only way it reaches the Mac.
      if (followerKind() === 'companion' && !(await primaryAway())) {
        const { callPrimaryControl } = await import('./v1-control-relay.js')
        const outcome = await callPrimaryControl('server.search', SERVER_RELAY_SID, {
          q, ...(types ? { types } : {}), ...(limit !== undefined ? { limit } : {}),
          ...(semanticDeadlineMs !== undefined ? { semanticWaitMs: semanticDeadlineMs } : {}),
          ...(wantsTasks ? { tasks: true } : {}),
        })
        if (outcome.ok) {
          res.json(outcome.result)
          return
        }
        log.web.info('v1 search: the Mac did not answer, searching this box\'s copy', { error: outcome.failure.message })
      }
      // The Mac away: this box's own copies. With its copy of the Mac's search
      // index (core/replication/search-replica-store.ts), the same hybrid
      // search the Mac runs; without it, a keyword search of the task copy.
      // A copy that leaves notes, memory or skills out says so (replica/search-kept.ts).
      const kept = await import('../../replica/search-kept.js')
      // Threads live in the Mac's thread index alone: asked for, this box's answer names them first.
      const partial = types?.includes('thread') ? { partial: { ...kept.THREADS_NOT_HERE } }
        : (!types || types.includes('memory')) && await kept.searchLeavesOut() ? { partial: { ...kept.PARTIAL_RESULTS } } : {}
      const ready = await import('../../core/search/companion-ready.js')
      if (ready.companionSearchReady()) {
        const asOf = ready.companionSearchAsOf()
        res.json({
          ...(await withTasks(await search(q, { types, limit, semanticDeadlineMs }))),
          offline: true, ...(asOf ? { asOf: new Date(asOf).toISOString() } : {}), ...partial,
        })
        return
      }
      res.json({ ...(await withTasks(await search(q, { types, limit }))), offline: true, degraded: 'offline-keyword', ...partial })
      return
    }
    // Agents' `search` reads this route: one link asked for names the task that made it.
    const [{ linksForSearch }, { readerOf }] = await Promise.all([import('../../core/link-tags-apply.js'), import('./thread-kept-gate.js')])
    res.json({ ...(await linksForSearch(q, await readerOf(req))), ...(await withTasks(await search(q, { types, limit, semanticDeadlineMs }))) })
  } catch (err) {
    next(err)
  }
})

// GET /api/v1/notes/search?q=&mode=&limit=&all=1 — hybrid notes search.
// Works on every server: on a follower performNotesSearch runs its semantic
// leg only while its copy of the leader's index is ready, and otherwise serves
// the string/FTS leg (degraded flag set).
searchMemoryV1Router.get('/notes/search', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const q = typeof req.query.q === 'string' ? req.query.q : ''
    const { performNotesSearch, indexWaitOf } = await import('./notes-v2.js')
    const payload = await performNotesSearch({
      q,
      limit: Number(req.query.limit) || 30,
      mode: ((typeof req.query.mode === 'string' && req.query.mode) || 'hybrid') as 'hybrid' | 'string' | 'semantic',
      includeAll: req.query.all === '1' || req.query.all === 'true',
      waitUntil: indexWaitOf(req),
    })
    res.json(payload)
  } catch (err) {
    next(err)
  }
})

// ─── Memory ──────────────────────────────────────────────────────────────────

// GET /api/v1/memory/browse — metadata tree of all memory sources.
searchMemoryV1Router.get('/memory/browse', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const { buildMemoryBrowseTree } = await import('./memory.js')
    res.json({ tree: await buildMemoryBrowseTree() })
  } catch (err) {
    next(err)
  }
})

// GET /api/v1/memory/telemetry (Wave 3) — write-path evidence per memory entry
// (age, revision churn, provenance). A: reads git-synced files; the sidecar
// bootstrap side effect is confined to the answering box's telemetry file.
searchMemoryV1Router.get('/memory/telemetry', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const { buildMemoryTelemetryPayload } = await import('./memory.js')
    res.json(await buildMemoryTelemetryPayload())
  } catch (err) {
    next(err)
  }
})

// POST /api/v1/memory/daily-log/compact { date?, threshold?, summarizer } —
// manual daily-log compaction with the extractive (no-LLM) summarizer.
// Wave 3, Class A (daily logs ride git-sync).
searchMemoryV1Router.post('/memory/daily-log/compact', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { compactDailyLogManual, MemoryOpError } = await import('./memory.js')
    try {
      res.json(await compactDailyLogManual(req.body ?? {}))
    } catch (err) {
      if (err instanceof MemoryOpError) {
        sendError(res, err.statusCode, err.statusCode === 404 ? 'not_found' : 'bad_request', err.message, err.extra)
        return
      }
      throw err
    }
  } catch (err) {
    next(err)
  }
})

// GET /api/v1/memory?category= — list memory entries (project/session/knowledge).
searchMemoryV1Router.get('/memory', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const category = typeof req.query.category === 'string' ? req.query.category : undefined
    const { listMemories } = await import('../../core/memory.js')
    res.json({ memories: listMemories(category) })
  } catch (err) {
    next(err)
  }
})

/**
 * PUT /api/v1/memory/{global,user}: `content` (the whole doc) or `edits` ([{ old, new }], each
 * old once, all or none), an optional `expectedHash` (409 conflict when the file moved on), and for
 * USER.md an optional `wording_only` (no rule changed: running sessions are not told its reworded lines).
 * A body without either, or an edit whose old text is not there, is refused and writes nothing.
 */
async function putMemoryDoc(doc: 'memory' | 'user', req: Request, res: Response): Promise<void> {
  const { writeMemoryDoc, MemoryConflictError } = await import('./memory.js')
  const { memoryChangeOf, MemoryEditError } = await import('../../core/memory-edits.js')
  const body = (req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>
  try {
    res.json(await writeMemoryDoc(doc, memoryChangeOf(body), body.expectedHash, body.wording_only === true))
  } catch (err) {
    if (err instanceof MemoryEditError) {
      sendError(res, err.status, err.code, err.message, err.index !== undefined ? { index: err.index } : undefined)
      return
    }
    if (err instanceof MemoryConflictError) {
      sendError(res, 409, 'conflict', `${doc === 'memory' ? 'MEMORY.md' : 'USER.md'} changed since that expectedHash; nothing was written: read it again`, { currentHash: err.currentHash })
      return
    }
    throw err
  }
}

// GET /api/v1/memory/global — read MEMORY.md.
searchMemoryV1Router.get('/memory/global', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const { readGlobalMemoryDoc } = await import('./memory.js')
    const memory = await readGlobalMemoryDoc()
    if (!memory) {
      sendError(res, 404, 'not_found', 'Global MEMORY.md not found')
      return
    }
    res.json({ memory })
  } catch (err) {
    next(err)
  }
})

// PUT /api/v1/memory/global { content } — write MEMORY.md (human-edit provenance).
searchMemoryV1Router.put('/memory/global', async (req: Request, res: Response, next: NextFunction) => {
  try {
    await putMemoryDoc('memory', req, res)
  } catch (err) {
    next(err)
  }
})

// GET /api/v1/memory/user — read USER.md.
searchMemoryV1Router.get('/memory/user', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const { readUserMemoryDoc } = await import('./memory.js')
    const memory = await readUserMemoryDoc()
    if (!memory) {
      sendError(res, 404, 'not_found', 'USER.md not found')
      return
    }
    res.json({ memory })
  } catch (err) {
    next(err)
  }
})

// PUT /api/v1/memory/user { content } — write USER.md.
searchMemoryV1Router.put('/memory/user', async (req: Request, res: Response, next: NextFunction) => {
  try {
    await putMemoryDoc('user', req, res)
  } catch (err) {
    next(err)
  }
})

// ─── Notifications ──────────────────────────────────────────────────────────

/**
 * Read-time bound on feed bodies (same value as the internal route — keep in
 * sync with MAX_FEED_BODY_CHARS in the web client).
 */
const MAX_BODY_CHARS = 600

function sanitizeBody(body?: string): string | undefined {
  if (!body) return body
  const clean = stripEntityRefs(body)
  if (clean.length <= MAX_BODY_CHARS) return clean
  let cut = clean.slice(0, MAX_BODY_CHARS)
  // Don't split a surrogate pair (an emoji on the boundary would render as �).
  const last = cut.charCodeAt(cut.length - 1)
  if (last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1)
  return `${cut}…`
}

function parseStringArray(res: Response, value: unknown, field: string): { ok: boolean; value?: string[] } {
  if (value !== undefined && (!Array.isArray(value) || value.some((v) => typeof v !== 'string'))) {
    sendError(res, 400, 'bad_request', `${field} must be an array of strings`)
    return { ok: false }
  }
  return { ok: true, value: value as string[] | undefined }
}

// GET /api/v1/notifications — feed (newest-last) + unread count.
// B-class: the durable store lives on the primary, so a replica relays via
// the `server.notifications` control action for freshness.
searchMemoryV1Router.get('/notifications', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    if (CLOUD_MODE) {
      // The Mac's feed when it answers this relay; while it does not, what the box has
      // (the Mac's cards from its copy and the box's own), marked `offline`, never a 503
      // (core/notifications/companion-feed.ts). Read only: mark-read and dismiss need the Mac.
      const { companionFeedAnswer } = await import('../../core/notifications/companion-feed.js')
      const { answer, copyAsOf } = await companionFeedAnswer()
      if (copyAsOf !== null) res.setHeader((await import('../../core/replication/kinds/gate.js')).COPY_AS_OF_HEADER, String(copyAsOf))
      res.json({ ...answer, feed: answer.feed.map((n) => ({ ...withoutCallsOf(n), body: sanitizeBody(n.body), detail: sanitizeBody(n.detail), audience: audienceOf(n) })) })
      return
    }
    const { listNotifications } = await import('../../core/notifications/store.js')
    const { feed, unreadCount } = await listNotifications()
    // `detail` capped alongside `body` — same reasoning as the /api twin in
    // routes/notifications.ts (same producers, same UI, same read-time bound).
    res.json({
      feed: feed.map((n) => ({ ...withoutCallsOf(n), body: sanitizeBody(n.body), detail: sanitizeBody(n.detail), audience: audienceOf(n) })),
      unreadCount,
    })
  } catch (err) {
    next(err)
  }
})

// POST /api/v1/notifications/mark-read { ids? } — no ids = mark ALL read.
searchMemoryV1Router.post('/notifications/mark-read', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const ids = parseStringArray(res, (req.body ?? {}).ids, 'ids')
    if (!ids.ok) return
    if (CLOUD_MODE) {
      await relayControlAction(res, 'server.notifications.mark-read', SERVER_RELAY_SID,
        ids.value ? { ids: ids.value } : undefined, 200)
      return
    }
    const { markRead } = await import('../../core/notifications/store.js')
    res.json(await markRead(ids.value))
  } catch (err) {
    next(err)
  }
})

// POST /api/v1/notifications/dismiss { ids?, dedupKeys? } — no filter = ALL.
searchMemoryV1Router.post('/notifications/dismiss', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const body = (req.body ?? {}) as { ids?: unknown; dedupKeys?: unknown }
    const ids = parseStringArray(res, body.ids, 'ids')
    if (!ids.ok) return
    const dedupKeys = parseStringArray(res, body.dedupKeys, 'dedupKeys')
    if (!dedupKeys.ok) return
    if (CLOUD_MODE) {
      await relayControlAction(res, 'server.notifications.dismiss', SERVER_RELAY_SID, {
        ...(ids.value ? { ids: ids.value } : {}),
        ...(dedupKeys.value ? { dedupKeys: dedupKeys.value } : {}),
      }, 200)
      return
    }
    const { dismissNotifications } = await import('../../core/notifications/store.js')
    res.json(await dismissNotifications({ ids: ids.value, dedupKeys: dedupKeys.value }))
  } catch (err) {
    next(err)
  }
})

// ─── Favorites (formalizing paths iOS already calls out-of-contract) ─────────

// GET /api/v1/favorites → { projects, notes }
searchMemoryV1Router.get('/favorites', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    // The web route's read (routes/favorites.ts): on a replica, the Mac's favorites from
    // its prefs copy (the companion answers this only when the Mac did not), never its own config.
    const [{ readFavoritesAsOf }, { COPY_AS_OF_HEADER }] = await Promise.all([
      import('./favorites.js'), import('../../core/replication/kinds/gate.js'),
    ])
    const { favorites, asOf } = await readFavoritesAsOf()
    if (asOf !== null) res.setHeader(COPY_AS_OF_HEADER, String(asOf))
    res.json(favorites)
  } catch (err) {
    next(err)
  }
})

// POST /api/v1/favorites/notes { path } — add a note favorite (idempotent).
searchMemoryV1Router.post('/favorites/notes', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const notePath = (req.body ?? {}).path
    if (typeof notePath !== 'string' || !notePath) {
      sendError(res, 400, 'bad_request', 'path is required')
      return
    }
    // The web route's write: a test run's own copy, else config.yaml (routes/favorites.ts).
    const { editFavorites } = await import('./favorites.js')
    const f = await editFavorites((f) => { if (!f.notes.includes(notePath)) f.notes.push(notePath) })
    res.json({ notes: f.notes })
  } catch (err) {
    next(err)
  }
})

// DELETE /api/v1/favorites/notes { path } (or ?path=) — remove a note favorite.
searchMemoryV1Router.delete('/favorites/notes', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const notePath = (req.body?.path ?? req.query.path) as unknown
    if (typeof notePath !== 'string' || !notePath) {
      sendError(res, 400, 'bad_request', 'path is required')
      return
    }
    const { editFavorites } = await import('./favorites.js')
    const f = await editFavorites((f) => { f.notes = f.notes.filter((p) => p !== notePath) })
    res.json({ notes: f.notes })
  } catch (err) {
    next(err)
  }
})

// ─── Notes utilities (attachment / move / folder) ────────────────────────────
// The v1 notes namespace already exists in api-v1.ts (tree/content CRUD);
// these formalize the internal /api/notes-v2 paths iOS already calls, reusing
// the extracted notes-v2 operation functions (NotesOpError → frozen shape).

// GET /api/v1/notes/attachment?path=[&note=] — attachment bytes (image/PDF/Office).
// `note` is the vault path of the embedding note; it only breaks duplicate-name
// ties (a real vault has the same image filename in many `_attachment/` dirs).
searchMemoryV1Router.get('/notes/attachment', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { readNoteAttachment, NotesOpError, attachmentHeaders } = await import('./notes-v2.js')
    try {
      const { buffer, mime, contentDisposition } = await readNoteAttachment(req.query.path, req.query.note, req.query.exact, req.query.decode)
      res.setHeader('Content-Type', mime)
      res.setHeader('Content-Length', buffer.length)
      res.setHeader('Cache-Control', 'public, max-age=3600')
      res.setHeader('Content-Disposition', contentDisposition)
      for (const [name, value] of Object.entries(attachmentHeaders(mime))) res.setHeader(name, value)
      res.send(buffer)
    } catch (err) {
      if (err instanceof NotesOpError) {
        const code = err.statusCode === 404 ? 'not_found' : err.statusCode === 413 ? 'too_large' : 'bad_request'
        sendError(res, err.statusCode, code, err.message)
        return
      }
      throw err
    }
  } catch (err) {
    next(err)
  }
})

// POST /api/v1/notes/attachment { notePath, data, mediaType } — paste upload.
searchMemoryV1Router.post('/notes/attachment', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { saveNoteAttachment, NotesOpError } = await import('./notes-v2.js')
    const { notePath, data, mediaType } = (req.body ?? {}) as Record<string, unknown>
    try {
      res.json(await saveNoteAttachment(notePath, data, mediaType))
    } catch (err) {
      if (err instanceof NotesOpError) {
        const code = err.statusCode === 413 ? 'too_large' : 'bad_request'
        sendError(res, err.statusCode, code, err.message)
        return
      }
      throw err
    }
  } catch (err) {
    next(err)
  }
})

// POST /api/v1/notes/move { from, to } — rename/move a note or attachment.
searchMemoryV1Router.post('/notes/move', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { moveNote, NotesOpError } = await import('./notes-v2.js')
    const { from, to } = (req.body ?? {}) as Record<string, unknown>
    try {
      // Only the person moves a locked note (core/notes/locked-note-moves.ts).
      res.json(await moveNote(from, to, { person: isPersonInOwnWindow(req) }))
    } catch (err) {
      if (err instanceof NotesOpError) {
        const code = err.code ?? (err.statusCode === 404 ? 'not_found' : err.statusCode === 409 ? 'conflict' : 'bad_request')
        sendError(res, err.statusCode, code, err.message)
        return
      }
      throw err
    }
  } catch (err) {
    next(err)
  }
})

// POST /api/v1/notes/folder { path } — create a vault folder.
searchMemoryV1Router.post('/notes/folder', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { createNotesFolder, NotesOpError } = await import('./notes-v2.js')
    try {
      res.json(await createNotesFolder((req.body ?? {}).path))
    } catch (err) {
      if (err instanceof NotesOpError) {
        sendError(res, err.statusCode, 'bad_request', err.message)
        return
      }
      throw err
    }
  } catch (err) {
    next(err)
  }
})

// Router-level error funnel — keeps unexpected failures in the frozen shape.
searchMemoryV1Router.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  // A host replica's refusal of a store it only holds a copy of, or a host link that
  // failed: the app's error handler answers it 503 (needs_leader with its why, or
  // host_reconnecting), never a 500 card (middleware/link-failure-answer.ts).
  if (handsToAppErrorHandler(err) && !res.headersSent) { _next(err); return }
  logRouteError(err, 'api-v1 search/memory route error', res)
  if (res.headersSent) {
    res.end()
    return
  }
  sendError(res, 500, 'internal', 'Internal server error')
})
