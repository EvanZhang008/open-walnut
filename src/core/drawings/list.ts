/**
 * Finding drawings: the task a request names, the folder a task's drawings are in, and the list of
 * drawings (store.ts holds the reads and writes of one scene).
 *
 * A list must not re-read every scene on every poll: each file's revision is cached by its mtime
 * and size, and a vault of thousands of drawings is read in bounded batches, never all at once.
 */

import fsp from 'node:fs/promises'
import path from 'node:path'
import { getNotesTree, type TreeNode } from '../notes-tree.js'
import { isTaskFolder, taskFolderFor, taskIdOfPath, titleOfScenePath, type TaskPlacement } from './paths.js'
import { companionPathFor } from './companion.js'
import { isLargeScene, runCodec } from './scene-codec.js'
import { DrawingInputError, MAX_SCENE_BYTES, SCENE_EXT } from './scene.js'
import { isInside, noteAbs, realNotesRoot } from '../notes/note-paths.js'
import { mapLimit } from '../../utils/map-limit.js'

export interface DrawingListEntry {
  path: string
  title: string
  revision: string
  updatedAt: string
  /** When the file was made (its birth time; the change time where the file system has none). */
  createdAt: string
  taskId?: string
}

/** Scene files a list reads at once. */
const LIST_CONCURRENCY = 4

/**
 * The task a request names, by `taskId` or through `sessionId`. Null when it names neither.
 * A task or session that does not exist is a 404: a drawing meant for a task never lands in
 * Inbox by accident.
 */
export async function resolveDrawingTask(input: { taskId?: unknown; sessionId?: unknown }): Promise<TaskPlacement | null> {
  const { taskId, sessionId } = input
  if (taskId !== undefined && taskId !== null && taskId !== '' && typeof taskId !== 'string') throw new DrawingInputError('taskId must be a string')
  if (sessionId !== undefined && sessionId !== null && sessionId !== '' && typeof sessionId !== 'string') throw new DrawingInputError('sessionId must be a string')
  let id = typeof taskId === 'string' && taskId ? taskId : undefined
  if (!id && typeof sessionId === 'string' && sessionId) {
    const { getSessionByClaudeId } = await import('../session-tracker.js')
    const session = await getSessionByClaudeId(sessionId)
    if (!session) throw new DrawingInputError(`Session not found: ${sessionId}`, 404)
    if (!session.taskId) throw new DrawingInputError(`Session ${sessionId} belongs to no task`, 404)
    id = session.taskId
  }
  if (!id) return null
  const { getTask } = await import('../task-manager.js')
  const { missingIsNull } = await import('../../lib/id-ref.js')
  const task = await getTask(id).catch(missingIsNull)
  if (!task) throw new DrawingInputError(`Task not found: ${id}`, 404)
  return { id: task.id, title: task.title, project: task.project || '' }
}

function walkFiles(nodes: TreeNode[], visit: (node: TreeNode) => void): void {
  for (const node of nodes) {
    if (node.type === 'folder') walkFiles(node.children ?? [], visit)
    else visit(node)
  }
}

/** Every folder named for this task (`<title> (<id>)`), vault-relative. */
function taskFolders(nodes: TreeNode[], taskId: string, out: string[] = []): string[] {
  for (const node of nodes) {
    if (node.type !== 'folder') continue
    if (isTaskFolder(node.name, taskId)) out.push(node.path)
    else taskFolders(node.children ?? [], taskId, out)
  }
  return out
}

/** The folder a task's drawings are in: the one already named for its id, else its new one. */
export async function locateTaskFolder(task: TaskPlacement): Promise<string> {
  const expected = taskFolderFor(task)
  const { tree } = await getNotesTree()
  const found = taskFolders(tree, task.id)
  if (found.includes(expected)) return expected
  return found.sort()[0] ?? expected
}

const revisionCache = new Map<string, { mtimeMs: number; size: number; revision: string }>()

/**
 * When a drawing was made. A save replaces the scene file (write, then rename), so its own birth
 * time is its last save's. Its companion note's id is stamped once, when the drawing is made, and
 * starts with that time (`n_` + base36 ms, parse-frontmatter.ts generateNoteId): that is read first,
 * cached by the companion's mtime; a drawing without one falls back to the file's birth time.
 */
const madeCache = new Map<string, { mtimeMs: number; madeMs: number | null }>()
const NOTE_ID_TIME = /^id:\s*n_([0-9a-z]{8,9})[0-9a-z]{3}\s*$/m

async function madeMs(sceneAbs: string): Promise<number | null> {
  const md = companionPathFor(sceneAbs)
  let stat
  try {
    stat = await fsp.stat(md)
  } catch {
    return null
  }
  const hit = madeCache.get(md)
  if (hit && hit.mtimeMs === stat.mtimeMs) return hit.madeMs
  let head = ''
  try {
    const fh = await fsp.open(md, 'r')
    try {
      const buf = Buffer.alloc(512)
      const { bytesRead } = await fh.read(buf, 0, buf.length, 0)
      head = buf.toString('utf8', 0, bytesRead)
    } finally {
      await fh.close()
    }
  } catch {
    return null
  }
  const m = NOTE_ID_TIME.exec(head)
  const ms = m ? parseInt(m[1]!, 36) : NaN
  const value = Number.isFinite(ms) && ms > Date.UTC(2020, 0, 1) && ms < Date.now() + 86_400_000 ? ms : null
  madeCache.set(md, { mtimeMs: stat.mtimeMs, madeMs: value })
  return value
}

async function cachedRevision(abs: string): Promise<{ revision: string; mtimeMs: number; birthtimeMs: number } | null> {
  let stat
  try {
    stat = await fsp.lstat(abs)
  } catch {
    return null
  }
  if (!stat.isFile() || stat.size > MAX_SCENE_BYTES) return null
  const hit = revisionCache.get(abs)
  const birthtimeMs = stat.birthtimeMs > 0 ? stat.birthtimeMs : stat.mtimeMs
  if (hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) return { revision: hit.revision, mtimeMs: stat.mtimeMs, birthtimeMs }
  const bytes = await fsp.readFile(abs, 'utf-8')
  const revision = await runCodec<string>('hash', bytes, isLargeScene(bytes.length))
  revisionCache.set(abs, { mtimeMs: stat.mtimeMs, size: stat.size, revision })
  return { revision, mtimeMs: stat.mtimeMs, birthtimeMs }
}

/** For tests: forget the cached revisions. */
export function resetRevisionCache(): void {
  revisionCache.clear()
  madeCache.clear()
}

/**
 * The drawings a request names, newest first: a task's (its folders), with `within: 'project'` its
 * whole project's (the project's drawings folder and the task's own folders), or with no task every
 * drawing.
 */
export async function listDrawings(input: { taskId?: unknown; sessionId?: unknown; within?: 'task' | 'project' }): Promise<DrawingListEntry[]> {
  return (await listDrawingsIn(input)).drawings
}

/** The same, with the folder the project's drawings go in when the list is a project's. */
export async function listDrawingsIn(input: { taskId?: unknown; sessionId?: unknown; within?: 'task' | 'project' }): Promise<{ drawings: DrawingListEntry[]; projectFolder?: string }> {
  const task = await resolveDrawingTask(input)
  const { tree } = await getNotesTree()
  // A project whose name cannot be a folder lists the task's own drawings only.
  let projectFolder: string | undefined
  if (task && input.within === 'project') {
    try { projectFolder = path.posix.dirname(taskFolderFor(task)) } catch { projectFolder = undefined }
  }
  const roots = task ? [...taskFolders(tree, task.id), ...(projectFolder ? [projectFolder] : [])].map((p) => `${p}/`) : null
  const candidates: string[] = []
  walkFiles(tree, (node) => {
    if (!node.path.toLowerCase().endsWith(SCENE_EXT)) return
    if (roots && !roots.some((r) => node.path.startsWith(r))) return
    candidates.push(node.path)
  })
  const root = await realNotesRoot()
  const entries = await mapLimit(candidates, LIST_CONCURRENCY, async (rel): Promise<DrawingListEntry | null> => {
    const abs = noteAbs(rel)
    try {
      const realDir = await fsp.realpath(path.dirname(abs))
      if (realDir !== root && !isInside(realDir, root)) return null
    } catch {
      return null
    }
    const rev = await cachedRevision(abs)
    if (!rev) return null
    const taskId = taskIdOfPath(rel)
    const made = (await madeMs(abs)) ?? rev.birthtimeMs
    return { path: rel, title: titleOfScenePath(rel), revision: rev.revision, updatedAt: new Date(rev.mtimeMs).toISOString(), createdAt: new Date(made).toISOString(), ...(taskId ? { taskId } : {}) }
  })
  // Every drawing, newest first: none is hidden behind a cap.
  const drawings = entries
    .filter((e): e is DrawingListEntry => e !== null)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.path.localeCompare(b.path))
  return projectFolder ? { drawings, projectFolder } : { drawings }
}
