/**
 * The artifacts of a thread or a task as the server answers them (artifact-rows.ts), and the two
 * writes a person or an agent makes from a card: put a link there, take one off. A link put on a
 * thread is kept on the thread (thread_update artifacts), one put on a task is a link tag of it.
 */
import { log } from '../logging/index.js'
import { artifactRows, artifactTag, ownArtifacts, type ArtifactBy, type ArtifactRow } from './artifact-rows.js'
import { linkPatterns, threadsDoneBy } from './link-tags-apply.js'
import { linkKindGroup, linkTagKey, linkTargetOfTag, type LinkFound, type LinkPattern } from './link-tags.js'
import type { OrgThread } from './org/threads-model.js'
import type { ThreadArtifact } from './org/thread-message-fields.js'
import type { Task } from './types.js'

/** Who made each link, over the whole board: the earliest record of it, by lowercase address. */
export function makersOf(tasks: readonly Pick<Task, 'id' | 'title' | 'link_record'>[]): Map<string, ArtifactBy & { at?: string }> {
  const out = new Map<string, ArtifactBy & { at?: string }>()
  for (const t of tasks) {
    for (const r of t.link_record ?? []) {
      if (r.how !== 'made') continue
      const key = r.target.toLowerCase()
      const had = out.get(key)
      if (!had || (r.at ?? '') < (had.at ?? '')) out.set(key, { id: t.id, title: t.title, ...(r.at ? { at: r.at } : {}) })
    }
  }
  return out
}

interface Board { tasks: Map<string, Task>; makers: Map<string, ArtifactBy & { at?: string }> }
/** By the snapshot it was read from: the store hands out the same one until a task changes. */
const boards = new WeakMap<object, Board>()

async function board(): Promise<{ tasks: Board['tasks']; makerOf: (target: string) => (ArtifactBy & { at?: string }) | undefined; patterns: LinkPattern[] }> {
  const { taskStoreSnapshot } = await import('./task-manager.js')
  const [all, patterns] = await Promise.all([taskStoreSnapshot(), linkPatterns()])
  let b = boards.get(all)
  if (!b) { b = { tasks: new Map((all as readonly Task[]).map((t) => [t.id, t])), makers: makersOf(all as readonly Task[]) }; boards.set(all, b) }
  const { tasks, makers } = b
  return { tasks, makerOf: (target) => makers.get(target.toLowerCase()), patterns }
}

/** The rows of `threads`, by thread id; one with none has an empty list. */
export async function threadsArtifacts(threads: readonly OrgThread[]): Promise<Record<string, ArtifactRow[]>> {
  const { tasks, makerOf, patterns } = await board()
  return Object.fromEntries(threads.map((t) => [t.id, artifactRows((t.tasks ?? []).flatMap((id) => tasks.get(id) ?? []), ownArtifacts(t.artifacts, patterns), makerOf)]))
}

/** A task's rows, and the open threads whose work it does, as `viewer` may read them (threadsDoneBy). */
export async function taskArtifacts(id: string, viewer: string | undefined): Promise<{ artifacts: ArtifactRow[]; threads: NonNullable<LinkFound['threads']> } | undefined> {
  const { tasks, makerOf } = await board()
  const task = tasks.get(id)
  if (!task) return undefined
  const here = new Set([...(task.tags ?? []).flatMap((tag) => linkTargetOfTag(tag) ?? []), ...(task.link_record ?? []).map((r) => r.target)])
  const made = new Set((task.link_record ?? []).filter((r) => r.how === 'made').map((r) => r.target))
  const rows = artifactRows([task], [], makerOf).map((r) => (here.has(r.target) && !made.has(r.target) ? { ...r, off: true as const } : r))
  return { artifacts: rows, threads: await threadsDoneBy(task, viewer) }
}

/** What a link is kept as on a thread (`by`: the user's own stays his), and the entry it already is there. */
export function threadArtifact(add: { tag: string; name?: string }, byUser: boolean): ThreadArtifact {
  const target = linkTargetOfTag(add.tag)!
  const review = linkKindGroup(linkTagKey(add.tag) ?? 'link') === 'review'
  return { kind: !target.startsWith('http') ? 'file' : review ? 'cr' : 'link', ref: target, ...(add.name ? { title: add.name } : {}), ...(byUser ? { by: 'user' as const } : {}) }
}
export function keptAs(kept: readonly ThreadArtifact[] | undefined, target: string, patterns: readonly LinkPattern[]): ThreadArtifact | undefined {
  return kept?.find((a) => { const hit = artifactTag(a.ref, patterns); return (hit ? linkTargetOfTag(hit.tag)! : a.ref).toLowerCase() === target.toLowerCase() })
}

/** Put a link on a task, or take one off, as `byAgent` or the user. False: there was nothing to change. */
export async function changeTaskArtifact(task: Pick<Task, 'id' | 'tags' | 'link_record'>, change: { add: { tag: string; name?: string } } | { remove: string }, byAgent: boolean): Promise<boolean> {
  const { updateTask } = await import('./task-manager.js')
  const is = (target: string | undefined, other: string) => target?.toLowerCase() === other.toLowerCase()
  const holds = (target: string) => (task.tags ?? []).filter((tag) => is(linkTargetOfTag(tag), target))
  const opts = { source: 'artifacts', asyncPush: true, ...(byAgent ? { tagsByAgent: true } : {}) }
  if ('remove' in change) {
    const tags = holds(change.remove)
    const targets = [...tags.map((tag) => linkTargetOfTag(tag)!), ...(task.link_record ?? []).filter((r) => is(r.target, change.remove)).map((r) => r.target)]
    if (!targets.length) return false
    await updateTask(task.id, { ...(tags.length ? { remove_tags: tags } : {}), forget_links: targets }, opts)
  } else {
    const target = linkTargetOfTag(change.add.tag)!
    if (holds(target).length) return false
    await updateTask(task.id, { add_tags: [change.add.tag], ...(change.add.name ? { add_link_names: { [target]: change.add.name } } : {}) }, opts)
  }
  log.task.info('task artifact changed', { taskId: task.id, by: byAgent ? 'agent' : 'user', ...('remove' in change ? { removed: true } : { added: true }) })
  return true
}
