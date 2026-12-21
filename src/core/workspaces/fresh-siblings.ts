/**
 * The other checkouts a default git workspace may start from, server side (the host decides
 * among them: providers/workspace-fresh-base.ts).
 *
 * 2026-12-21: a Mac task inherited its lead's folder, a stale clone an old task move had left;
 * the Mac's own checkout of the same repository, where 27 earlier workspaces had been made from,
 * was never considered. The server knows such checkouts on a host; the host checks each one is
 * the same repository and picks the one whose main is newest:
 *   - the repository this task's removed workspace was made in (a remake finds its branch there);
 *   - the project's folder, when the project's host is this host;
 *   - the repositories earlier workspaces on this host were made from (newest first);
 *   - the host's recorded checkouts (host profile repoPaths, a task move's record).
 * A task directory (someone's private copy, deleted with its task) is never one, nor the anchor.
 */
import type { Task } from '../types.js'
import type { TaskWorkspace } from './types.js'

/** At most this many folders go to the host (it reads each one's mainline). */
export const MAX_FRESH_SIBLINGS = 8

const TASK_DIR_SHAPE = /\/open-walnut\/tasks\/[A-Za-z0-9][A-Za-z0-9._-]{0,127}(\/|$)/
const isLocal = (h: string | undefined | null) => !h || h === 'local' || h === '__local__'
const sameHost = (a: string | undefined | null, b: string | undefined | null) => (isLocal(a) && isLocal(b)) || a === b
const trim = (p: string) => p.replace(/(.)\/+$/, '$1')

export interface FreshSiblingInput {
  host: string
  anchor: string
  /** The repository this task's removed workspace was made in (a remake): first, so its branch is found there. */
  prior?: string
  tasks: Array<Pick<Task, 'workspace'>>
  projectMeta?: Record<string, unknown> | null
  knownCheckouts?: string[]
}

/** The folders, best first, distinct, bounded. Pure. */
export function freshSiblings(input: FreshSiblingInput): string[] {
  const out: string[] = []
  const anchor = trim(input.anchor)
  const add = (p: unknown) => {
    if (typeof p !== 'string' || out.length >= MAX_FRESH_SIBLINGS) return
    const dir = trim(p.trim())
    if (!dir || (!dir.startsWith('/') && !dir.startsWith('~/')) || dir === anchor || TASK_DIR_SHAPE.test(dir) || out.includes(dir)) return
    out.push(dir)
  }
  add(input.prior)
  const meta = input.projectMeta ?? {}
  if (typeof meta.default_cwd === 'string' && sameHost(meta.default_host as string | undefined, input.host)) add(meta.default_cwd)
  const made = input.tasks
    .map((t) => t.workspace)
    .filter((ws): ws is TaskWorkspace => !!ws?.source_repo && sameHost(ws.host, input.host))
    .sort((a, b) => String(b.updated_at ?? b.created_at ?? '').localeCompare(String(a.updated_at ?? a.created_at ?? '')))
  for (const ws of made) add(ws.source_repo)
  for (const p of input.knownCheckouts ?? []) add(p)
  return out
}
