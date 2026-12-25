/**
 * A follower's copy of a task carries its MEMORY.md in both layouts of the artifacts folder
 * (src/core/artifacts/node-memory.ts replicaRows).
 *
 * 2026-12-09: with the notes and artifacts in one tree by project, a task's memory lives in its
 * project's folder, and the rows sent to the followers were built from the `nodes/` folder alone,
 * which is empty there. No row carried a memory, so while the leader was away every session on a
 * host read its own MEMORY.md as empty (agent_memory_read: "is empty", for a memory of 12,000
 * characters). The same class as the 2026-12-07 store that read only `nodes/`.
 *
 * The class guard at the end reads the source: every line that names the `nodes` folder is in a
 * placed file, with why it is right in the one tree too. A new line fails until it is placed.
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { stripComments } from '../../helpers/source-files.js'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-node-memory-replica-rows'))

const ROOT = path.resolve(__dirname, '../../..')

async function taskWithMemory(project: string, text: string, byProject: boolean) {
  const paths = await import('../../../src/core/artifacts/paths.js')
  const homes = await import('../../../src/core/artifacts/unify/task-homes.js')
  const tm = await import('../../../src/core/task-manager.js')
  const { task } = await tm.addTask({ title: `Lead of ${project}`, project })
  if (byProject) {
    paths.setArtifactsByProject(true)
    homes.loadTaskHomes(paths.artifactsDir(), [{ id: task.id, project }])
  }
  const { changeNodeMemory } = await import('../../../src/core/artifacts/node-memory.js')
  await changeNodeMemory(task.id, () => ({ text, at: new Date().toISOString() }))
  return { task, file: paths.memoryCopyOf(task.id) }
}

afterEach(async () => {
  const paths = await import('../../../src/core/artifacts/paths.js')
  const homes = await import('../../../src/core/artifacts/unify/task-homes.js')
  paths.setArtifactsByProject(false)
  homes.clearTaskHomes()
})

describe('the rows a follower gets carry each task\'s MEMORY.md', () => {
  it('in the one tree by project, where the memory is in its project\'s folder', async () => {
    const { task, file } = await taskWithMemory('Acme', '- the open item of this lead', true)
    expect(file).toContain(path.join('projects', 'Acme', 'memory', task.id))
    const { replicaRows } = await import('../../../src/core/artifacts/node-memory.js')
    const other = { id: 'no-memory-task' }
    const rows = await replicaRows([task, other])
    expect((rows[0] as { agent_memory?: { text: string } }).agent_memory?.text).toBe('- the open item of this lead')
    // A task with no memory is passed on as it is.
    expect(rows[1]).toBe(other)
  })

  it('in the layout by task id', async () => {
    const { task, file } = await taskWithMemory('Marina', '- a reminder', false)
    expect(file).toContain(path.join('nodes', task.id))
    const { replicaRows } = await import('../../../src/core/artifacts/node-memory.js')
    const [row] = await replicaRows([task])
    expect((row as { agent_memory?: { text: string } }).agent_memory?.text).toBe('- a reminder')
  })
})

describe('a memory that cannot be read for a moment is not sent as none', () => {
  it('a failed read keeps the row as it was last sent, and the next round reads again', async () => {
    const { task } = await taskWithMemory('Acme', '- kept through a failed read', true)
    const { replicaRows } = await import('../../../src/core/artifacts/node-memory.js')
    const [sent] = await replicaRows([task])
    expect((sent as { agent_memory?: { text: string } }).agent_memory?.text).toBe('- kept through a failed read')
    const real = fsp.stat
    const stat = vi.spyOn(fsp, 'stat').mockImplementation(async (file, ...rest) => {
      if (String(file).endsWith('MEMORY.md')) throw Object.assign(new Error('EMFILE: too many open files'), { code: 'EMFILE' })
      return (real as (...a: unknown[]) => Promise<fs.Stats>)(file, ...rest)
    })
    try {
      // Before: the row went out without its memory, and stayed so until the file changed.
      expect((await replicaRows([task]))[0]).toBe(sent)
    } finally { stat.mockRestore() }
    expect((await replicaRows([task]))[0]).toBe(sent)
  })

  it('a listing that fails keeps every row as it was last sent', async () => {
    const { task } = await taskWithMemory('Acme', '- kept through a failed listing', true)
    const { replicaRows } = await import('../../../src/core/artifacts/node-memory.js')
    const [sent] = await replicaRows([task])
    const real = fsp.readdir
    const readdir = vi.spyOn(fsp, 'readdir').mockImplementation((async (dir: unknown, ...rest: unknown[]) => {
      if (String(dir).endsWith(path.join('Acme', 'memory'))) throw Object.assign(new Error('EIO: i/o error'), { code: 'EIO' })
      return (real as (...a: unknown[]) => Promise<string[]>)(dir, ...rest)
    }) as typeof fsp.readdir)
    try {
      expect((await replicaRows([task]))[0]).toBe(sent)
    } finally { readdir.mockRestore() }
  })

  it('a memory that was removed is sent as none', async () => {
    const { task, file } = await taskWithMemory('Acme', '- soon gone', true)
    const { replicaRows } = await import('../../../src/core/artifacts/node-memory.js')
    await replicaRows([task])
    await fsp.rm(file)
    expect((await replicaRows([task]))[0]).toBe(task)
  })
})

describe('a read answered from a copy of the task says so', () => {
  /** The op over a fake server: the two routes it reads. */
  const read = async (memory: unknown, more: Record<string, unknown>, folder: Record<string, unknown>) => {
    const call = async (_m: string, p: string) => p.endsWith('/agent-memory')
      ? { task_id: 't-1', title: 'Lead of Acme', memory, chars: 0, soft_limit: 12000, limit: 20000, ...more }
      : p.endsWith('/memory-files') ? folder : { task: { id: 't-1' } }
    // Loaded here: the ops read the constants this file mocks.
    const { getOp } = await import('../../../src/ops/index.js')
    return await getOp('agent_memory_read')!.handler({ task: 't-1' }, call as never, undefined as never) as Record<string, unknown>
  }

  it('a copy with no memory is not called empty, and its missing notes are named', async () => {
    const a = await read(null, { from_copy: true }, { files: [], not_held: true })
    expect(String(a.outcome)).toContain('copy of "Lead of Acme" holds no MEMORY.md')
    expect(String(a.outcome)).not.toContain('is empty.')
    expect(String(a.next)).toContain('never rewrite it from this answer')
    expect(a.files_not_held).toBe(true)
  })

  it('a copy that holds the memory says where it was read and that the notes are not held', async () => {
    const a = await read({ text: '- one line', at: '2026-01-02T03:04:05.000Z' }, { from_copy: true, chars: 10 }, { files: [], not_held: true })
    expect(String(a.outcome)).toContain('10 of 20k characters')
    expect(String(a.outcome)).toContain('this machine\'s copy of the task')
    expect(String(a.outcome)).toContain('not held here')
  })

  it('the leader\'s own answer reads as before', async () => {
    const a = await read(null, {}, { files: [] })
    expect(a.outcome).toBe('MEMORY.md of "Lead of Acme" is empty.')
    expect(a.files_not_held).toBeUndefined()
  })
})

describe('every source line that names the nodes folder is right in the one tree too', () => {
  /** File -> how many lines name it, and why each is right when the artifacts are by project. */
  const PLACED: Record<string, { lines: number; why: string }> = {
    'src/core/artifacts/paths.ts': { lines: 1, why: 'the layout itself: nodes/<id> only when not by project' },
    'src/core/artifacts/node-memory.ts': { lines: 1, why: 'nodeMemoryIds: the nodes folder only when not by project, else the tree\'s memory folders' },
    'src/core/artifacts/rollback.ts': { lines: 1, why: 'refuses first while the one tree exists (.unified.json)' },
    'src/core/artifacts/unify/migrate-unified.ts': { lines: 2, why: 'the old folders the move into the one tree takes in, and the old path of a link it rewrites' },
    'src/core/artifacts/unify/layout.ts': { lines: 4, why: 'the move\'s own rules: from nodes/<id>/ to the tree' },
    'src/core/artifacts/unify/old-places.ts': { lines: 1, why: 'reads a path an old note names, to say where it went' },
    'src/core/replication/host-private.ts': { lines: 1, why: 'keptVaultFolders answers none first when by project' },
    'src/core/host-replica.ts': { lines: 1, why: 'vaultHoldsTaskFolders answers false first when by project' },
    'src/core/org/thread-one-shape-run.ts': { lines: 1, why: 'no folder: a field of its own run.json, the threads\' nodes a dry run counted' },
    'src/web/routes/thread-one-shape-v1.ts': { lines: 2, why: 'no folder: the request field that lists node ids' },
    'scripts/reflection-replay.mjs': { lines: 1, why: 'KNOWN WRONG in the one tree, not fixed here: a replay tool run by hand that reads a home by task id and finds no guidance or memory there' },
  }
  /** `nodes` as a path part in a string: 'nodes', "nodes/...", `nodes/${id}`; a route like /org/nodes/:id is another thing. */
  const NAMED = /(['"`])nodes(?:\1|\/)/
  const walk = (dir: string, out: string[] = []): string[] => {
    for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
      const rel = `${dir}/${e.name}`
      if (e.isDirectory()) { if (e.name !== 'node_modules') walk(rel, out) }
      else if (/\.(ts|tsx|mjs|cjs|js)$/.test(rel)) out.push(rel)
    }
    return out
  }

  it('lists them, a new one included', () => {
    const found: Record<string, number> = {}
    for (const rel of [...walk('src'), ...walk('scripts')]) {
      // Comments out: a word in a comment reads no folder.
      const n = stripComments(fs.readFileSync(path.join(ROOT, rel), 'utf8')).split('\n').filter((line) => NAMED.test(line)).length
      if (n) found[rel] = n
    }
    const placed = Object.fromEntries(Object.entries(PLACED).map(([file, p]) => [file, p.lines]))
    expect(found, 'a new reader of the nodes folder: in the one tree by project it holds nothing; use nodeMemoryIds or memoryCopyOf, or place it here with why it is right').toEqual(placed)
  })

  it('the pattern takes each way of writing the folder, and leaves a route alone', () => {
    for (const line of ["path.join(root, 'nodes')", 'path.join(root, "nodes", id)', "'nodes/' + id", '`nodes/${id}/MEMORY.md`']) expect(NAMED.test(line), line).toBe(true)
    for (const line of ["router.put('/org/nodes/:id', h)", 'const nodes = tree.nodes', "'memory/nodes-of-a-tree'"]) expect(NAMED.test(line), line).toBe(false)
  })
})
