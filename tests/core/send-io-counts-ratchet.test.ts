/**
 * How many file calls the paths a person waits on make for config.yaml, ~/.ssh/config and a team's
 * guidance file, counted with spies on node:fs/promises (never timed).
 *
 * 2026-12-19, real use: on a host where every open of a file waited, a send waited for each of these
 * calls one after another, and GET /api/hosts/status, which reads only the config, took seconds.
 * The counts here are what each path does now; a change that adds a call on one of them fails here.
 *
 *   send       a warm person's send to a worker whose lead keeps team guidance: its hints (prepare),
 *              its queueing, and the writes its commit leaves running after the answer
 *   status     a warm GET /api/hosts/status
 *
 * A ratchet a land runs for any change to the server (WATCHED below): any file there can put one
 * more file call on a send. Until 2026-12-20 this file was named config-read-counts and ran at a
 * land only for a change to one of its own imports.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import express from 'express'
import request from 'supertest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { isolateFromRealSsh, type SshIsolation } from '../helpers/isolate-ssh.js'
import { landReach } from '../helpers/land-reach.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-send-io-counts'))

import { CONFIG_FILE, WALNUT_HOME } from '../../src/constants.js'
import { addTask, updateTask } from '../../src/core/task-manager.js'
import { createSessionRecord, getSessionByClaudeId } from '../../src/core/session-tracker.js'
import { prepareHintedSend } from '../../src/core/hints/hint-send.js'
import { sendMessageToSession } from '../../src/core/session-message-queue.js'
import { allFilingsSettled } from '../../src/core/org/thread-filings.js'
import { readUserAsks } from '../../src/core/sessions/user-asks.js'
import { guidanceFileOf } from '../../src/core/org/reflection/records.js'
import { hostsRouter } from '../../src/web/routes/hosts.js'
import { _setConfigMemoryForTest, startConfigMemoryWatch } from '../../src/core/config-memory.js'
import { _setStampSettledForTest } from '../../src/core/file-stamp.js'

const SID = '6b2d8f3e-4c5a-4b7f-8d9e-8f7a6b5c4d3e'

/**
 * The tree whose every change this file is run for at a land. The land's guard check reaches a
 * ratchet by the paths its source names in quotes (tests/helpers/land-reach.ts), and a whole top
 * directory reaches every file under it: this name is what does that, so it stays a quoted word.
 */
const WATCHED = 'src'

type Kind = 'config' | 'ssh' | 'guidance'
type Fn = 'open' | 'stat' | 'readFile'
let counting = false
let counts: Record<string, number> = {}
let ssh: SshIsolation
let workerId = ''
let leadId = ''
let stopWatch = (): void => {}

function kindOf(p: string): Kind | null {
  const at = path.resolve(p)
  if (at === path.resolve(CONFIG_FILE)) return 'config'
  if (at.startsWith(path.join(ssh.home, '.ssh'))) return 'ssh'
  if (leadId && at === path.resolve(guidanceFileOf(leadId))) return 'guidance'
  return null
}

beforeAll(async () => {
  // As on the leader server: the config watch vouches for the kept config text (config-memory.ts), and
  // its polls never move it here (no edit is made outside). The files were written a moment ago.
  _setConfigMemoryForTest('watch', { settledMs: 0 })
  stopWatch = startConfigMemoryWatch(60 * 60_000)
  // The ssh scan and the guidance text keep only a file changed 2 s before (file-stamp.ts): these were
  // written a moment ago, and nothing edits them while counted.
  _setStampSettledForTest(0)
  ssh = isolateFromRealSsh()
  // A config that includes another file: each stat of the scan cache is one call.
  await fs.mkdir(path.join(ssh.home, '.ssh', 'conf.d'), { recursive: true })
  await fs.writeFile(path.join(ssh.home, '.ssh', 'config'), 'Include conf.d/*\nHost garden\n  HostName garden.example.test\n')
  await fs.writeFile(path.join(ssh.home, '.ssh', 'conf.d', 'shed'), 'Host shed\n  HostName shed.example.test\n')
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(path.dirname(CONFIG_FILE), { recursive: true })
  await fs.writeFile(CONFIG_FILE, 'org:\n  enabled: true\n')
  leadId = (await addTask({ title: 'Orchard lead', project: 'Orchard', source: 'local', org_role: 'lead' } as never)).task.id
  workerId = (await addTask({ title: 'Prune the pears', project: 'Orchard', parent_task_id: leadId })).task.id
  await updateTask(workerId, { threads_on: true })
  await fs.mkdir(path.dirname(guidanceFileOf(leadId)), { recursive: true })
  await fs.writeFile(guidanceFileOf(leadId), '- Water before noon, never in the heat.\n')
  await createSessionRecord(SID, workerId, 'Orchard', WALNUT_HOME)
  for (const fn of ['open', 'stat', 'readFile'] as const) {
    const real = (fs[fn] as (...a: unknown[]) => Promise<unknown>).bind(fs)
    vi.spyOn(fs, fn as 'stat').mockImplementation((async (...args: unknown[]) => {
      const kind = counting ? kindOf(String(args[0])) : null
      if (kind) counts[`${kind}.${fn}`] = (counts[`${kind}.${fn}`] ?? 0) + 1
      return real(...args)
    }) as never)
  }
})

afterAll(async () => {
  stopWatch()
  _setConfigMemoryForTest(null)
  _setStampSettledForTest(null)
  vi.restoreAllMocks()
  ssh.restore()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

/** The calls `fn` makes, by kind and fs function (only the non-zero ones). */
async function countOf(fn: () => Promise<unknown>): Promise<Record<string, number>> {
  counts = {}
  counting = true
  try { await fn() } finally { counting = false }
  return counts
}

/** A person's send as the route runs it (web/routes/session-chat.ts): hints, queueing, then the commit. */
async function personSend(text: string): Promise<{ prepare: Record<string, number>; queue: Record<string, number>; afterAnswer: Record<string, number> }> {
  let prepared!: Awaited<ReturnType<typeof prepareHintedSend>>
  const prepare = await countOf(async () => { prepared = await prepareHintedSend(SID, await getSessionByClaudeId(SID), text, { sentBy: 'person' }) })
  const queue = await countOf(() => sendMessageToSession(SID, text, {
    source: 'ui', taskId: workerId, enqueueMessage: prepared.enqueueText, hinted: true, ...(prepared.rowId ? { messageId: prepared.rowId } : {}),
  }))
  // The commit answers at once; the thread filing and the ask it owes are written after (not awaited there).
  const afterAnswer = await countOf(async () => {
    await prepared.commit()
    await allFilingsSettled()
    await vi.waitFor(async () => {
      expect((await readUserAsks(workerId)).asks.map((a) => a.text)).toContain(text)
    }, { timeout: 10_000, interval: 20 })
  })
  return { prepare, queue, afterAnswer }
}

/** `counts` without the keys that start with `prefix`. */
const without = (counts: Record<string, number>, prefix: string) => Object.fromEntries(Object.entries(counts).filter(([k]) => !k.startsWith(prefix)))

const app = express().use('/api/hosts', hostsRouter)

describe('file calls on the paths a person waits on', () => {
  it('a warm person\'s send', async () => {
    await personSend('Prune the north row first')
    const counted = await personSend('Then the south row')
    // Its config reads are the kept ones (config-kept.ts: the hints' settings, the letter language, the
    // threads switches), so config.yaml is not opened. The hints' five getConfig calls share one check of
    // ~/.ssh/config's scan in their read scope: a stat of each file it read (the config, the include's
    // folder and file), together. The guidance file is stat'd, and read only when it changed. After the
    // answer, how many getConfig calls the writes make (each three ssh stats) depends on their timing.
    expect({ ...counted, afterAnswer: without(counted.afterAnswer, 'ssh.') }).toEqual({
      prepare: { 'ssh.stat': 3, 'guidance.stat': 1 },
      queue: {},
      afterAnswer: {},
    })
  })

  it('a warm GET /api/hosts/status', async () => {
    expect((await request(app).get('/api/hosts/status')).status).toBe(200)
    const counted = await countOf(async () => { expect((await request(app).get('/api/hosts/status')).status).toBe(200) })
    // One kept getConfig (config-kept.ts): config.yaml from memory, the ssh scan's three files stat'd once.
    expect(counted).toEqual({ 'ssh.stat': 3 })
  })
})

describe('a land that changes the server runs this file', () => {
  it('for a file this test never imports, anywhere under the watched tree', () => {
    for (const changed of [`${WATCHED}/core/a-file-added-tomorrow.ts`, `${WATCHED}/providers/deep/inside/another.ts`, `${WATCHED}/cli.ts`]) {
      expect(landReach(import.meta.filename, changed), changed).toBe('broad')
    }
  })

  it('by that name alone: a change outside the tree does not reach it', () => {
    // No other tree is named in quotes here: such a name would itself be one the land reads.
    expect(landReach(import.meta.filename, 'bin/a-launcher.js')).toBeNull()
  })
})
