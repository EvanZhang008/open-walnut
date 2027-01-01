/**
 * Search route — full-text + semantic search across tasks and memory.
 */

import { Router, type Request, type Response, type NextFunction } from 'express'
import { log } from '../../logging/index.js'
import { search, type SearchResult } from '../../core/search.js'
import { SEARCH_TYPES, type SearchType } from '../../core/search-types.js'
import { prewarmAgentSearchChild } from '../../core/task-search-agent.js'
import { listTasksByIds } from '../../core/task-manager.js'
import { sessionRefTag, taskRefTag } from '../../utils/entity-refs.js'
import { parseThreadScope } from '../../core/search/thread-docs.js'

const SLIM_SUMMARY_CHARS = 120


/**
 * Slim result row for agent/CLI callers (?slim=1): one short line per hit
 * instead of a 3KB+ snippet, mirroring /api/tasks?slim=1. Exists because
 * agents were `head -c` truncating the verbose payload mid-JSON and losing
 * results — search is a broad-and-fast list surface; callers open the full
 * record next. The Personal AI prompt (sessions/profiles.ts) points every Personal AI
 * session at this mode; the web UI stays on the verbose default.
 */
interface SlimSearchResult {
  type: SearchResult['type']
  id: string
  title: string
  summary: string
  /** Lifecycle of the task (for a session row: of the task that OWNS the
   * transcript). Both lanes carry it so a caller can prefer the active,
   * recently-touched task over an old finished one on the same topic. */
  phase?: string
  /** `updated_at` as YYYY-MM-DD. */
  updated?: string
  project?: string
  ref?: string
  /** True when this row was injected as a child of a matching parent task,
   * not a direct hit — carried through so agents don't cite it as a match. */
  isAutoExpanded?: boolean
  /** A thread row: the request it found (its node is `id`). */
  thread?: SearchResult['thread']
}

function oneLineSummary(snippet: string): string {
  const flat = snippet.replace(/\s+/g, ' ').trim()
  if (flat.length <= SLIM_SUMMARY_CHARS) return flat
  // Slice by code point, not code unit — a UTF-16 slice can split a surrogate
  // pair (emoji), and the resulting lone surrogate makes jq reject the WHOLE
  // response, which is exactly the failure mode slim=1 exists to prevent.
  return [...flat].slice(0, SLIM_SUMMARY_CHARS).join('') + '…'
}

async function toSlimResults(results: SearchResult[]): Promise<SlimSearchResult[]> {
  // Batch-resolve phase/project for task hits AND session hits via their
  // owning task (score/snippet come from the search index, which
  // deliberately doesn't carry task lifecycle fields). Enrichment is
  // best-effort: if the task DB is unavailable, degrade to rows without
  // phase/project rather than turning already-computed search results into
  // a 500 (the verbose path never touches the task DB).
  const taskIds = [...new Set(
    results.filter((r) => r.type !== 'memory' && r.taskId).map((r) => r.taskId!),
  )]
  let tasksById = new Map<string, Awaited<ReturnType<typeof listTasksByIds>>[number]>()
  try {
    tasksById = new Map((await listTasksByIds(taskIds)).map((task) => [task.id, task]))
  } catch (err) {
    log.web.warn('slim search: task enrichment failed — returning rows without phase/project', {
      error: err instanceof Error ? err.message : String(err),
    })
  }

  return results.map((r) => {
    const base: SlimSearchResult = {
      type: r.type,
      // Task/session rows carry their entity id; memory rows carry the file
      // path (absolute — the Personal AI Reads it directly; same as verbose mode).
      id: r.taskId ?? r.sessionId ?? r.path ?? '',
      title: r.title,
      summary: oneLineSummary(r.snippet),
    }
    if (r.isAutoExpanded) base.isAutoExpanded = true
    if (r.type === 'thread' && r.thread) base.thread = r.thread
    const task = r.type !== 'memory' && r.taskId ? tasksById.get(r.taskId) : undefined
    if (task) {
      base.phase = task.phase
      base.updated = task.updated_at.slice(0, 10)
      if (task.project) base.project = task.project
    }
    if (r.type === 'task' && r.taskId) {
      // ref is emitted even when enrichment missed (task deleted mid-flight
      // or DB down) — the pill still renders from id + title.
      base.ref = taskRefTag(r.taskId, r.title)
    } else if (r.type === 'session' && r.sessionId) {
      base.ref = sessionRefTag(r.sessionId, r.title)
    }
    return base
  })
}

export const searchRouter = Router()

/** Semantic wait for slim (machine) callers, and the most any caller may ask
 *  for with ?semanticWaitMs=. */
export const MACHINE_SEMANTIC_WAIT_MS = 2000
export const MAX_SEMANTIC_WAIT_MS = 5000

/**
 * How long this request's semantic lane may wait for the query embedding.
 * Machine callers (slim=1: the AI search child, agents, the CLI) spend seconds
 * per call anyway, so they wait: the semantic lane is what finds a paraphrase
 * or a misspelled word, and at the list's 150ms it lost to the embed model on
 * most queries. `undefined` keeps the library default.
 */
export function semanticDeadlineFor(slim: boolean, raw: unknown): number | undefined {
  const asked = typeof raw === 'string' && raw !== '' ? Number(raw) : NaN
  if (Number.isFinite(asked)) return Math.max(0, Math.min(MAX_SEMANTIC_WAIT_MS, Math.round(asked)))
  return slim ? MACHINE_SEMANTIC_WAIT_MS : undefined
}

// GET /api/search?q=...&types=task,memory&limit=20&slim=1&semanticWaitMs=2000&within=<node>,<node>/<thread>
// `within` limits thread rows to one Threads view's scope (core/search/thread-docs.ts parseThreadScope).
searchRouter.get('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    // A replica whose copy leaves notes, memory or skills out (search-kept.ts): the companion's
    // console asks the Mac while it answers, and an answer here says what it leaves out.
    // Notes, memory and skills ride the `memory` lane: a search of tasks or sessions alone leaves nothing out.
    const typesAsked = req.query.types ?? req.query.type
    const files = typeof typesAsked !== 'string' || !typesAsked || typesAsked.split(',').includes('memory')
    // Threads live in the leader's thread index alone (core/search/thread-search-index.ts): a
    // replica's copy never holds them.
    const kept = await import('../../replica/search-kept.js')
    const threads = typeof typesAsked === 'string' && typesAsked.split(',').includes('thread')
    const followerThreads = threads && (await import('../../core/server-role.js')).isFollower()
    const filesLeftOut = files && await kept.searchLeavesOut()
    // What an answer here leaves out, named for what it is (threads, or notes, memory and skills).
    const partial = followerThreads ? kept.THREADS_NOT_HERE : filesLeftOut ? kept.PARTIAL_RESULTS : null
    if (partial && (await import('../../core/server-role.js')).followerKind() === 'companion') {
      const { forwardUnkept } = await import('../../core/companion-forward.js')
      forwardUnkept(req, res, () => { void searchHere(req, res, next, partial) })
      return
    }
    // The leader's thread index embeds in the background: until it is done, say finding by meaning lags.
    await searchHere(req, res, next, partial ?? (threads ? await threadsMeaningPending() : null))
  } catch (err) {
    next(err)
  }
})

type PartialNote = Readonly<{ why: string; message: string }>

/** The leader with the switch on, and some thread document still without its vectors. */
async function threadsMeaningPending(): Promise<PartialNote | null> {
  const [{ threadsSearchOn }, { threadsByMeaningReady }, kept] = await Promise.all([
    import('../../core/search/threads-search-switch.js'),
    import('../../core/search/thread-index.js'),
    import('../../replica/search-kept.js'),
  ])
  return (await threadsSearchOn()) && !threadsByMeaningReady() ? kept.THREADS_MEANING_PENDING : null
}

async function searchHere(req: Request, res: Response, next: NextFunction, partial: PartialNote | null): Promise<void> {
  // The search box drops the request it typed past (web/src/hooks/useTaskSearch.ts aborts it): its
  // lanes not yet asked are not asked, and its reads still queued for the index's search worker leave
  // the queue, so the request being typed now does not wait behind them.
  const dropped = new AbortController()
  res.on('close', () => { if (!res.writableFinished) dropped.abort() })
  // Gone already, while the route awaited what came before this (its imports, the thread switch).
  if (res.destroyed && !res.writableFinished) dropped.abort()
  try {
    const q = (req.query.q as string) ?? ''
    // `type` (singular) is accepted as an alias: if it were ignored, a caller
    // who guesses that param name would get the default lanes with no signal
    // that anything is wrong.
    const typesParam = (req.query.types ?? req.query.type) as string | undefined
    let types: SearchType[] | undefined
    if (typesParam) {
      // Validate against the allowlist — the raw param feeds a metric label in
      // search(), and unvalidated values would mint unbounded metric series
      // (the registry caps at 500 process-wide, then drops ALL new series).
      const requested = typesParam.split(',')
      const invalid = requested.filter((t) => !SEARCH_TYPES.includes(t as SearchType))
      if (invalid.length > 0) {
        res.status(400).json({ error: `invalid types: ${invalid.join(', ')} (valid: ${SEARCH_TYPES.join(', ')})` })
        return
      }
      types = [...new Set(requested)] as SearchType[]
    }
    // One agent's Threads view asks for its own threads alone (additive: absent, every thread).
    const within = parseThreadScope(req.query.within)
    if (within && 'error' in within) {
      res.status(400).json({ error: within.error })
      return
    }
    const limit = req.query.limit ? parseInt(req.query.limit as string, 10) : undefined
    const slim = req.query.slim === '1'
    const semanticDeadlineMs = semanticDeadlineFor(slim, req.query.semanticWaitMs)

    // A verbose search = the human search box (agents/CLI use slim=1); it
    // fires ~500ms before the AI lane's debounce, so pre-boot that lane's
    // CLI child now — by the time the agent query lands, boot is done.
    if (!slim) prewarmAgentSearchChild()

    let recallCut = false
    const results = await search(q, {
      types, limit, semanticDeadlineMs, onThreadsPartial: () => { recallCut = true }, signal: dropped.signal,
      ...(within ? { threadsWithin: within.items } : {}),
    })
    // A cut recall is news of this answer alone: it wins over "not indexed by meaning yet", never
    // over a note that this server holds no threads at all.
    const kept = await import('../../replica/search-kept.js')
    const note = recallCut && (!partial || partial === kept.THREADS_MEANING_PENDING) ? kept.THREADS_MEANING_PARTIAL : partial
    // The whole search is one link or its id (`CR-1042`, a pull request's URL): which task made it, by
    // record; the rows below are texts that mention it.
    const [{ linksForSearch }, { readerOf }] = await Promise.all([import('../../core/link-tags-apply.js'), import('./thread-kept-gate.js')])
    res.json({ ...(await linksForSearch(q, await readerOf(req))), results: slim ? await toSlimResults(results) : results, ...(note ? { partial: { ...note } } : {}) })
  } catch (err) {
    // Nobody waits for it: nothing to answer.
    if (dropped.signal.aborted) return
    next(err)
  }
}
