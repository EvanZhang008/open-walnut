/**
 * Core read ops + memory/notes + the `api` passthrough.
 *
 * search / project_list / session_list / walnut_status are ported
 * byte-compatible from the original hand-written MCP tools. The rest are the
 * first curated additions (the workflows the walnut skill previously
 * taught via raw curl): session transcript, global/user memory read+write,
 * notes read/write/search.
 *
 * `api` is the capability floor (docs/plan/unified-cli-mcp.md): any /api/...
 * endpoint not yet promoted to a named op stays reachable, so the unified
 * surface NEVER has less capability than the server.
 */

import { HIDDEN_NOTE_AGENT_TEXT, LOCKED_NOTE_AGENT_TEXT } from '../core/notes/locked-note.js'
import { withOutcome } from './outcome.js'
import { z } from 'zod'
import { sessionHandle } from '../core/peers/walnut-message-tag.js'
import { defineOp } from './registry.js'
import { hisRowsOwn } from './task-history-shape.js'
import { withTaskRouting } from './task-routing-rows.js'
import { DOC_ANSWER_MAX_CHARS, DOC_PART_INPUT, askedPart, clipText, pageOf, pageOnce, pagedResult } from './doc-page.js'
import { cutTextPath, type AnswerFit } from './answer.js'
import { agentReadsFramed, frameApiAnswer } from './outside-api-routes.js'
import { memoryAcrossText, memoryDocName, type MemoryTexts } from '../lib/memory-doc-name.js'
import { OwnRefusalError, SHORTENED_TEXT_CODE, badInput } from './own-refusal.js'
import { askLean, fitThreadsPage } from './threads-page.js'

/** How long an agent's search waits for the meaning lane's query embedding. */
export const SEARCH_SEMANTIC_WAIT_MS = 2500

// ── Reads (ported from the original MCP tools) ──────────────────────────────

const SEARCH_TYPES = ['task', 'memory', 'session', 'thread'] as const

defineOp({
  name: 'search',
  title: 'Search Walnut',
  description:
    'Global search across the user\'s tasks, memory, AND session transcripts (string + semantic ' +
    'legs; sessions are searched by default). Session transcripts are the ground truth for "who ' +
    'did X / which task changed Y" questions — task titles and summaries routinely under-describe ' +
    'the actual work. Also use this to find the task that owns a piece of work before you hand it on or create one: it covers open and ' +
    'finished tasks and matches meaning across languages. Search two or three ways (the asker\'s own words, a short restatement, the ' +
    'other language), then judge the candidates: each task row carries its phase, `deliverable`, `first_request` and `latest` report. ' +
    'Who made a review, pull request or commit: search its URL or id alone (CR-1042, app#57); `links` names the task whose session made it (made_by; null or [] is no record, not nobody) and those that only hold it (linked_on); results only mention it.',
  input: {
    q: z.string().min(1).describe('Search query'),
    types: z.union([z.string(), z.array(z.enum(SEARCH_TYPES)).min(1).max(SEARCH_TYPES.length)]).optional()
      .describe('Which of task, memory, session, thread: a list, or a comma-separated string (default: task, memory and session; thread rows, one per request of a thread, only when asked)'),
    limit: z.number().int().min(1).max(100).optional().describe('Max results (default 20)'),
  },
  // 2026-11-21: 6.3% of 631 calls failed on their arguments, most of them `query` for `q`.
  retiredInput: ['query'],
  renamedInput: [{ from: 'query', to: 'q', max: 2_000 }],
  // An agent is not typing: give the meaning lane time for the query's embedding (the library's
  // default is sized for a search box), so a query in one language still finds a task titled in another.
  handler: async ({ q, types, limit }, call) => {
    const lanes = Array.isArray(types) ? types.join(',') : types
    const query = new URLSearchParams({
      q: String(q),
      ...(typeof lanes === 'string' && lanes ? { types: lanes } : {}),
      ...(typeof limit === 'number' ? { limit: String(limit) } : {}),
      semanticWaitMs: String(SEARCH_SEMANTIC_WAIT_MS),
    })
    return withTaskRouting(await call('GET', `/search?${query.toString()}`), call)
  },
  // Cold embedding model + three semantic legs measured >10s; the default
  // 10s timeout made "search is broken" out of "search is warming up".
  timeoutMs: 30_000,
  // Rows an agent judges candidates by: short lines, and room for the routing lines of the first task rows.
  answer: { kind: 'content', max: 12_000, shape: ({ result }) => searchRows(result) },
  tags: { readonly: true, remote: 'allow' },
})

/** The longest snippet or routing line a search row carries for an agent. */
const SEARCH_LINE_MAX = 110
const short = (v: unknown): unknown => typeof v === 'string' ? clipText(v, SEARCH_LINE_MAX) : v

/**
 * search's rows for an agent: what it judges a candidate by, each line short. The score and the
 * sort keys stay with the web UI. 2026-11-21: p95 9,200 characters.
 */
export function searchRows(result: unknown): unknown {
  const b = result as { results?: unknown } | null
  if (!b || typeof b !== 'object' || !Array.isArray(b.results)) return result
  const keep = ['type', 'title', 'taskId', 'sessionId', 'parentTaskId', 'path', 'phase', 'thread']
  const lines = ['snippet', 'deliverable', 'first_request', 'latest']
  return {
    ...(b as Record<string, unknown>),
    results: (b.results as Array<Record<string, unknown>>).map((r) => {
      if (!r || typeof r !== 'object') return r
      const row: Record<string, unknown> = {}
      for (const k of keep) if (r[k] !== undefined && r[k] !== null && r[k] !== '') row[k] = r[k]
      for (const k of lines) if (typeof r[k] === 'string' && r[k]) row[k] = short(r[k])
      if (r.isAutoExpanded === true) row.isAutoExpanded = true
      return row
    }),
  }
}

defineOp({
  name: 'project_list',
  title: 'List Walnut projects',
  description:
    'The user\'s projects, compact by default: each row is the name, its task counts (todo, active, done) ' +
    'and its lead (the VP who owns it, when it has one), plus the Inbox counts. For the details (source, ' +
    'order, settings such as default_cwd/default_host, the project summary) pass {"name":"<project>"} for ' +
    'one project, or {"detail":true} for every project in full (large). ' +
    'Tasks group by project, then by folder inside a project. Every task has a project: one created ' +
    'without a project goes to the Inbox, a project of its own (local, never synced, never deleted).',
  input: {
    name: z.string().min(1).optional().describe('One project in full, by name (case-insensitive); "Inbox" for the Inbox counts'),
    detail: z.boolean().optional().describe('Every project in full: source, order, favorite, settings and summary (large)'),
  },
  handler: async (args, call) => {
    const body = await call('GET', '/projects')
    // The services projects sync to, with who reads each: one small list, never fatal.
    const services = await call('GET', '/integrations').catch(() => undefined)
    return projectListResult(body, args, services)
  },
  tags: { readonly: true, remote: 'allow' },
})

/** One sync service as agents read it: what it is and who can see what Walnut sends there. */
export interface ServiceLine { id: string; name: string; description?: string; audience?: 'self' | 'shared' }

/** The sync services in an /integrations answer (older servers send no `syncsTasks`). */
export function syncServices(integrations: unknown): ServiceLine[] {
  if (!Array.isArray(integrations)) return []
  return (integrations as Array<Record<string, unknown>>)
    .filter((i) => typeof i.id === 'string' && i.syncsTasks !== false)
    .map((i) => ({
      id: String(i.id), name: String(i.name ?? i.id),
      ...(typeof i.description === 'string' ? { description: i.description } : {}),
      audience: i.audience === 'self' ? 'self' : 'shared',
    }))
}

defineOp({
  name: 'project_create',
  title: 'Create a Walnut project',
  description:
    'Create a project and choose where its tasks sync: "local" (default: never sent anywhere) or one ' +
    'sync service by id. project_list lists the services, each with its description and audience ' +
    '("self" = only the user can see it, "shared" = other people can). A shared service is the user\'s ' +
    'decision: pass user_words quoting their ask; a project for anything private stays local. Creating an existing ' +
    'name changes nothing and answers with its service; a project\'s service cannot be changed later.',
  input: {
    name: z.string().min(1).describe('Project name'),
    source: z.string().min(1).optional().describe('"local" (default) or a sync service id from project_list'),
    user_words: z.string().optional().describe('For a service other people can see (audience "shared"): what the user said asking for this project there, quoted'),
  },
  handler: async (args, call) => {
    const source = typeof args.source === 'string' ? args.source : 'local'
    const created = await call('POST', '/projects', {
      name: args.name, source, ...(typeof args.user_words === 'string' ? { user_words: args.user_words } : {}),
    }) as Record<string, unknown>
    const services = syncServices(await call('GET', '/integrations').catch(() => undefined))
    const kept = typeof created?.source === 'string' ? created.source : source
    const svc = services.find((s) => s.id === kept)
    const where = kept === 'local' || !svc
      ? 'Its tasks stay in Walnut and are never sent to another service.'
      : `Its tasks sync to ${svc.name} (${svc.audience === 'self' ? 'only the user can see it' : 'other people can see it'}).`
    return withOutcome(created ?? {}, `${created?.created === false ? 'Project already exists' : 'Project created'}: ${String(args.name)}. ${where}`,
      'File tasks into it with task_create {"project":"<name>"}; a task about a private matter takes local:true wherever it goes.')
  },
  tags: { readonly: false, remote: 'allow', primaryOnly: true },
})

/**
 * project_list's shape. The route returns every row in full (the web and iOS read it that
 * way); a full list ran to ~40,000 characters on a real board, over an agent's tool-result
 * limit, so the op answers compact unless asked (2026-10-27).
 */
export function projectListResult(body: unknown, args: Record<string, unknown>, integrations?: unknown): unknown {
  const b = (body ?? {}) as { projects?: unknown; inbox?: unknown }
  const services = syncServices(integrations)
  const rows = (Array.isArray(b.projects) ? b.projects : []) as Array<Record<string, unknown>>
  if (args.detail === true && typeof args.name !== 'string') return body
  if (typeof args.name === 'string') {
    const want = args.name.trim().toLowerCase()
    if (want === 'inbox') return { inbox: b.inbox }
    const row = rows.find((r) => typeof r.name === 'string' && r.name.trim().toLowerCase() === want)
    if (row) return { project: row }
    return {
      project: null,
      error: `No project named "${args.name}". Projects: ${rows.map((r) => String(r.name)).join(', ')}`,
    }
  }
  return {
    projects: rows.map((r) => ({
      name: r.name,
      counts: r.counts,
      ...(r.lead ? { lead: r.lead } : {}),
      ...(r.favorite === true ? { favorite: true } : {}),
      // Where its tasks go, so an agent filing work sees a project that syncs to a service.
      ...(typeof r.source === 'string' && r.source !== 'local' ? { syncs_to: r.source } : {}),
    })),
    inbox: b.inbox,
    ...(services.length ? { services } : {}),
    detail: 'Compact rows. syncs_to names the service a project\'s tasks sync to (none = local); services says what each is and who can see it. {"name":"<project>"} returns one project in full (source, settings, summary); {"detail":true} returns every project in full.',
  }
}

/**
 * Add the printed `Title [8hex]` handle to one session row, when it has an id.
 *
 * The name half is the SESSION title (`ProjectedSession.title` — the session
 * record's own title, NOT the owning task's `task_title`), because that is the
 * field `session_send`'s title-substring rung matches against. A row with no
 * session title falls back to the task's: it still reads as a name, and it still
 * routes, since resolution keys on the `[8hex]` id.
 */
function withHandle(row: Record<string, unknown>): Record<string, unknown> {
  const own = typeof row.title === 'string' ? row.title.trim() : ''
  const name = own || (typeof row.task_title === 'string' ? row.task_title : '')
  const handle = sessionHandle(name, typeof row.id === 'string' ? row.id : '')
  return handle ? { ...row, handle } : row
}

/** A row's string field, '' when absent. */
function rowStr(row: Record<string, unknown> | null, key: string): string {
  const v = row?.[key]
  return typeof v === 'string' ? v : ''
}

/** How near a row is to the caller: 0 same folder, 1 same project, 2 elsewhere. */
function nearnessRank(row: Record<string, unknown>, you: Record<string, unknown>): number {
  const youGroup = rowStr(you, 'group_id')
  if (youGroup && rowStr(row, 'group_id') === youGroup) return 0
  if (rowStr(row, 'project').toLowerCase() === rowStr(you, 'project').toLowerCase()) return 1
  return 2
}

defineOp({
  name: 'session_list',
  deprecated: 'Use task_list; add scope to find nearby work.',
  title: 'List Walnut coding sessions',
  description:
    'The user\'s tracked AI coding sessions (id, handle, title, owning task, folder, host, ' +
    'process_status, model, message_count). Read-only — use it to see what else is running before ' +
    'starting work, and to find the session you should talk to with session_send. Pass a `scope` to ' +
    'narrow it to the sessions near you; the result\'s `you` row says where Walnut thinks you stand.',
  input: {
    status: z.enum(['running', 'idle', 'stopped', 'error']).optional().describe('Filter by process status'),
    scope: z.enum(['folder', 'project', 'all']).optional().describe(
      'How far to look: folder = sessions whose task sits in the same folder as yours, project = same '
      + 'project, all (default). Start with folder when looking for the session you should talk to.'),
  },
  bind: { method: 'GET', path: '/sessions' },
  mapResult: ({ body }) => {
    const b = (body ?? {}) as Record<string, unknown>
    const rows = Array.isArray(b.sessions) ? b.sessions : []
    const running = rows.filter((s) => (s as { process_status?: unknown }).process_status === 'running').length
    // `handle` is derived HERE, not in the projection: the /sessions row shape
    // is a frozen contract the phone also reads, and this is the only surface
    // whose reader pastes a row straight back into session_send's `to`.
    let sessions = rows.map((s) => withHandle(s as Record<string, unknown>))
    // The server tells the caller where it stands; that also orders the answer.
    const you = b.you && typeof b.you === 'object' ? withHandle(b.you as Record<string, unknown>) : null
    if (you) {
      // Nearest first even on scope=all: the session worth talking to is almost
      // always in the same folder, and a reader that stops at the first rows
      // should be reading those. Array.sort is stable, so recency order survives
      // inside each ring.
      sessions = sessions
        .map((row, i) => ({ row, i, rank: nearnessRank(row, you) }))
        .sort((x, y) => x.rank - y.rank || x.i - y.i)
        .map((e) => e.row)
    }
    const scope = rowStr(b, 'scope') || 'all'
    const place = you
      ? `You are ${rowStr(you, 'handle') || 'this session'}, in `
        + `${rowStr(you, 'project') ? `project ${rowStr(you, 'project')}` : 'the Inbox'}`
        + `${rowStr(you, 'group_label') ? `, folder ${rowStr(you, 'group_label')}` : ''}. `
      : ''
    const ring = scope === 'folder' ? 'This is your folder only. '
      : scope === 'project' ? 'This is your project only. '
        : ''
    const widen = scope === 'folder' ? 'Nothing here? Widen the ring: scope="project", then scope="all". '
      : scope === 'project' ? 'Nothing here? Widen the ring: scope="all". '
        : you ? 'Narrow to the sessions beside you with scope="folder". ' : ''
    return {
      ...b,
      sessions,
      ...(you ? { you } : {}),
      // Reads change nothing, but this is where the task/session distinction is
      // easiest to teach: these rows are the things actually doing work.
      outcome: `${place}${ring}${rows.length} session(s) listed, ${running} of them working right now. `
        + 'A session is a live process doing work; its task row is just the record it hangs on.'
        + (you ? ' Nearest rows first: same folder, then same project.' : ''),
      next: 'Talk to one with session_send (never yourself): a row\'s `handle` pastes straight into `to`. '
        + `${widen}`
        + 'Or start one for a task with session_start.',
    }
  },
  tags: { readonly: true, remote: 'allow' },
})

defineOp({
  name: 'walnut_status',
  title: 'Walnut server status',
  description:
    'Server health and identity: mode (LIVE primary vs REPLICA cloud companion), version, ' +
    'server time, last sync time. Call this first if another tool reports a connection problem.',
  input: {},
  bind: { method: 'GET', path: '/status' },
  tags: { readonly: true, remote: 'allow' },
})

// ── Curated additions: sessions ──────────────────────────────────────────────

defineOp({
  name: 'session_transcript',
  deprecated: 'Use task_history with a task id.',
  title: 'Read a session transcript',
  description:
    'Slim transcript tail of one coding session (what the user sees in the session panel). ' +
    'Pass fresh=true to force a live re-read on the primary box instead of the last export. ' +
    'Use session_list first to find the session id.',
  input: {
    id: z.string().min(1).describe('Session id'),
    fresh: z.boolean().optional().describe('Force a live transcript read (primary box only)'),
  },
  handler: async (args, call) => {
    const { id, fresh } = args
    const t = await call('GET', `/sessions/${encodeURIComponent(String(id))}/transcript${fresh ? '?fresh=1' : ''}`) as Record<string, unknown> | undefined
    // Each row read sentBy "person" holds only his words (task-history-shape.ts hisRowsOwn).
    return t && Array.isArray(t.messages) ? { ...t, messages: hisRowsOwn(t.messages as Array<Record<string, unknown>>) } : t
  },
  tags: { readonly: true, remote: 'allow' },
})

// ── Curated additions: memory ────────────────────────────────────────────────

// Read by its file name too (memory-doc-name.ts); any other file is refused and told the tool that reads it.
const MEMORY_DOC_READ = z.preprocess(memoryDocName, z.enum(['global', 'user']).optional())
  .describe('"user" = memory/USER.md, "global" = memory/MEMORY.md; left out, both. No other file: a vault note is note_read, your own memory folder agent_memory_read')

defineOp({
  name: 'memory_read',
  title: 'Read Walnut memory (MEMORY.md / USER.md)',
  description:
    'Read one of the user\'s standing memory documents: "global" = MEMORY.md (project/world ' +
    'knowledge index), "user" = USER.md (who the user is). Returns { memory: { content, contentHash, ' +
    'updatedAt, ... } }: the text is memory.content, not a top-level field. To change a few lines, ' +
    'pass memory_write edits instead of rewriting the file from a script. A long one comes in pages (`page` says how to read on). ' +
    'With no doc, both as one text; with q, only the lines that hold those words.',
  input: {
    doc: MEMORY_DOC_READ,
    q: z.string().trim().min(1).max(200).optional().describe('Only the lines that hold all these words, any case. Past work and notes: search'),
    ...DOC_PART_INPUT,
  },
  // 2026-12-23: `{"path":"memory/USER.md"}` and `{"file":"USER.md"}`, 19 of 53 calls in a day.
  renamedInput: [{ from: 'path', to: 'doc' }, { from: 'file', to: 'doc' }],
  handler: async (args, call, caller) => {
    const read = acrossMemory(args) ? await memoryAcross(args, call) : memoryReadResult(await call('GET', `/memory/${String(args.doc)}`), args)
    // Asked for a part: every caller gets that part (the route ignores offset and section).
    return askedPart(args) ? memoryPage(read, args, caller?.answer) : read
  },
  // A memory document is read to work from: pages up to the document cap (doc-page.ts).
  answer: {
    kind: 'content', max: DOC_ANSWER_MAX_CHARS,
    shape: ({ result, args, max, surface }) => memoryPage(result, args, { max, surface }),
  },
  tags: { readonly: true, remote: 'allow' },
})

/** A read that is not one whole document: both, or the lines that hold words. */
const acrossMemory = (args: Record<string, unknown>): boolean => !args.doc || typeof args.q === 'string'

/** One page of a memory read. A text put together from the documents took its `section` from each already (memoryAcross). */
function memoryPage(result: unknown, args: Record<string, unknown>, fit?: AnswerFit): unknown {
  const across = acrossMemory(args)
  const again = (more: Record<string, unknown>) =>
    `memory_read ${JSON.stringify({ doc: args.doc, q: args.q, ...(across ? { section: args.section } : {}), ...more })}`
  return pageOnce(result, () => pagedResult(result, 'memory.content', across ? { ...args, section: undefined } : args, again, { changeWith: 'memory_write edits', fit }))
}

/**
 * memory_read with no `doc`, or for words: both documents (or the one named) as one text. The op has
 * only these two, so a caller that did not say which is answered, not refused (2026-12-24: `{}`, and
 * `{"q":"discard"}`, also sent on 2026-11-27). The text is no file: it carries no contentHash, and a
 * note that keeps it from being written back (memory-doc-name.ts).
 */
async function memoryAcross(args: Record<string, unknown>, call: (method: 'GET', path: string) => Promise<unknown>): Promise<unknown> {
  const q = typeof args.q === 'string' ? args.q : undefined
  let missing: unknown
  const docs: MemoryTexts = {}
  await Promise.all((args.doc ? [args.doc as 'user' | 'global'] : ['user', 'global'] as const).map(async (doc) => {
    try {
      const text = ((await call('GET', `/memory/${doc}`)) as { memory?: { content?: unknown } } | undefined)?.memory?.content
      if (typeof text === 'string') docs[doc] = text
    } catch (err) {
      // A document never written: the other one still answers.
      if ((err as { status?: unknown })?.status !== 404) throw err
      missing = err
    }
  }))
  if (docs.user === undefined && docs.global === undefined && missing) throw missing
  const files = (['user', 'global'] as const).filter((doc) => docs[doc] !== undefined).map((doc) => memoryFileName({ doc })).join(' and ')
  let from = docs
  if (typeof args.section === 'string') {
    const section = args.section
    from = {}
    for (const doc of ['user', 'global'] as const) {
      const part = docs[doc] === undefined ? undefined : pageOf(docs[doc], { section, max: Infinity })
      if (part && !('error' in part)) from[doc] = part.text
    }
    // In neither: the page's own answer names the sections there are.
    if (from.user === undefined && from.global === undefined) {
      return pagedResult({ memory: { path: files, content: memoryAcrossText(docs).content } }, 'memory.content', { section }, () => 'memory_read')
    }
  }
  const { content, lines } = memoryAcrossText(from, q)
  const memory = { path: files, content }
  if (q === undefined) {
    return withOutcome({ memory }, `${files}. The text is memory.content.`,
      'One whole file: memory_read {"doc":"user"} or {"doc":"global"}. To change a few lines: memory_write with its doc and edits.')
  }
  return withOutcome({ memory }, `${lines === 1 ? '1 line' : `${lines} lines`} of ${files} with "${q}".`,
    `Only these files are read here. Past work, tasks and notes: search ${JSON.stringify({ q })}.`)
}

defineOp({
  name: 'memory_write',
  title: 'Write Walnut memory (MEMORY.md / USER.md)',
  description:
    'Change a memory document ("global" = MEMORY.md, "user" = USER.md). To change a few lines, pass ' +
    '`edits` (exact-string [{old,new}], each old once, all or none; an old that is not there refuses ' +
    'the whole save and writes nothing): no read and no script needed. `content` instead replaces the ' +
    'WHOLE file (memory_read it first, its text is memory.content). Pass `expectedHash` (memory.contentHash ' +
    'from memory_read) to refuse the save when the file changed since. The answer says whether the file ' +
    'changed (`changed`, `size`): a save is done only when that answer says so. Every session reads only ' +
    'the first 4000 characters of USER.md: a save past that is kept, and answers with a `warning` naming ' +
    'what is left out; trim it then. A save that rewords two or more lines says so (`note`): each reworded line reaches ' +
    'every live session again, so pass `wording_only` when no rule changed, and make room by deleting an obsolete line rather than shortening many.',
  input: {
    // Never by file name: a whole-file write to the wrong MEMORY.md would replace the user's (memory-doc-name.ts).
    doc: z.enum(['global', 'user']).describe('Which memory document'),
    content: z.string().optional().describe('The complete new document (whole-file replace); or pass edits'),
    edits: z.array(z.object({ old: z.string().min(1), new: z.string() })).min(1).max(40).optional()
      .describe('Exact-string edits on the stored document, applied in order'),
    expectedHash: z.string().optional().describe('memory.contentHash from memory_read: the save is refused if the file changed'),
    wording_only: z.boolean().optional()
      .describe('USER.md: the save changes no rule, only its words. Running sessions are not told its reworded lines (the answer lists them); a line added or removed is told all the same'),
  },
  handler: async (args, call) => {
    const doc = args.doc === 'global' ? 'global' : 'user'
    const expectedHash = typeof args.expectedHash === 'string' && args.expectedHash ? args.expectedHash : undefined
    // Checked here too: an older server or companion drops expectedHash and would overwrite.
    if (expectedHash) {
      const current = (await call('GET', `/memory/${doc}`)) as { memory?: { contentHash?: unknown } } | undefined
      const hash = current?.memory?.contentHash
      if (hash !== expectedHash) {
        throw new OwnRefusalError('conflict', `${memoryFileName(args)} changed since you read it (expectedHash ${expectedHash}, `
          + `current ${String(hash)}), so nothing was written: memory_read it again and redo the change`, { status: 409 })
      }
    }
    const body = await call('PUT', `/memory/${doc}`, {
      ...(args.content !== undefined ? { content: args.content } : {}),
      ...(args.edits !== undefined ? { edits: args.edits } : {}),
      ...(expectedHash ? { expectedHash } : {}),
      ...(args.wording_only === true ? { wording_only: true } : {}),
    })
    return memoryWriteResult(body, args)
  },
  answer: { kind: 'receipt', whole: 'memory_read {"doc":"<doc>"}', partial: { content: 'memory_write {"doc":"<doc>","edits":[{"old":"<exact text>","new":"<its replacement>"}]}' } },
  tags: { readonly: false, remote: 'allow' },
})


function memoryFileName(args: Record<string, unknown>): string {
  return args.doc === 'global' ? 'MEMORY.md' : 'USER.md'
}

/** memory_read's answer, saying where the text is (2026-11-06: a script read a top-level `content`, found none, and never wrote). */
function memoryReadResult(body: unknown, args: Record<string, unknown>): unknown {
  if (!body || typeof body !== 'object') return body
  const b = body as Record<string, unknown>
  const memory = b.memory as { content?: unknown; contentHash?: unknown; updatedAt?: unknown } | undefined
  if (!memory || typeof memory.content !== 'string' || typeof b.outcome === 'string') return body
  const file = memoryFileName(args)
  return withOutcome(
    b,
    `${file}: ${memory.content.length} characters, saved ${String(memory.updatedAt ?? 'at an unknown time')}. Its text is memory.content.`,
    `To change a few lines: memory_write {"doc":"${String(args.doc)}","edits":[{"old":"<exact text>","new":"<new text>"}]}.`,
  )
}

/** memory_write's answer: what the file holds now, and plainly when the save changed nothing. */
function memoryWriteResult(body: unknown, args: Record<string, unknown>): unknown {
  if (!body || typeof body !== 'object') return body
  const b = body as Record<string, unknown>
  const file = memoryFileName(args)
  if (b.changed === false) {
    return withOutcome(
      b,
      `Nothing changed: ${file} already held exactly this text.`,
      'If you meant to change it, memory_read it and pass edits whose old text is in it.',
    )
  }
  const size = typeof b.size === 'number'
    ? `: ${b.size} characters${typeof b.previousSize === 'number' ? ` (was ${b.previousSize})` : ''}` : ''
  const note = typeof b.note === 'string' ? ` ${b.note}` : ''
  return withOutcome(
    b,
    `${file} saved${size}, contentHash ${String(b.contentHash ?? '')}.${typeof b.warning === 'string' ? ` ${b.warning}` : ''}${note}`,
    typeof b.warning === 'string' ? `Trim ${file} with memory_write edits.` : 'No further action is required.',
  )
}

// ── Curated additions: notes ─────────────────────────────────────────────────

export type OpCall = (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body?: unknown) => Promise<unknown>

/** Vault path → URL path (each segment encoded, separators kept). */
export function encodeVaultPath(notePath: string): string {
  return notePath.split('/').map(encodeURIComponent).join('/')
}

/** A frontmatter note id, as note_search returns it. */
function looksLikeNoteId(value: string): boolean {
  return /^n_[a-z0-9]+$/i.test(value)
}

/**
 * Resolve the `path` / `id` pair every note op accepts into ONE vault path.
 *
 * note_search answers with `id` as the FIRST field of each hit, so agents hand
 * that id back — and the old path-only ops replied "invalid path" (reported
 * 2026-09-01). Rules: an explicit `id` always resolves through
 * /notes/resolve; a `path` that is really an id or a title does too, so the
 * caller is never punished for pasting the field they had.
 */
async function resolveNoteTarget(args: Record<string, unknown>, call: OpCall): Promise<string> {
  const id = typeof args.id === 'string' ? args.id.trim() : ''
  const path = typeof args.path === 'string' ? args.path.trim() : ''
  if (!id && !path) throw badInput('pass path (vault-relative note path) or id (from note_search)')
  const ref = id || path
  if (!id && !looksLikeNoteId(path)) return path
  const resolved = await call('GET', `/notes/resolve?ref=${encodeURIComponent(ref)}`)
  const resolvedPath = (resolved as { path?: unknown }).path
  // The route refuses a reference that names nothing itself: a 200 with no path is its answer come back broken.
  if (typeof resolvedPath !== 'string' || !resolvedPath) throw new Error(`cannot resolve note reference: ${ref}`)
  return resolvedPath
}

/**
 * GET one note, resolving a title/id path form when the direct read misses.
 *
 * Exported because every op that reads a note must read it the SAME way —
 * `project_tracking_get` in work.ts delegates here rather than re-deriving the
 * request, so a note read is one code path no matter which op asked.
 */
export async function readNote(
  args: Record<string, unknown>,
  call: OpCall,
): Promise<{ path: string; content: string; contentHash: string; updatedAt?: string; locked?: true; hidden?: true }> {
  let notePath = await resolveNoteTarget(args, call)
  let body: unknown
  try {
    body = await call('GET', `/notes/content/${encodeVaultPath(notePath)}`)
  } catch (err) {
    // A path that does not exist may still be a TITLE ("Work achievement
    // datapoint"). Answering a name question with ENOENT is the bug; try the
    // resolver once before giving up.
    const message = err instanceof Error ? err.message : String(err)
    if (!/not_found|404/.test(message)) throw err
    notePath = await resolveNoteTarget({ id: notePath }, call)
    body = await call('GET', `/notes/content/${encodeVaultPath(notePath)}`)
  }
  const { content, contentHash, updatedAt, locked, hidden } = (body ?? {}) as Record<string, unknown>
  if (typeof content !== 'string' || typeof contentHash !== 'string') {
    throw new Error(`unexpected note_read response for ${notePath}`)
  }
  return {
    path: notePath, content, contentHash, updatedAt: typeof updatedAt === 'string' ? updatedAt : undefined,
    ...(locked === true ? { locked: true as const } : hidden === true ? { hidden: true as const } : {}),
  }
}

/** What note_read says beside a locked note's stub (docs/reference/locked-notes.md). */
const LOCKED_NOTE_NEXT = `${LOCKED_NOTE_AGENT_TEXT} Only when the task cannot go on without it: locked_note_ask with a purpose the user reads, then locked_note_wait.`
/** What note_read says beside a hidden note's stub: no tool reads it, not even with an ask. */
const HIDDEN_NOTE_NEXT = `${HIDDEN_NOTE_AGENT_TEXT} It is the user's private note: no Walnut tool reads or changes it, and locked_note_ask does not open it either.`

defineOp({
  name: 'note_read',
  title: 'Read a note',
  description:
    'Read one note from the user\'s notes vault by path (e.g. "Projects/Example" — the .md ' +
    'suffix is optional) OR by the id note_search returns. Returns { content, contentHash, ' +
    'updatedAt }; keep contentHash for a later note_write or note_edit. A long note comes in pages (`page` says how to read on). ' +
    'A note the user locked answers `locked: true` and a short stub: its text is private and encrypted, not for agents. ' +
    'A note the user hid answers `hidden: true` and a short stub: it is their private note, and no tool reads it.',
  input: {
    path: z.string().min(1).optional().describe('Vault-relative note path (or a note title)'),
    id: z.string().min(1).optional().describe('Frontmatter note id from note_search (n_...) — use either id or path'),
    ...DOC_PART_INPUT,
  },
  handler: async (args, call, caller) => {
    const note = await readNote(args, call)
    // A locked note: its stub only, and what to do (never the text, never the ciphertext).
    if (note.locked) return { path: note.path, content: note.content, contentHash: note.contentHash, updatedAt: note.updatedAt, locked: true, next: LOCKED_NOTE_NEXT }
    // A hidden note: its frontmatter and stub only, and that no tool reads it.
    if (note.hidden) return { path: note.path, content: note.content, contentHash: note.contentHash, updatedAt: note.updatedAt, hidden: true, next: HIDDEN_NOTE_NEXT }
    const body = { path: note.path, content: note.content, contentHash: note.contentHash, updatedAt: note.updatedAt }
    return askedPart(args) ? pagedResult(body, 'content', args, noteAgain(note.path), { ...NOTE_PAGE, fit: caller?.answer }) : body
  },
  // A note is a document read to work from: pages up to the document cap (doc-page.ts). 2026-11-21: up to 20,000 characters.
  answer: {
    kind: 'content', max: DOC_ANSWER_MAX_CHARS,
    shape: ({ result, max, surface }) => pageOnce(result, () => pagedResult(result, 'content', {}, noteAgain(String((result as { path?: unknown }).path ?? '')), { ...NOTE_PAGE, fit: { max, surface } })),
  },
  tags: { readonly: true, remote: 'allow' },
})

const NOTE_PAGE = { changeWith: 'note_edit' }
const noteAgain = (path: string) => (more: Record<string, unknown>) => `note_read ${JSON.stringify({ path, ...more })}`

defineOp({
  name: 'note_write',
  title: 'Create or update a note',
  description:
    'Write a note WHOLE. Existing note: pass expectedHash (the contentHash from note_read) for ' +
    'optimistic locking — a conflict means someone edited it since you read it. New note: omit ' +
    'expectedHash; creation refuses to overwrite an existing note. For a small change inside a ' +
    'big note use note_edit instead of shipping the whole body back.',
  input: {
    path: z.string().min(1).describe('Vault-relative note path'),
    content: z.string().describe('Full markdown content'),
    expectedHash: z.string().optional().describe('contentHash from note_read (update only)'),
  },
  handler: async (args, call) => {
    const { path, content, expectedHash } = args
    const encoded = encodeVaultPath(String(path))
    if (expectedHash === undefined) {
      try {
        return await call('POST', '/notes', { path, content })
      } catch (err) {
        // The server's create-only 409 says "Note already exists", which reads
        // as a dead end. It is really a missing argument: say which one.
        const message = err instanceof Error ? err.message : String(err)
        if (/already exists/i.test(message)) {
          throw new OwnRefusalError(
            'conflict',
            `note exists; pass expectedHash from note_read to update ${String(path)} `
            + '(note_read → contentHash → note_write), or use note_edit for a partial change',
            { status: 409 },
          )
        }
        throw err
      }
    }
    return call('PUT', `/notes/content/${encoded}`, { content, expectedHash })
  },
  answer: { kind: 'receipt', whole: 'note_read {"path":"<path>"}', partial: { content: 'note_edit {"path":"<path>","old_str":"<exact text>","new_str":"<its replacement>"}' } },
  tags: { readonly: false, remote: 'allow' },
})

defineOp({
  name: 'note_edit',
  title: 'Edit part of a note',
  description:
    'Replace one exact string inside a note, leaving the rest untouched — the partial-edit op. ' +
    'Use this instead of note_read + note_write for any change to a large note: the whole body ' +
    'never travels back through the command line (an 80KB note forced @file payloads and caused ' +
    'a real escaping corruption). old_str must match the file byte-for-byte, including indentation, ' +
    'and must appear exactly once unless replace_all is true. Reads the note itself, so ' +
    'expectedHash is optional: pass the contentHash you read earlier and the edit refuses to run ' +
    'if the note changed since. Returns { path, replacements, contentHash, updatedAt }.',
  // 2026-11-23: the names of the same two arguments in another common edit tool.
  renamedInput: [{ from: 'old_string', to: 'old_str' }, { from: 'new_string', to: 'new_str' }],
  input: {
    path: z.string().min(1).optional().describe('Vault-relative note path (or a note title)'),
    id: z.string().min(1).optional().describe('Frontmatter note id from note_search (n_...) — use either id or path'),
    old_str: z.string().min(1).describe('Exact text to replace (must match the note byte-for-byte)'),
    new_str: z.string().describe('Replacement text ("" deletes old_str)'),
    replace_all: z.boolean().optional().describe('Replace every occurrence instead of requiring exactly one'),
    expectedHash: z.string().optional().describe('contentHash from note_read — the edit aborts if the note changed'),
  },
  handler: async (args, call) => {
    const oldStr = String(args.old_str)
    const newStr = String(args.new_str ?? '')
    const replaceAll = args.replace_all === true
    const note = await readNote(args, call)
    if (note.locked) throw new OwnRefusalError('note_locked', `${note.path}: ${LOCKED_NOTE_NEXT} Changing it needs access "edit", then locked_note_save.`, { status: 423 })
    if (note.hidden) throw new OwnRefusalError('note_hidden', `${note.path}: ${HIDDEN_NOTE_NEXT}`, { status: 423 })
    if (typeof args.expectedHash === 'string' && args.expectedHash && args.expectedHash !== note.contentHash) {
      throw new OwnRefusalError('conflict', `${note.path} changed since you read it (expectedHash ${args.expectedHash}, `
        + `current ${note.contentHash}), so nothing was written: note_read it again and redo the edit on the current text`, { status: 409 })
    }
    const occurrences = note.content.split(oldStr).length - 1
    if (occurrences === 0) {
      throw badInput(
        `old_str not found in ${note.path} — it must match the note byte-for-byte `
        + '(whitespace and line breaks included). note_read the note and copy the exact text',
      )
    }
    if (occurrences > 1 && !replaceAll) {
      throw badInput(
        `old_str appears ${occurrences} times in ${note.path} — include enough surrounding text to `
        + 'make it unique, or pass replace_all: true',
      )
    }
    const next = replaceAll
      ? note.content.split(oldStr).join(newStr)
      : note.content.replace(oldStr, () => newStr)
    // The hash just read is the lock: a concurrent write between the read and
    // this PUT loses the race with a 409 instead of silently clobbering.
    const written = await call('PUT', `/notes/content/${encodeVaultPath(note.path)}`, {
      content: next,
      expectedHash: note.contentHash,
    })
    return { path: note.path, replacements: replaceAll ? occurrences : 1, ...(written as Record<string, unknown>) }
  },
  answer: { kind: 'receipt', whole: 'note_read {"path":"<path>"}' },
  tags: { readonly: false, remote: 'allow' },
})

defineOp({
  name: 'note_attach',
  title: 'Attach an image to a note',
  description:
    'Save an image INTO the vault beside a note (an `_attachment/` folder next to it, the Obsidian ' +
    'convention) and return the vault-relative path to embed as `![[<path>]]`. mediaType is one of ' +
    'image/png, image/jpeg, image/gif, image/webp; data is the raw base64 (no data: prefix), max ~10MB. ' +
    'Base64 does not fit on a command line: write the JSON to a file and call ' +
    '`walnut tools call note_attach @/tmp/attach.json`. Embedding the returned path is a separate ' +
    'note_edit / note_write.',
  input: {
    notePath: z.string().min(1).describe('Vault-relative path of the note the image belongs to'),
    data: z.string().min(1).describe('Base64-encoded image bytes (no "data:...;base64," prefix)'),
    mediaType: z.enum(['image/png', 'image/jpeg', 'image/gif', 'image/webp']).describe('Image MIME type'),
  },
  bind: { method: 'POST', path: '/notes/attachment', body: ['notePath', 'data', 'mediaType'] },
  tags: { readonly: false, remote: 'allow' },
})

defineOp({
  name: 'note_search',
  title: 'Search notes',
  description:
    'Search the notes vault (hybrid keyword + semantic by default). Returns ranked results with ' +
    'both `id` and `path` — read a hit with note_read using EITHER field.',
  input: {
    q: z.string().min(1).describe('Search query'),
    mode: z.enum(['hybrid', 'string', 'semantic']).optional().describe('Search mode (default hybrid)'),
    limit: z.number().int().min(1).max(100).optional().describe('Max results (default 30)'),
  },
  bind: { method: 'GET', path: '/notes/search' },
  timeoutMs: 30_000,
  tags: { readonly: true, remote: 'allow' },
})

// ── The capability floor: generic passthrough ────────────────────────────────

defineOp({
  name: 'api',
  title: 'Call any Walnut API endpoint',
  description:
    'Escape hatch for an endpoint with no named operation. `path` must start with /api/. Prefer named ' +
    'operations because they carry validation, authorization, and product semantics. For a caller that is not on ' +
    'the Walnut host it refuses every route a local-only operation owns (Apple Health, task deletion); that ' +
    'refusal is final. The answer of a route that answers outside text (plugins, letters, notifications, the mail router), ' +
    'any method, comes back framed as data under external_content.',
  input: {
    method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']).describe('HTTP method'),
    path: z.string().min(1).describe('Absolute API path starting with /api/'),
    body: z.record(z.string(), z.unknown()).optional().describe('JSON body for write methods'),
  },
  handler: async (args, call, caller) => {
    const method = String(args.method) as 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
    const path = String(args.path)
    if (!path.startsWith('/api/')) {
      throw badInput('api passthrough only accepts paths starting with /api/')
    }
    // A write here stores what it is given, like a receipt op, which the executor guards (answer.ts):
    // a body built from a shortened read would delete the rest of what it was cut from.
    const cut = method === 'GET' ? undefined : cutTextPath(args.body)
    if (cut) {
      throw new OwnRefusalError(SHORTENED_TEXT_CODE, `api refused: body.${cut} holds text Walnut shortened when you read it (a "[Walnut cut: ...]" or "part of a longer document" line), `
        + `so ${method} ${path} would store the part and delete the rest. Nothing was sent. Read it whole first (repeat the read with "_full": true), then send it again`, { invalidArgs: true })
    }
    // A path starting with /api/ is server-root-absolute by the executor's
    // contract (rawRequest), so non-v1 routes are reachable too.
    // The answer of a route that answers outside text, any method, comes back framed as data
    // (outside-api-routes.ts) when a model may read it; a person and a program read it plain (agentReadsFramed).
    // A task's whole Threads list, read by a model: a page of rows, cut where they are kept (threads-page.ts).
    const answer = await call(method, method === 'GET' && agentReadsFramed(caller) ? askLean(path) : path, args.body)
    return agentReadsFramed(caller) ? frameApiAnswer(path, answer, caller?.kind === 'agent') : answer
  },
  // Its answer is what the endpoint answered (a GET as much as a write): content, with a larger cap.
  answer: { kind: 'content', max: 12_000, shape: ({ result, max }) => fitThreadsPage(result, max) },
  tags: { readonly: false, remote: 'allow' },
})
