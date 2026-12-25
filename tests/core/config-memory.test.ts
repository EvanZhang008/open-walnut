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
import { noteRequestTagConfig, requestTagOn } from '../../src/core/sessions/request-tag.js'

const POLL_MS = 2_000
let opens = 0
/** Each open of config.yaml waits here while set: a read held in flight. */
let holdOpen: Promise<void> | null = null
/** A read of config.yaml that opens while set has read the file whole, then waits here before its close. */
let holdAfterOpen: Promise<void> | null = null
/** Reads held by holdAfterOpen that have read the file. */
let heldOpen = 0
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
  await write('user:\n  name: Ada\nexperimental:\n  threads_auto_merge: true\n')
  _resetWriteLockForTest?.()
  opens = 0
  holdOpen = null
  holdAfterOpen = null
  heldOpen = 0
  now = 1_000_000
  const realOpen = fs.open.bind(fs)
  vi.spyOn(fs, 'open').mockImplementation(async (...args: Parameters<typeof fs.open>) => {
    if (path.resolve(String(args[0])) === path.resolve(CONFIG_FILE)) {
      opens++
      if (holdOpen) await holdOpen
      const hold = holdAfterOpen
      const opened = await realOpen(...args)
      if (hold) {
        const close = opened.close.bind(opened)
        opened.close = async () => {
          heldOpen++
          await hold
          return close()
        }
      }
      return opened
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

/** Start a read held once it has read config.yaml (before its close); resolves when it is, with the release. */
async function holdNextOpen(start: () => Promise<unknown>): Promise<{ read: Promise<unknown>; release: () => void }> {
  let release!: () => void
  holdAfterOpen = new Promise<void>((resolve) => { release = resolve })
  const before = opens
  const read = start()
  // The read's open has begun: later opens are not held.
  await vi.waitFor(() => { expect(opens).toBe(before + 1) }, { timeout: 10_000, interval: 5 })
  holdAfterOpen = null
  // It has read the file: a replace from here on is a new file it does not see.
  await vi.waitFor(() => { expect(heldOpen).toBe(1) }, { timeout: 10_000, interval: 5 })
  return { read, release }
}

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
    const keptSwitch = experimentCache('threads_auto_merge', { kept: true })
    const plainSwitch = experimentCache('threads_auto_merge')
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

  it('in one read scope a plain read after a kept one still opens the file', async () => {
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

  // 2026-12-21, main's CI: the kept read of the case above opened the file ("expected 1 to be +0").
  // A read's time is Date.now(), whole milliseconds, and a file's times carry a fraction of one: a
  // file last changed in the read's own millisecond read as changed after the read began, so its
  // text was not kept and the next kept read opened the file. Driven by hand here: the file's time
  // is put a fraction into a millisecond, and the first read begins in that millisecond.
  it('a file last changed in the read\'s own millisecond is kept: the next kept read opens nothing', async () => {
    watchMode()
    const at = Math.floor((await fs.stat(CONFIG_FILE)).ctimeMs) + 60_000
    await fs.utimes(CONFIG_FILE, (at + 0.6) / 1000, (at + 0.6) / 1000)
    const changed = (await fs.stat(CONFIG_FILE)).mtimeMs
    expect(Math.floor(changed), 'the file\'s time is in the millisecond the read begins in').toBe(at)
    expect(changed, 'and a fraction into it').toBeGreaterThan(at)
    const clock = vi.spyOn(Date, 'now').mockReturnValue(at)
    expect(await keptName()).toBe('Ada')
    clock.mockRestore()
    opens = 0
    expect(await keptName()).toBe('Ada')
    expect(opens).toBe(0)
  })

  it('in one read scope a kept read after a plain one takes its text: no second open', async () => {
    // The file was written a moment ago, so nothing is kept: the scope's one open is the plain read's.
    _setConfigMemoryForTest('watch', { clock: () => now })
    stopWatch = startConfigMemoryWatch(POLL_MS)
    await withReadScope(async () => {
      expect(await fileName()).toBe('Ada')
      expect(opens).toBe(1)
      expect(await keptName()).toBe('Ada')
      expect(await experimentCache('threads_auto_merge', { kept: true }).on()).toBe(true)
      expect(opens).toBe(1)
    })
  })

  it('in one read scope no kept read answers older than the scope\'s plain read', async () => {
    watchMode()
    await keptName()
    await withReadScope(async () => {
      // Kept text, then the file is replaced and a plain read of the scope sees it.
      expect(await keptName()).toBe('Ada')
      await replace('user:\n  name: Grace\n')
      expect(await fileName()).toBe('Grace')
      opens = 0
      expect(await keptName()).toBe('Grace')
      expect(opens).toBe(0)
    })
  })
})

describe('the request-tag switch, which decides what leaves this machine, is set only from a read of the file', () => {
  const TAGGED = 'user:\n  name: Ada\nsession:\n  tag_requests: true\n'
  const UNTAGGED = 'user:\n  name: Grace\nsession:\n  tag_requests: false\n'

  it('a kept read leaves it as the last read of the file set it', async () => {
    watchMode()
    await write(TAGGED)
    await keptName()
    // The last read of the file said off; the kept text still says on.
    noteRequestTagConfig({ session: { tag_requests: false } } as never)
    expect(await keptName()).toBe('Ada')
    expect(await experimentCache('threads_auto_merge', { kept: true }).on()).toBe(false)
    expect(requestTagOn()).toBe(false)
    noteRequestTagConfig({} as never)
  })

  it('a send\'s read scope: kept, the file turned off by hand, plain, kept again: it stays off', async () => {
    watchMode()
    await write(TAGGED)
    await keptName()
    await withReadScope(async () => {
      await keptName()
      await replace(UNTAGGED)
      await fileName()
      expect(requestTagOn()).toBe(false)
      await keptName()
      await experimentCache('threads_auto_merge', { kept: true }).on()
    })
    expect(requestTagOn()).toBe(false)
    noteRequestTagConfig({} as never)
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

describe('a read still running when another read or a poll saw a newer file never keeps its older text', () => {
  it('a plain read saw the new file: the older read that finishes after it keeps nothing', async () => {
    watchMode()
    expect(await fileName()).toBe('Ada')
    // Nothing kept (as after a write); a kept read opens the file and is held with it.
    forgetConfigMemory()
    const older = await holdNextOpen(() => keptName())
    await replace('user:\n  name: Grace\n')
    expect(await fileName()).toBe('Grace')
    older.release()
    expect(await older.read).toBe('Ada')
    expect(await keptName()).toBe('Grace')
    expect(await experimentCache('threads_auto_merge', { kept: true }).on()).toBe(false)
  })

  it('a poll saw the new file: the older read that finishes after it keeps nothing', async () => {
    watchMode()
    expect(await fileName()).toBe('Ada')
    forgetConfigMemory()
    const older = await holdNextOpen(() => keptName())
    await replace('user:\n  name: Grace\n')
    await poll()
    older.release()
    expect(await older.read).toBe('Ada')
    expect(await keptName()).toBe('Grace')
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
