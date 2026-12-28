/**
 * How many file calls the paths a person waits on make for three files: config.yaml, the files of
 * ~/.ssh, and a team's guidance file. Counted, never timed.
 *
 * 2026-12-19, real use: on a host where every open of a file waited, a send waited for each of these
 * calls one after another, and GET /api/hosts/status, which reads only the config, took seconds.
 * The counts here are what each path does now; a change that adds a call on one of them fails here.
 *
 *   send       a warm person's send to a worker whose lead keeps team guidance: its hints (prepare),
 *              its queueing, and the writes its commit leaves running after the answer
 *   status     a warm GET /api/hosts/status
 *
 * What is counted: every call of a function of node:fs or node:fs/promises whose first argument is
 * one of those files, made by the server's own modules. The two modules are mocked for this
 * file's module graph (vi.mock; the real ones do the work), so a call counts however the caller
 * imported the function (the default export, a named import, fs.promises) and whatever kind it is:
 * a promise (`ssh.stat`), a synchronous call (`ssh.statSync`), a callback (`ssh.stat.callback`).
 *
 * What is NOT counted, so a change there passes here:
 *  - any other file a send touches (the task store, the session's files, the databases, the logs);
 *  - a call on a file already open (a read through a file handle or a descriptor): its open is
 *    counted, what follows is not;
 *  - a call that names one of the files in another argument than its first: only the first is
 *    looked at, so config.yaml written beside itself and renamed into place (rename(tmp, config))
 *    or copied onto (copyFile(from, config)) is not counted;
 *  - calls a package under node_modules makes, a module loaded with require(), and a child
 *    process: none of them gets the mocked modules;
 *  - after the answer, the calls on ~/.ssh: how many getConfig calls the late writes make depends
 *    on their timing.
 *
 * A ratchet a land runs for any change to the server (WATCHED below): any file there can put one
 * more of these calls on a send. Until 2026-12-20 this file was named config-read-counts, ran at
 * a land only for a change to one of its own imports, and counted only open, stat and readFile on
 * the default export of node:fs/promises.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs, { stat as statByName } from 'node:fs/promises'
import fsSync, { statSync as statSyncByName } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import express from 'express'
import request from 'supertest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { isolateFromRealSsh, type SshIsolation } from '../helpers/isolate-ssh.js'
import { landReach } from '../helpers/land-reach.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-send-io-counts'))

/** The count, kept where the mocks of the fs modules (hoisted above every import) can reach it. */
const io = vi.hoisted(() => {
  const state = {
    on: false,
    counts: {} as Record<string, number>,
    /** Which of the three files a path is; set once the fixture's paths are known. */
    kindOf: ((): string | null => null) as (p: string) => string | null,
  }
  /** A file: URL's path as the file system has it: its pathname keeps a space or a letter outside ASCII percent-encoded. */
  const pathOfUrl = (url: URL): string => { try { return decodeURIComponent(url.pathname) } catch { return url.pathname } }
  const note = (fn: string, first: unknown): void => {
    if (!state.on) return
    const p = typeof first === 'string' ? first : first instanceof URL ? pathOfUrl(first) : Buffer.isBuffer(first) ? first.toString() : null
    const kind = p === null ? null : state.kindOf(p)
    if (kind) state.counts[`${kind}.${fn}`] = (state.counts[`${kind}.${fn}`] ?? 0) + 1
  }
  /**
   * The same module, each of its functions noting its call before the real one runs. `nameOf`
   * names a call in the count. A function keeps what hangs on it (realpath.native, the promisify
   * form); the classes (Stats, Dirent, ReadStream) are left as they are.
   */
  const counting = <T extends Record<string, unknown>>(real: T, nameOf: (fn: string) => string): T => {
    const out: Record<string, unknown> = { ...real }
    for (const [k, f] of Object.entries(real)) {
      if (typeof f !== 'function' || /^[A-Z]/.test(k)) continue
      const fn = f as (...a: unknown[]) => unknown
      const name = nameOf(k)
      const wrapped = (...a: unknown[]): unknown => { note(name, a[0]); return fn.apply(real, a) }
      for (const key of Reflect.ownKeys(fn)) {
        if (key !== 'length' && key !== 'name' && key !== 'prototype') Object.defineProperty(wrapped, key, Object.getOwnPropertyDescriptor(fn, key)!)
      }
      out[k] = wrapped
    }
    return out as T
  }
  return { state, counting }
})

vi.mock('node:fs', async (orig) => {
  const real = await orig<typeof import('node:fs')>()
  const promises = io.counting(real.promises as unknown as Record<string, unknown>, (fn) => fn)
  // A callback form shares its name with the promise form: it is counted apart.
  const wrapped = { ...io.counting(real as unknown as Record<string, unknown>, (fn) => (fn.endsWith('Sync') || !(fn in real.promises) ? fn : `${fn}.callback`)), promises }
  return { ...wrapped, default: wrapped }
})
vi.mock('node:fs/promises', async (orig) => {
  const wrapped = io.counting(await orig<Record<string, unknown>>(), (fn) => fn)
  return { ...wrapped, default: wrapped }
})

import { CONFIG_FILE, WALNUT_HOME } from '../../src/constants.js'
import { addTask, updateTask } from '../../src/core/task-manager.js'
import { createSessionRecord, getSessionByClaudeId } from '../../src/core/session-tracker.js'
import { prepareHintedSend } from '../../src/core/hints/hint-send.js'
import { sendMessageToSession } from '../../src/core/session-message-queue.js'
import { allFilingsSettled } from '../../src/core/org/thread-filings.js'
import { readUserAsks } from '../../src/core/sessions/user-asks.js'
import { guidanceFileOf } from '../../src/core/org/reflection/guidance-file.js'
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
let ssh: SshIsolation
let workerId = ''
let leadId = ''
let stopWatch = (): void => {}

/** Which of the three files a path is: config.yaml, ~/.ssh or a file or folder in it (not ~/.sshrc beside it), the lead's guidance file. */
function kindOf(p: string): Kind | null {
  const at = path.resolve(p)
  if (at === path.resolve(CONFIG_FILE)) return 'config'
  const sshDir = path.resolve(ssh.home, '.ssh')
  if (at === sshDir || at.startsWith(`${sshDir}${path.sep}`)) return 'ssh'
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
  io.state.kindOf = kindOf
})

afterAll(async () => {
  stopWatch()
  _setConfigMemoryForTest(null)
  _setStampSettledForTest(null)
  io.state.on = false
  io.state.kindOf = () => null
  ssh.restore()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

/** The calls `fn` makes, by file and fs function (only the non-zero ones). */
async function countOf(fn: () => Promise<unknown>): Promise<Record<string, number>> {
  io.state.counts = {}
  io.state.on = true
  try { await fn() } finally { io.state.on = false }
  return io.state.counts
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
    // No synchronous call and no callback one is made on any of the three files.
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

describe('the count', () => {
  it('sees a call on one of the three files however it is made, and no call on another file', async () => {
    const counted = await countOf(async () => {
      await fs.stat(CONFIG_FILE)
      await statByName(CONFIG_FILE)
      await fsSync.promises.stat(CONFIG_FILE)
      statSyncByName(CONFIG_FILE)
      fsSync.existsSync(path.join(ssh.home, '.ssh', 'config'))
      await new Promise<void>((done) => fsSync.stat(guidanceFileOf(leadId), () => done()))
      await fs.readFile(new URL(`file://${guidanceFileOf(leadId)}`), 'utf8')
      // Not one of the three: the folder config.yaml is in.
      await fs.stat(path.dirname(CONFIG_FILE))
      fsSync.statSync(WALNUT_HOME)
    })
    expect(counted).toEqual({ 'config.stat': 3, 'config.statSync': 1, 'ssh.existsSync': 1, 'guidance.stat.callback': 1, 'guidance.readFile': 1 })
  })

  it('takes ~/.ssh for the folder and what is in it, not for a file beside it whose name starts the same', async () => {
    const counted = await countOf(async () => {
      fsSync.existsSync(path.join(ssh.home, '.ssh'))
      fsSync.existsSync(path.join(ssh.home, '.ssh', 'conf.d', 'shed'))
      fsSync.existsSync(path.join(ssh.home, '.sshrc'))
      fsSync.existsSync(path.join(ssh.home, '.ssh-agent', 'socket'))
    })
    expect(counted['ssh.existsSync'], 'the folder and the file in it, and neither of the two beside it').toBe(2)
  })

  it('reads a file: URL as the path it names, also where the URL writes a space as %20', async () => {
    const real = io.state.kindOf
    // A fixture path has no space in it: for this one call, the file is the one whose name has.
    io.state.kindOf = (p) => (p === '/an orchard/config.yaml' ? 'config' : null)
    try {
      expect(await countOf(async () => { fsSync.existsSync(pathToFileURL('/an orchard/config.yaml')) })).toEqual({ 'config.existsSync': 1 })
    } finally { io.state.kindOf = real }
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
