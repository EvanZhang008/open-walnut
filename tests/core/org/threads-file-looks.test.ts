/**
 * A read of a node takes a recent look at its JSON file instead of looking again (threads-file-looks.ts).
 *
 * 2026-12-15, the Mac after a wake: the passes that read every node (owed waits, the threads above,
 * the follow pass, the status passes) looked at each node's file on every read: 143,526 row reads of
 * thread_nodes, as many stats and 472 reads of the folder in ten minutes, about 250 nodes read once
 * a second, for files nothing had touched.
 *
 * With the window on (its production value), in the database store:
 *   1. Twenty passes over every node look at each file once, and list the folder once.
 *   2. A file changed outside is taken in once the window is over.
 *   3. A write of a node always looks: a file changed outside a moment ago is taken in first.
 *   4. The version mark of a node (threadsVersion) moves for an outside change once the window is over.
 *   5. A file deleted while the folder's listing is kept: the node is still listed and read from the
 *      database, and its file is written again once the window is over.
 *   6. A pass in one read scope (read-scope.ts) whose prefetch sends every node's stat at once: within
 *      the window it stats nothing, and after it each file once, prefetch and reads together.
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-threads-file-looks'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting, useThreadsDb } from '../../../src/core/org/threads-backend.js'
import { _setThreadsExportEveryForTesting, flushThreadsExports } from '../../../src/core/org/threads-sync.js'
import { _setThreadFileLookFreshForTesting } from '../../../src/core/org/threads-file-looks.js'
import { openNodeThread, prefetchThreadReads, readThreads, threadTaskIds, threadsVersion, writeThreadsFor } from '../../../src/core/org/threads-store.js'
import { withReadScope } from '../../../src/core/read-scope.js'
import { _resetJsonKeptForTesting } from '../../../src/utils/json-kept.js'

const NODES = ['node-orchard', 'node-marina', 'node-acme']
const LOOK_MS = 5_000
const threadsDir = () => path.join(WALNUT_HOME, 'org', 'threads')
const fileOf = (node: string) => path.join(threadsDir(), `${node}.json`)

/** The stats of node files and the listings of their folder from here on. */
function countLooks(): { stats: () => number; listings: () => number } {
  const realStat = fsp.stat.bind(fsp)
  const realReaddir = fsp.readdir.bind(fsp)
  let stats = 0
  let listings = 0
  vi.spyOn(fsp, 'stat').mockImplementation(((p: fs.PathLike, ...rest: unknown[]) => {
    if (String(p).startsWith(threadsDir() + path.sep) && String(p).endsWith('.json')) stats++
    return (realStat as (...a: unknown[]) => unknown)(p, ...rest)
  }) as typeof fsp.stat)
  vi.spyOn(fsp, 'readdir').mockImplementation(((p: fs.PathLike, ...rest: unknown[]) => {
    if (String(p) === threadsDir()) listings++
    return (realReaddir as (...a: unknown[]) => unknown)(p, ...rest)
  }) as typeof fsp.readdir)
  return { stats: () => stats, listings: () => listings }
}

/** An older build's write of the file, or a sync pull's: the first thread's title. */
async function retitleOutside(node: string, title: string): Promise<void> {
  const raw = JSON.parse(fs.readFileSync(fileOf(node), 'utf8')) as { threads: Array<{ title: string }> }
  raw.threads[0]!.title = title
  await fsp.writeFile(fileOf(node), JSON.stringify(raw, null, 2) + '\n')
}

async function seed(): Promise<void> {
  for (const node of NODES) {
    await openNodeThread(node, { title: `Plan the ${node} rollout`, text: `Plan the ${node} rollout before spring`, from: 'node', state: 'answered', reply: 'Planned, ahead of spring.' }, 'human')
  }
  await flushThreadsExports()
  for (const node of NODES) expect(fs.existsSync(fileOf(node))).toBe(true)
}

/** One pass of a reader of every node, as the owed waits and the threads above run. */
async function pass(): Promise<void> {
  for (const node of await threadTaskIds()) await readThreads(node)
}

beforeEach(async () => {
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  vi.restoreAllMocks()
  _resetJsonKeptForTesting()
  _setThreadsExportEveryForTesting(0)
  _resetThreadsBackendForTesting(true)
  expect(await useThreadsDb()).toBe(true)
  _setThreadFileLookFreshForTesting(LOOK_MS)
})
afterEach(() => { vi.restoreAllMocks() })
afterAll(async () => {
  _setThreadFileLookFreshForTesting(undefined)
  _setThreadsExportEveryForTesting(undefined)
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('a read of a node takes a recent look at its file', () => {
  it('twenty passes over every node look at each file once and list the folder once (each read looked before)', async () => {
    await seed()
    const looks = countLooks()
    for (let i = 0; i < 20; i++) await pass()
    expect(looks.stats()).toBeLessThanOrEqual(NODES.length)
    expect(looks.listings()).toBeLessThanOrEqual(1)
    expect((await threadTaskIds()).sort()).toEqual([...NODES].sort())
  })

  it('a file changed outside is taken in once the window is over', async () => {
    await seed()
    await pass()
    await retitleOutside('node-marina', 'Retitled by an older build')
    expect((await readThreads('node-marina')).threads[0]?.title).toBe('Plan the node-marina rollout')
    const later = Date.now() + LOOK_MS + 1_000
    vi.spyOn(Date, 'now').mockReturnValue(later)
    expect((await readThreads('node-marina')).threads[0]?.title).toBe('Retitled by an older build')
  })

  it('the version mark keeps within the window and moves for an outside change after it', async () => {
    await seed()
    await pass()
    const before = await threadsVersion('node-marina')
    await retitleOutside('node-marina', 'Retitled by an older build')
    expect(await threadsVersion('node-marina')).toBe(before)
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + LOOK_MS + 1_000)
    expect(await threadsVersion('node-marina')).not.toBe(before)
    expect((await readThreads('node-marina')).threads[0]?.title).toBe('Retitled by an older build')
  })

  it('a file deleted while the listing is kept: still listed and read, and written again after the window', async () => {
    await seed()
    await pass()
    fs.rmSync(fileOf('node-acme'))
    expect(await threadTaskIds()).toContain('node-acme')
    expect((await readThreads('node-acme')).threads[0]?.title).toBe('Plan the node-acme rollout')
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + LOOK_MS + 1_000)
    expect(await threadTaskIds()).toContain('node-acme')
    expect((await readThreads('node-acme')).threads[0]?.title).toBe('Plan the node-acme rollout')
    vi.restoreAllMocks()
    await flushThreadsExports()
    expect(fs.existsSync(fileOf('node-acme'))).toBe(true)
  })

  it('a scoped pass with its prefetch stats nothing within the window and each file once after it', async () => {
    await seed()
    await pass()
    const looks = countLooks()
    const scopedPass = () => withReadScope(async () => {
      await prefetchThreadReads(NODES)
      await pass()
    })
    await scopedPass()
    expect(looks.stats()).toBe(0)
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + LOOK_MS + 1_000)
    await scopedPass()
    expect(looks.stats()).toBe(NODES.length)
  })

  it('a write of a node always looks: a file changed outside a moment ago is taken in before its step', async () => {
    await seed()
    await pass()
    await retitleOutside('node-acme', 'Retitled by a sync pull')
    const seen = await writeThreadsFor('node-acme', (cur) => ({ file: cur, out: cur.threads[0]?.title }))
    expect(seen).toBe('Retitled by a sync pull')
    expect((await readThreads('node-acme')).threads[0]?.title).toBe('Retitled by a sync pull')
  })
})
