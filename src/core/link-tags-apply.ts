/**
 * Writes link tags (link-tags.ts) onto tasks, from two sources:
 *   - what a person sends into a session (its launch prompt, the composer, the phone, the CLI):
 *     every URL a link pattern recognises is tagged at once;
 *   - the LINKS field of the session's turn-end self-report (session-hooks/builtins.ts), which
 *     names the kind of links no pattern knows.
 * Automated sends and launches (triggers, notices, other tasks, retries, Personal AI lanes) are
 * never read: a notice quoting another task's link is not this task's link. Never throws; a failed write waits for the next mention.
 */

import { bus, eventData, EventNames } from './event-bus.js'
import { log } from '../logging/index.js'
import { pluginLinkPatterns } from './link-kinds.js'
import { ownArtifacts } from './artifact-rows.js'
import { findLinks, isLinkAsked, linkQuery, type LinkFound, type LinkQuery } from './link-record.js'
import { droppedLinkTags, effectiveLinkPatterns, linkEntriesFromField, linkTagKey, linkTagsInText, linkTargetOfTag, mergeLinkNames, newLinkTags, relabelLinkTags, type LinkPattern } from './link-tags.js'

/** Send sources a person typed (phase.ts REOPENING_SEND_SOURCES minus the peer and letter paths). */
const HUMAN_SEND_SOURCES: ReadonlySet<string> = new Set(['ui', 'mobile', 'cli', 'web-api', 'api-v1', 'chat'])
/** Launches a person made in the console (a draft, a Start). Retries, routines, forks and the
 *  Personal AI lanes are left out: their first message carries text Walnut wrote (a recap, a
 *  persona), which may quote other tasks' links. */
const HUMAN_START_SOURCES: ReadonlySet<string> = new Set(['quick-start', 'web-ui', 'web-api'])

export async function linkPatterns(): Promise<LinkPattern[]> {
  const plugins = pluginLinkPatterns()
  try {
    const { getConfig } = await import('./config-manager.js')
    return effectiveLinkPatterns((await getConfig()).link_tags, plugins)
  } catch {
    return effectiveLinkPatterns(undefined, plugins)
  }
}

/** Add the candidates (`key:url` link tags) the task does not hold yet, and the names a session
 *  gave them (target to name). `whole`: the candidates are the session's whole list of the task's
 *  links, so the links Walnut added that it leaves out are dropped first (droppedLinkTags) and the
 *  list takes their places. `made`: a command of the task's session just created them, which the
 *  task's link record keeps (link-record.ts) even when no place is free. Returns the tags added. */
export async function addLinkTags(taskId: string, candidates: readonly string[], source: string, names?: Record<string, string>, opts: { whole?: boolean; made?: boolean; madeAt?: string } = {}): Promise<string[]> {
  if (candidates.length === 0) return []
  try {
    const { getTask, updateTask } = await import('./task-manager.js')
    // Checked before the write so a mention of a known link costs no task write.
    const current = await getTask(taskId)
    const dropped = opts.whole ? droppedLinkTags(current, candidates) : []
    const gone = new Set(dropped.map((tag) => linkTargetOfTag(tag)))
    const kept = {
      tags: (current.tags ?? []).filter((tag) => !dropped.includes(tag)),
      auto_links: (current.auto_links ?? []).filter((target) => !gone.has(target)),
    }
    const added = newLinkTags(kept, candidates)
    const named = names && Object.keys(names).length
      ? mergeLinkNames({ ...current, tags: [...kept.tags, ...added] }, names)
      : undefined
    const madeBefore = new Set((current.link_record ?? []).filter((r) => r.how === 'made').map((r) => r.target))
    const newlyMade = !!opts.made && candidates.some((tag) => !madeBefore.has(linkTargetOfTag(tag) ?? ''))
    if (added.length === 0 && dropped.length === 0 && relabelLinkTags(current, candidates).length === 0 && !named && !newlyMade) return []
    const before = new Set(current.tags ?? [])
    const { task } = await updateTask(taskId, {
      ...(dropped.length ? { remove_link_tags: dropped } : {}),
      add_link_tags: [...candidates], ...(newlyMade ? { made_link_tags: [...candidates], ...(opts.madeAt ? { made_links_at: opts.madeAt } : {}) } : {}), ...(named ? { add_link_names: names } : {}),
    }, { source: 'link-tags' })
    const tagged = (task.tags ?? []).filter((tag) => !before.has(tag))
    if (dropped.length) log.task.info('link tags dropped', { taskId, source, dropped })
    if (named) log.task.info('link names set', { taskId, source, names: task.link_names })
    if (tagged.length === 0) return []
    log.task.info('link tags added', { taskId, source, added: tagged })
    return tagged
  } catch (err) {
    log.task.debug('link tags skipped', { taskId, source, error: err instanceof Error ? err.message : String(err) })
    return []
  }
}

export async function tagLinksInText(taskId: string, text: string, source: string): Promise<string[]> {
  if (!text || !/https?:\/\//i.test(text)) return []
  return addLinkTags(taskId, linkTagsInText(text, await linkPatterns()), source)
}

/** A link Walnut itself just opened for the task (a pull request from the Changed tab). */
export async function tagMadeLink(taskId: string, url: string, source: string): Promise<string[]> {
  return addLinkTags(taskId, linkTagsInText(url, await linkPatterns()), source, undefined, { made: true })
}

/** The links a search names when the whole of it is one link or its id (link-record.ts), with the
 *  task that made each. Undefined for any other search. */
export async function linksAsked(q: string, viewer: string | undefined): Promise<LinkFound[] | undefined> {
  // A replica's rows carry no link record: it says nothing rather than "no record".
  const { isFollower } = await import('./server-role.js')
  if (isFollower()) return undefined
  const query = linkQuery(q, await linkPatterns())
  if (!query) return undefined
  const { taskStoreSnapshot } = await import('./task-manager.js')
  const tasks = await taskStoreSnapshot()
  const found = findLinks(tasks, query)
  for (const f of found) {
    // The maker's threads; of a link nobody is on record for, those of the tasks it is on.
    const at = (f.made_by ? [f.made_by] : f.linked_on ?? []).flatMap((h) => tasks.find((t) => t.id === h.id) ?? [])
    const threads: NonNullable<LinkFound['threads']> = []
    for (const t of at) for (const x of await threadsDoneBy(t, viewer)) if (!threads.some((y) => y.id === x.id)) threads.push(x)
    if (threads.length) f.threads = threads.slice(0, 5)
  }
  return withThreadLinks(found, query, viewer)
}

/** `found` and the links threads hold themselves (put there from a card, or by thread_update): each
 *  read again where the index says it is, and none of a thread kept from `viewer`. */
async function withThreadLinks(found: LinkFound[], query: LinkQuery, viewer: string | undefined): Promise<LinkFound[]> {
  const at = await fromThreadIndex((index) => index.threadsHoldingLink(query.needle))
  if (!at.length) return found
  const [{ readThreads }, { keptFromTask }, patterns] = await Promise.all([import('./org/threads-store.js'), import('./org/thread-kept-from.js'), linkPatterns()])
  for (const { node, thread } of at) {
    const t = await readThreads(node).then((f) => f.threads.find((x) => x.id === thread), () => undefined)
    if (!t || (viewer !== undefined && await keptFromTask(viewer, node, t))) continue
    for (const a of ownArtifacts(t.artifacts, patterns)) {
      const target = linkTargetOfTag(a.tag)
      if (!target || !isLinkAsked(target, query)) continue
      let f = found.find((x) => x.target.toLowerCase() === target.toLowerCase())
      if (!f) found.push(f = { target, kind: linkTagKey(a.tag) ?? 'link', made_by: null })
      if (!f.threads?.some((x) => x.id === t.id)) f.threads = [...(f.threads ?? []), { id: t.id, title: t.title, node }]
    }
  }
  return found
}

/** `links` as every search answer carries it (/api/search, /api/v1/search and its relay): first in the
 *  answer, so one cut to fit keeps it; nothing for a search that is not one link. */
export async function linksForSearch(q: string, viewer: string | undefined): Promise<{ links?: LinkFound[] }> {
  const links = await linksAsked(q, viewer)
  return links ? { links } : {}
}

/** `read` of the thread index, or nothing where it cannot be read: the answer then names fewer threads. */
async function fromThreadIndex<T>(read: (index: typeof import('./search/thread-index.js')) => T[]): Promise<T[]> {
  try { return read(await import('./search/thread-index.js')) } catch (err) {
    log.task.warn('thread index not read for a link', { error: err instanceof Error ? err.message : String(err) })
    return []
  }
}

/** The open threads that name the task as doing their work: its own, its lead's, and by the thread index those on any other list. `viewer`: the task
 *  that asks, given none kept private from it ('' for a caller nobody can place); undefined: the user. */
export async function threadsDoneBy(task: { id: string; parent_task_id?: string }, viewer: string | undefined): Promise<NonNullable<LinkFound['threads']>> {
  const [{ readThreads }, { keptFromTask }] = await Promise.all([import('./org/threads-store.js'), import('./org/thread-kept-from.js')])
  const out: NonNullable<LinkFound['threads']> = []
  const elsewhere = (await fromThreadIndex((index) => index.threadsWorkedBy(task.id))).map((x) => x.node)
  for (const node of new Set([task.parent_task_id, task.id, ...elsewhere])) {
    if (!node) continue
    const threads = await readThreads(node).then((f) => f.threads, () => [])
    for (const t of threads) if (!t.closed && t.tasks?.includes(task.id) && !(viewer !== undefined && await keptFromTask(viewer, node, t))) out.push({ id: t.id, title: t.title, node })
  }
  return out.slice(0, 5)
}

export async function tagLinksFromReportField(taskId: string, field: string): Promise<string[]> {
  const text = field.trim()
  if (!text || /^(?:unchanged|none)\b/i.test(text)) return []
  const entries = linkEntriesFromField(text, await linkPatterns())
  const names: Record<string, string> = {}
  for (const { tag, name } of entries) if (name) names[linkTargetOfTag(tag)!] = name
  // The field is the task's whole list of links now (the prompt asks for it so): what it leaves
  // out, Walnut drops, if Walnut added it.
  return addLinkTags(taskId, entries.map((e) => e.tag), 'self-report', names, { whole: true })
}

async function taskOfSession(sessionId: string): Promise<string | undefined> {
  const { getSessionByClaudeId } = await import('./session-tracker.js')
  return (await getSessionByClaudeId(sessionId))?.taskId ?? undefined
}

/** Subscribe to session launches and human sends. Idempotent (the bus keys subscribers by name). */
export function startLinkTagWatcher(): () => void {
  bus.subscribe('link-tags', (event) => {
    if (event.name === EventNames.SESSION_START) {
      if (!HUMAN_START_SOURCES.has(event.source)) return
      const data = eventData<'session:start'>(event)
      if (data.forkedFromSessionId) return
      if (data.taskId && data.message) void tagLinksInText(data.taskId, data.message, `start:${event.source}`)
      return
    }
    if (event.name === EventNames.SESSION_SEND && HUMAN_SEND_SOURCES.has(event.source)) {
      const data = eventData<'session:send'>(event)
      if (!data.message || !/https?:\/\//i.test(data.message)) return
      void (async () => {
        const taskId = data.taskId ?? await taskOfSession(data.sessionId).catch(() => undefined)
        if (taskId) await tagLinksInText(taskId, data.message, `send:${event.source}`)
      })()
    }
  }, { global: true, interest: [EventNames.SESSION_START, EventNames.SESSION_SEND] })
  return () => bus.unsubscribe('link-tags')
}
