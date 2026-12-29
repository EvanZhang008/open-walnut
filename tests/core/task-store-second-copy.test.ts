/**
 * A plugin's bundle holds the task store's code of its own (integration-loader.ts bundles the plugin with every core
 * module it imports), so a server's process can run two copies of it on one file. Only the server's own copy was put in
 * server mode; the plugin's scanned every row at its open and read the whole table on the server's loop, at its first
 * read and again after each write of the server's (2026-12-28 and 12-29: up to 0.8 s at a time). Here the second copy is
 * the module graph loaded again: it opens, loads and reloads off the loop because the process is a server, and in a
 * process that is none (a CLI command) nothing of that is armed. A temp home; invented tasks.
 */
import fsp from 'node:fs/promises'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { inServerProcess } from '../../src/lib/server-process.js'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-task-store-second-copy'))

type Copy = {
  tasks: typeof import('../../src/core/task-manager.js')
  db: typeof import('../../src/core/task-db.js')
  links: typeof import('../../src/core/task-remote-links.js')
  sessions: typeof import('../../src/core/session-tracker.js')
  sessionDb: typeof import('../../src/core/session-db.js')
}
const copies: Copy[] = []

/** A copy of the store's modules with a state of its own, as a plugin's bundle has. */
async function newCopy(): Promise<Copy> {
  vi.resetModules()
  const copy = {
    tasks: await import('../../src/core/task-manager.js'),
    db: await import('../../src/core/task-db.js'),
    links: await import('../../src/core/task-remote-links.js'),
    sessions: await import('../../src/core/session-tracker.js'),
    sessionDb: await import('../../src/core/session-db.js'),
  }
  // Its hourly full compare would open the file again after a case closed it.
  copy.tasks._setFullCompareForTesting(null)
  copies.push(copy)
  return copy
}

async function clear(): Promise<void> {
  for (const c of copies.splice(0)) {
    c.db.closeDb(); c.tasks._resetForTesting(); c.db._resetRowRepairsForTesting()
    c.sessionDb.closeDb(); c.sessions._resetSessionTrackerForTesting()
  }
  const { WALNUT_HOME } = await import('../../src/constants.js')
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
}

/** The server's copy with two tasks, one of them left with a row a repair would rewrite. */
async function firstCopy(server: boolean): Promise<Copy> {
  const own = await newCopy()
  if (server) own.tasks.enterTaskStoreServerMode()
  await own.tasks.addTask({ title: 'Water the beds', project: 'Garden' })
  await own.tasks.addTask({ title: 'Paint the gate', project: 'Garden' })
  await own.tasks.listTasks()
  own.db.getDb()!.prepare("UPDATE tasks SET updated_at = NULL WHERE title = 'Paint the gate'").run()
  return own
}
const unrepaired = (c: Copy) => (c.db.getDb()!.prepare('SELECT COUNT(*) AS n FROM tasks WHERE updated_at IS NULL').get() as { n: number }).n
const titles = async (c: Copy) => (await c.tasks.listTasks()).map((t) => t.title).sort()

describe('a second copy of the task store in one process', () => {
  beforeEach(clear)
  afterAll(clear)

  it('in a server: its open repairs nothing on the loop, its first load goes through a worker, and it reads what the server wrote since from the change log', async () => {
    const own = await firstCopy(true), second = await newCopy()
    expect(inServerProcess()).toBe(true)
    // As the plugin's first use of the store was: a look at a remote link, which opens the file with no init.
    expect(second.links.isRemoteIdBlocked('jira', 'GARDEN-1')).toBe(false)
    expect(unrepaired(second)).toBe(1)

    expect(await titles(second)).toEqual(['Paint the gate', 'Water the beds'])
    expect(second.tasks._storeStatsForTesting()).toMatchObject({ inPlaceLoads: 0, offThreadLoads: 1 })

    await own.tasks.addTask({ title: 'Mend the fence', project: 'Garden' })
    expect(await titles(second)).toEqual(['Mend the fence', 'Paint the gate', 'Water the beds'])
    expect(second.tasks._storeStatsForTesting()).toMatchObject({ inPlaceLoads: 0, offThreadLoads: 1, catchUps: 1 })

    // The session store's copy reads its rows on a worker too.
    await second.sessions.listSessions()
    expect(second.sessions._sessionStoreStatsForTesting()).toMatchObject({ offThreadLoads: 1 })

    // And the other way: what the plugin writes is what the server reads.
    await second.tasks.addTask({ title: 'Sow the peas', project: 'Garden' })
    expect(await titles(own)).toEqual(['Mend the fence', 'Paint the gate', 'Sow the peas', 'Water the beds'])
    expect(own.tasks._storeStatsForTesting().inPlaceLoads).toBe(0)
  })

  it('in a process that is no server: its open repairs the rows and it loads in place, as before', async () => {
    await firstCopy(false)
    const second = await newCopy()
    expect(inServerProcess()).toBe(false)
    expect(unrepaired(second)).toBe(0)
    expect(await titles(second)).toEqual(['Paint the gate', 'Water the beds'])
    expect(second.tasks._storeStatsForTesting()).toMatchObject({ inPlaceLoads: 1, offThreadLoads: 0 })
  })
})
