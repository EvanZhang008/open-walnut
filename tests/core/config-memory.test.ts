/**
 * config.yaml's text kept in memory between reads (src/core/config-memory.ts), and who may take it:
 * only a kept read (getConfigKept, src/core/config-kept.ts, and a switch made with `kept`). Every
 * other read reads the file, as before the memory, and drops a kept text it finds is not the file.
 * Opens of config.yaml are counted with a spy; nothing waits on a clock: the watch's polls are driven
 * by hand (noteConfigPoll) and timed by an injected clock, but for one test of the real watch, which
 * waits on its observable result.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-config-memory'))

import { CONFIG_FILE, WALNUT_HOME } from '../../src/constants.js'
import { getConfig, updateConfig, _resetWriteLockForTest } from '../../src/core/config-manager.js'
import { getConfigKept } from '../../src/core/config-kept.js'
import { readConfigDoc } from '../../src/core/config-store.js'
import { statFileId } from '../../src/core/config-file-io.js'
import {
  _setConfigMemoryForTest, checkConfigMemory, configMemoryCheck, forgetConfigMemory, noteConfigPoll, startConfigMemoryWatch, withConfigReadKept, POLLS_MISSED,
} from '../../src/core/config-memory.js'
import { experimentCache } from '../../src/core/experimental-cache.js'
import { startConfigFileWatch } from '../../src/core/config-file-watch.js'
import { log } from '../../src/logging/index.js'
import { withReadScope } from '../../src/core/read-scope.js'

const POLL_MS = 2_000
let opens = 0
/** Each open of config.yaml waits here while set: a read held in flight. */
let holdOpen: Promise<void> | null = null
let now = 1_000_000
let stopWatch: (() => void) | null = null

const write = (text: string) => fs.writeFile(CONFIG_FILE, text)
/** Replace the file by rename, as an editor or another Walnut process does: a new inode. */
async function replace(text: string): Promise<void> {
  const tmp = `${CONFIG_FILE}.tmp-test`
  await fs.writeFile(tmp, text)
  await fs.rename(tmp, CONFIG_FILE)
}
/** A kept read's answer. */
const keptName = async () => (await getConfigKept()).user?.name
/** A plain read's answer. */
const fileName = async () => (await getConfig()).user?.name
/** The watch's poll, as config-file-watch.ts makes it: the file's stamp now, issued now. */
const poll = async (issuedAt = now) => noteConfigPoll(await statFileId(CONFIG_FILE).catch(() => null), issuedAt)

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(path.dirname(CONFIG_FILE), { recursive: true })
  await write('user:\n  name: Ada\nexperimental:\n  threads_reply_tag: true\n')
  _resetWriteLockForTest?.()
  opens = 0
  holdOpen = null
  now = 1_000_000
  const realOpen = fs.open.bind(fs)
  vi.spyOn(fs, 'open').mockImplementation(async (...args: Parameters<typeof fs.open>) => {
    if (path.resolve(String(args[0])) === path.resolve(CONFIG_FILE)) {
      opens++
      if (holdOpen) await holdOpen
    }
    return realOpen(...args)
  })
})

afterEach(() => {
  stopWatch?.()
  stopWatch = null
  vi.restoreAllMocks()
  _setConfigMemoryForTest(null)
})

/** The leader's way, with a watch whose polls this test makes. */
function watchMode(): void {
  _setConfigMemoryForTest('watch', { clock: () => now, settledMs: 0 })
  stopWatch = startConfigMemoryWatch(POLL_MS)
}

describe('who takes the kept text', () => {
  it('a test process vouches by a stat, a process with no watch reads every time', () => {
    _setConfigMemoryForTest(null)
    expect(configMemoryCheck()).toBe('stat')
    _setConfigMemoryForTest('off')
    expect(configMemoryCheck()).toBe('off')
  })

  it('a kept read opens nothing once warm; a plain getConfig opens the file every time, as before', async () => {
    watchMode()
    expect(await keptName()).toBe('Ada')
    opens = 0
    expect(await keptName()).toBe('Ada')
    expect(await keptName()).toBe('Ada')
    expect(opens).toBe(0)
    await fileName()
    await fileName()
    expect(opens).toBe(2)
  })

  it('off: a kept read opens the file too', async () => {
    _setConfigMemoryForTest('off')
    await keptName()
    opens = 0
    await keptName()
    await keptName()
    expect(opens).toBe(2)
  })

  it('a switch made `kept` takes the kept text; any other switch reads the file', async () => {
    watchMode()
    const keptSwitch = experimentCache('threads_reply_tag', { kept: true })
    const plainSwitch = experimentCache('threads_reply_tag')
    expect(await keptSwitch.on()).toBe(true)
    opens = 0
    expect(await keptSwitch.on()).toBe(true)
    expect(opens).toBe(0)
    expect(await plainSwitch.on()).toBe(true)
    expect(opens).toBe(1)
  })

  it('stat: a warm kept read stats the file and opens nothing; a changed file is read at once', async () => {
    _setConfigMemoryForTest('stat', { settledMs: 0 })
    expect(await keptName()).toBe('Ada')
    opens = 0
    expect(await keptName()).toBe('Ada')
    expect(opens).toBe(0)
    // Edited in place (the same inode), and replaced by rename (a new one): each read at once.
    await write('user:\n  name: Grace\n')
    expect(await keptName()).toBe('Grace')
    await replace('user:\n  name: Hedy\n')
    expect(await keptName()).toBe('Hedy')
  })

  it('a file changed a moment ago is not kept: each kept read opens it until it settles', async () => {
    _setConfigMemoryForTest('stat')
    await keptName()
    opens = 0
    await keptName()
    await keptName()
    expect(opens).toBe(2)
  })

  it('in one read scope a kept read and a plain read never share: the plain one still opens the file', async () => {
    watchMode()
    await keptName()
    opens = 0
    await withReadScope(async () => {
      expect(await keptName()).toBe('Ada')
      expect(opens).toBe(0)
      expect(await fileName()).toBe('Ada')
      expect(opens).toBe(1)
    })
  })
})

describe('what drops the kept text', () => {
  it('this process\'s own write: the next kept read has it, with no poll', async () => {
    watchMode()
    await keptName()
    await updateConfig({ user: { name: 'Grace' } } as never)
    expect(await keptName()).toBe('Grace')
  })

  it('an edit made outside: a kept read before the next poll may answer the old text, the one after it the new', async () => {
    watchMode()
    expect(await keptName()).toBe('Ada')
    await write('user:\n  name: Grace\n')
    // The staleness a kept read allows: until the watch's next poll.
    expect(await keptName()).toBe('Ada')
    await poll()
    expect(await keptName()).toBe('Grace')
    await replace('user:\n  name: Hedy\n')
    await poll()
    expect(await keptName()).toBe('Hedy')
  })

  it('a plain read that finds another file drops it at once: no kept read answers older than what was read', async () => {
    watchMode()
    expect(await keptName()).toBe('Ada')
    await write('user:\n  name: Grace\n')
    expect(await fileName()).toBe('Grace')
    expect(await keptName()).toBe('Grace')
  })

  it('a poll that sees the kept file keeps it', async () => {
    watchMode()
    await keptName()
    await poll()
    opens = 0
    await keptName()
    expect(opens).toBe(0)
  })

  it('the first poll checks too: a file changed before it is not vouched for', async () => {
    watchMode()
    expect(await keptName()).toBe('Ada')
    await replace('user:\n  name: Grace\n')
    // No poll before this one to compare with: it is compared with the kept text itself.
    await poll()
    expect(await keptName()).toBe('Grace')
  })

  it('the real watch drops it when another process replaces the file', async () => {
    _setConfigMemoryForTest('watch', { settledMs: 0 })
    const watch = startConfigFileWatch({ pollMs: 20, settleMs: 15 })
    stopWatch = () => watch.stop()
    expect(await keptName()).toBe('Ada')
    await replace('user:\n  name: Grace\n')
    await vi.waitFor(async () => { expect(await keptName()).toBe('Grace') }, { timeout: 10_000, interval: 20 })
  })

  it('a read that began before a drop never keeps what it read', async () => {
    watchMode()
    let release!: () => void
    holdOpen = new Promise<void>((resolve) => { release = resolve })
    const first = keptName()
    // The read is in flight; the file changes and the memory is dropped meanwhile.
    await vi.waitFor(() => { expect(opens).toBe(1) }, { timeout: 10_000, interval: 5 })
    forgetConfigMemory()
    release()
    await first
    holdOpen = null
    opens = 0
    await keptName()
    expect(opens).toBe(1)
  })
})

describe('what is never kept, so a kept read answers as a plain one', () => {
  for (const [state, text] of [['missing', null], ['empty', ''], ['unparseable', 'user: [unclosed\n']] as const) {
    it(`a ${state} file: the same answer as with no memory, read again every time`, async () => {
      watchMode()
      await keptName()
      if (text === null) await fs.rm(CONFIG_FILE)
      else await write(text)
      await poll()
      const withMemory = await withConfigReadKept(() => readConfigDoc())
      _setConfigMemoryForTest('off')
      const without = await readConfigDoc()
      expect(withMemory.source).toBe(without.source)
      watchMode()
      await withConfigReadKept(() => readConfigDoc())
      opens = 0
      await withConfigReadKept(() => readConfigDoc())
      expect(opens).toBeGreaterThan(0)
    })
  }
})

describe('the watch vouches only while it polls, and checks itself', () => {
  it(`past ${POLLS_MISSED} polls with none, a kept read opens the file, said once; a poll again restores it`, async () => {
    watchMode()
    const warn = vi.spyOn(log.session, 'warn')
    await keptName()
    now += POLLS_MISSED * POLL_MS + 1
    opens = 0
    await keptName()
    await keptName()
    expect(opens).toBe(2)
    expect(warn.mock.calls.filter((c) => String(c[0]).startsWith('config memory: the config.yaml watch has not polled'))).toHaveLength(1)
    await poll()
    await keptName()
    opens = 0
    await keptName()
    expect(opens).toBe(0)
  })

  it('a poll counts from when its stat was issued: a stat that took long vouches no longer than one issued then', async () => {
    watchMode()
    await keptName()
    const issued = now
    now += POLLS_MISSED * POLL_MS + 1
    // The stat issued long ago answers only now: the watch is still late.
    await poll(issued)
    opens = 0
    await keptName()
    expect(opens).toBe(1)
  })

  it('the self-check drops a kept text that is not the file, with an error line', async () => {
    watchMode()
    const error = vi.spyOn(log.session, 'error')
    await keptName()
    expect(await checkConfigMemory()).toBe('same')
    // A change the watch missed.
    await write('user:\n  name: Grace\n')
    expect(await checkConfigMemory()).toBe('differs')
    expect(error.mock.calls.map((c) => c[0])).toContain('config memory: the kept config.yaml text was not the file; dropped it')
    expect(await keptName()).toBe('Grace')
  })
})
