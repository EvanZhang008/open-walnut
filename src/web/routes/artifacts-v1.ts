/**
 * What threads and tasks hold (reviews, tickets, documents, links) and who made each, for the web's
 * cards and the phone's (experiment `artifacts_shown`; core/artifacts-read.ts). Every word a surface
 * draws is worked out here: the group, the name, the status's tone and words, the maker.
 *
 *   GET  /api/v1/artifacts?node=<task>              200 { threads: { "th-...": ArtifactRow[] } }  its open threads
 *   GET  /api/v1/artifacts?node=<task>&thread=th-.. 200 { artifacts: ArtifactRow[] }              one, open or closed
 *   GET  /api/v1/artifacts?task=<id>                200 { artifacts: ArtifactRow[], threads: [{ id, title, node }] }
 *                                                   `threads`: the open ones whose work the task does
 *   POST /api/v1/artifacts { add: "<URL or absolute path>" | remove: "<target>", node, thread | task }
 *                                                   200 { artifacts, changed }  the rows after the write
 *     400 bad_request  no such text to keep, too_long; 409 made_here  a link this task made stays on its record;
 *     503 primary_only a replica holds no thread and no link record.
 */
import { Router, type Request } from 'express'
import { followerName, isFollower } from '../../core/server-role.js'
import { artifactTag } from '../../core/artifact-rows.js'
import { changeTaskArtifact, keptAs, taskArtifacts, threadArtifact, threadsArtifacts } from '../../core/artifacts-read.js'
import { linkPatterns } from '../../core/link-tags-apply.js'
import { linkTargetOfTag, type LinkRecord } from '../../core/link-tags.js'
import { MAX_TAG_LENGTH } from '../../core/tag-model.js'
import { livesOn } from '../../core/org/thread-id-place.js'
import { THREAD_ARTIFACTS_MAX } from '../../core/org/thread-message-fields.js'
import { THREAD_ID_RE, threadIdNow, type OrgThread } from '../../core/org/threads-model.js'
import { readThreads } from '../../core/org/threads-store.js'
import { withDeadline } from '../../lib/with-deadline.js'
import { log } from '../../logging/index.js'
import { body, resolveTask, RouteError } from './board-v1.js'
import { callerOf, nodeTask, route } from './org-threads-v1.js'
import { keptFromCaller, livesOnNode, readerOf, refuseKept } from './thread-kept-gate.js'
import { writeItemStamps } from './thread-items-v1.js'

export const artifactsV1Router = Router()

const DEADLINE_MS = 5_000
/** What a link tag holds beside its key (MAX_TAG_LENGTH, link-tags.ts MAX_LINK_URL). */
const MAX_LINK_CHARS = 180

const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')

function onPrimary(): void {
  if (isFollower()) throw new RouteError(503, 'primary_only', `${followerName()} could not reach your Mac just now.`)
}

async function nodeOf(req: Request, id: string) {
  req.params.id = id
  return nodeTask(req)
}

/** The thread `id` where it lives now, as the caller may see it. */
async function threadOf(req: Request, node: string, id: string, ask: 'read' | 'take'): Promise<{ node: string; thread: OrgThread }> {
  if (!THREAD_ID_RE.test(id)) throw new RouteError(400, 'bad_request', 'thread must be a thread id (th-...)')
  const holder = await livesOn((await nodeOf(req, node)).id, id)
  const file = await readThreads(holder)
  const now = threadIdNow(file, id)
  await refuseKept(req, node, await livesOnNode(holder, now), now, ask)
  const thread = file.threads.find((t) => t.id === now)
  if (!thread) throw new RouteError(404, 'not_found', `No thread ${id}.`)
  return { node: holder, thread }
}

/** The answer, or a 503 past the deadline: a card draws what its tasks say meanwhile. */
async function timely<T>(work: Promise<T>): Promise<T> {
  const late = Symbol('late')
  const got = await withDeadline<T | typeof late>(work, DEADLINE_MS, () => late)
  if (got === late) {
    log.web.warn('artifacts read past its deadline', { ms: DEADLINE_MS })
    throw new RouteError(503, 'busy', 'The artifacts took too long to read; try again.')
  }
  return got as T
}

artifactsV1Router.get('/artifacts', route(async (req, res) => {
  onPrimary()
  const node = text(req.query.node)
  const thread = text(req.query.thread)
  const task = text(req.query.task)
  if (task) {
    const answer = await timely(taskArtifacts((await resolveTask(task)).id, await readerOf(req)))
    if (!answer) throw new RouteError(404, 'not_found', `No task ${task}.`)
    res.json(answer)
    return
  }
  if (!node) throw new RouteError(400, 'bad_request', 'Name a task (task=<id>), or the task that keeps the threads (node=<id>).')
  if (thread) {
    const at = await threadOf(req, node, thread, 'read')
    res.json({ artifacts: (await timely(threadsArtifacts([at.thread])))[at.thread.id] ?? [] })
    return
  }
  const id = (await nodeOf(req, node)).id
  const open = (await readThreads(id)).threads.filter((t) => !t.closed)
  const seen: OrgThread[] = []
  for (const t of open) if (!(await keptFromCaller(req, id, { node: id, thread: t }, 'read'))) seen.push(t)
  res.json({ threads: await timely(threadsArtifacts(seen)) })
}))

artifactsV1Router.post('/artifacts', route(async (req, res) => {
  onPrimary()
  const b = body(req)
  const add = text(b.add)
  const remove = text(b.remove)
  if (!!add === !!remove) throw new RouteError(400, 'bad_request', 'Name one of add (a URL or an absolute file path) and remove (the link as the list names it).')
  const patterns = await linkPatterns()
  const tag = add ? artifactTag(add, patterns) : undefined
  if (add && (!tag || tag.tag.length > MAX_TAG_LENGTH)) {
    // A longer one would be cut, and open another page: said, never stored short.
    if (/^(?:https?:\/\/|[/~])/i.test(add) && add.length > MAX_LINK_CHARS) throw new RouteError(400, 'too_long', `That is too long to keep: at most ${MAX_LINK_CHARS} characters. Use a shorter link to it.`)
    throw new RouteError(400, 'bad_request', 'Paste a link (https://...) or an absolute file path.')
  }
  const change = tag ? { add: tag } : { remove }
  const { by } = await callerOf(req)
  if (b.task !== undefined) {
    const task = await resolveTask(text(b.task))
    const madeHere = remove && task.link_record?.some((r: LinkRecord) => r.how === 'made' && r.target.toLowerCase() === remove.toLowerCase())
    if (madeHere) throw new RouteError(409, 'made_here', 'This task made it, so it stays on its record.')
    const changed = await changeTaskArtifact(task, change, by !== 'human')
    res.json({ ...(await taskArtifacts(task.id, await readerOf(req)) ?? { artifacts: [] }), changed })
    return
  }
  const at = await threadOf(req, text(b.node), text(b.thread), 'take')
  const target = tag ? linkTargetOfTag(tag.tag)! : remove
  const there = keptAs(at.thread.artifacts, target, patterns)
  // A merged thread may hold more than one is given (THREAD_ARTIFACTS_KEPT): what to take off is said by its own number.
  const over = (at.thread.artifacts?.length ?? 0) - THREAD_ARTIFACTS_MAX + 1
  if (tag && !there && over > 0) throw new RouteError(409, 'full', `A thread takes at most ${THREAD_ARTIFACTS_MAX} links of its own. Take ${over === 1 ? 'one' : over} off first.`)
  const artifact = tag ? (there ? undefined : { add: threadArtifact(tag, by === 'human') }) : there && { remove: there.ref }
  // Worked out again inside the write, on the list that stands there then.
  const thread = artifact ? await writeItemStamps(at.node, { thread: at.thread.id, by, artifact }) : at.thread
  res.json({ artifacts: (await threadsArtifacts([thread]))[thread.id] ?? [], changed: !!artifact })
}))
