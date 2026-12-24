/**
 * The server of the Mac app on Chromium (desktop/electron/src/server/keeper.ts): which one it
 * shows, when it starts one, which one it stops. Real processes (tests/fixtures/standin-server.cjs)
 * on ports of their own, in a temp folder. The Swift program that looks at the Mac is stood in for
 * by `core`, which stops only what this file started. The Swift app's rules are the expectations.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { startCore, type Core, type Setup, type Stopped } from '../../desktop/electron/src/server/core'
import { ServerKeeper, type CLOCKS } from '../../desktop/electron/src/server/keeper'
import { endedSessionProblems, exitWords, RestartPolicy, timeoutWords } from '../../desktop/electron/src/server/rules'
import { SetupStore } from '../../desktop/electron/src/server/store'
import { reservePort } from '../e2e/browser/fixture-port'

/** What runs as the app quits. */
const { quits, electron } = vi.hoisted(() => {
  const quits: Array<() => void> = []
  return { quits, electron: () => ({ app: { isPackaged: false, on: (event: string, f: () => void) => { if (event === 'quit') quits.push(f) }, getPath: () => '/nonexistent' } }) }
})
vi.mock('electron', electron)
// The same package where it is installed for the app (a machine that builds it).
vi.mock('../../desktop/electron/node_modules/electron/index.js', electron)

const STANDIN = path.resolve(__dirname, '../fixtures/standin-server.cjs')
const started = new Set<ChildProcess>()
let dir = ''
let home = ''
let ports: number[] = []
let keepers: ServerKeeper[] = []
/** What the last keeper said and did: a wait that ran out names it, or a red run on another machine tells nothing. */
let told: object | null = null

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const alive = (pid: number | undefined): boolean => { try { process.kill(pid!, 0); return true } catch { return false } }
async function until<T>(what: string, look: () => T | Promise<T>, ms = 8000): Promise<NonNullable<T>> {
  for (const end = Date.now() + ms; Date.now() < end; await wait(25)) { const v = await look(); if (v) return v as NonNullable<T> }
  throw new Error(`not in time: ${what}; the keeper: ${JSON.stringify(told)}`)
}
async function servedBy(port: number): Promise<number | null> {
  try { return Number(/pid (\d+)/.exec(await (await fetch(`http://localhost:${port}/`)).text())?.[1]) } catch { return null }
}

/** Every question the keeper asks a server from now on: how many were answered (or given up), how many are open. */
function questions(): { done: number; open: number } {
  const count = { done: 0, open: 0 }
  const real = globalThis.fetch
  vi.spyOn(globalThis, 'fetch').mockImplementation((...ask) => {
    count.open++
    return real(...ask).finally(() => { count.open--; count.done++ })
  })
  return count
}

/** A server that runs already, not started by the app. */
async function others(port: number, how: object = {}): Promise<ChildProcess> {
  const child = spawn(process.execPath, [STANDIN, 'web', '--port', String(port)], { env: { ...process.env, STANDIN: JSON.stringify(how) }, stdio: 'ignore' })
  started.add(child)
  if (!('never' in how)) await until('the other server', () => servedBy(port))
  return child
}

interface World {
  /** What each start of ours does, in order; the last one goes on for the rest. */
  starts: object[]
  holder: { pid: number; port: number | null } | null
  /** A pid of this file's own that `reclaim` finds left behind on the port. */
  orphan: number | null
  /** The kept pid is another program now. */
  stale: boolean
  replaceable: number | null
}

function make(over: Partial<World> = {}, core: Partial<Core> = {}, clocks: Partial<typeof CLOCKS> = {}) {
  const world: World = { starts: [{}], holder: null, orphan: null, stale: false, replaceable: null, ...over }
  const seen = { said: [] as string[], opened: [] as number[], failed: [] as string[], events: [] as string[], stopped: [] as string[], launched: [] as number[], looks: 0 }
  told = seen
  const store = new SetupStore(path.join(dir, 'support'))
  const setup: Setup = { walnutHome: home, walnutSourceDir: dir, runtimeDir: dir }
  const stop = async (what: string, pid: number | null): Promise<Stopped> => {
    if (pid === null) return { state: 'none' }
    const child = [...started].find((c) => c.pid === pid)
    if (!child) throw new Error(`${what}: not a process of this test: ${pid}`)
    seen.stopped.push(`${what} ${pid}`)
    child.kill('SIGTERM')
    await until('it to end', () => !alive(pid))
    return { state: 'gone', pid }
  }
  const keeper = new ServerKeeper({
    store, ports, log: (event) => { seen.events.push(event) },
    core: {
      holder: async (_home, not) => (world.holder && !not.includes(world.holder.pid) && alive(world.holder.pid) ? world.holder : null),
      isServer: async (pid) => { seen.looks++; return alive(pid) },
      launch: async (_setup, port) => {
        const how = world.starts.length > 1 ? world.starts.shift() : world.starts[0]
        seen.launched.push(port)
        return { executable: process.execPath, arguments: [STANDIN, 'web', '--port', String(port)], directory: dir, env: { STANDIN: JSON.stringify(how), OPEN_WALNUT_HOME: home } }
      },
      reclaim: async (_setup, _port, recorded) => (world.stale ? { state: 'stale' } : stop('reclaim', recorded === world.orphan ? world.orphan : null)),
      replace: async () => stop('replace', world.replaceable),
      plannedRestart: async () => { seen.stopped.push('planned-restart') },
      ...core,
    },
    waiting: (words) => { seen.said.push(words) }, failed: (words) => { seen.failed.push(words) }, open: (port) => { seen.opened.push(port) },
    listens: () => { seen.events.push('listens') }, served: () => { seen.events.push('served') },
    clocks: { check: 400, holderPoll: 50, holderAsk: 400, readyPoll: 50, gone: 400, sessionAgain: 200, second: 15, startup: 4000, ...clocks },
  })
  keepers.push(keeper)
  return { keeper, world, seen, store, setup }
}
/** The keeper went on waiting for the one that runs: it looked at it `times` more. */
async function moreLooks(seen: { looks: number }, times = 4): Promise<void> {
  const from = seen.looks
  await until('more looks at the one that runs', () => seen.looks >= from + times)
}
const childOf = (keeper: ServerKeeper): ChildProcess | null => (keeper as unknown as { child: ChildProcess | null }).child

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-server-'))
  home = path.join(dir, 'home')
  fs.mkdirSync(home)
  ports = [await reservePort(), await reservePort()]
})
afterEach(async () => {
  vi.restoreAllMocks()
  told = null
  for (const k of keepers.splice(0)) { const child = childOf(k); if (child) started.add(child); k.quit() }
  // By the handles of children this file spawned, never by a pid from anywhere else.
  const runs = (c: ChildProcess): boolean => !!c.pid && c.exitCode === null && c.signalCode === null
  for (const c of started) if (runs(c)) c.kill('SIGKILL')
  await until('every stand-in to end', () => ![...started].some(runs))
  started.clear()
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('a server that runs already', () => {
  it('is shown, and neither a Retry nor a quit stops it or starts a second one', async () => {
    const other = await others(ports[0])
    const { keeper, seen, store, setup } = make()
    keeper.start(setup)
    await until('the console', () => seen.opened.length)
    expect(seen.opened).toEqual([ports[0]])
    keeper.retry(setup)
    await until('the console again', () => seen.opened.length === 2)
    keeper.quit()
    // A signal the quit sent is in by the second answer.
    for (let i = 0; i < 2; i++) expect(await servedBy(ports[0])).toBe(other.pid)
    expect(seen.launched).toEqual([])
    expect(seen.stopped).toEqual([])
    expect(store.pid()).toBeNull()
  })

  it('that holds the data folder and does not answer yet is waited for, and named', async () => {
    const slow = await others(ports[1], { never: true })
    const { keeper, seen, setup } = make({ holder: { pid: slow.pid!, port: ports[1] } })
    keeper.start(setup)
    await until('the words', () => seen.said.includes(`Walnut is already running on port ${ports[1]} (pid ${slow.pid}). Waiting for it to answer...`))
    await moreLooks(seen)
    expect(seen.launched).toEqual([])
    // At last something answers on the port the lock names.
    await others(ports[1])
    await until('the console', () => seen.opened.length)
    expect(seen.opened).toEqual([ports[1]])
    expect(seen.launched).toEqual([])
  })

  it('that dies while it is waited for: the search starts over, and starts one', async () => {
    const dying = await others(ports[1], { never: true })
    const { keeper, seen, setup } = make({ holder: { pid: dying.pid!, port: ports[1] } })
    keeper.start(setup)
    await moreLooks(seen, 2)
    expect(seen.launched).toEqual([])
    dying.kill('SIGKILL')
    await until('a server of our own', () => seen.opened.length)
    expect(seen.launched).toEqual([ports[0]])
  })

  it('that never answers ends on a screen that names it, still with no second one', async () => {
    const stuck = await others(ports[0], { never: true })
    const { keeper, seen, setup } = make({ holder: { pid: stuck.pid!, port: ports[0] } }, {}, { startup: 300 })
    keeper.start(setup)
    await until('the error', () => seen.failed.length)
    expect(seen.failed[0]).toContain(`kill ${stuck.pid}`)
    expect(seen.launched).toEqual([])
    expect(alive(stuck.pid)).toBe(true)
  })

  it('that says its login session ended is replaced once, after the console opened', async () => {
    const old = await others(ports[0], { problems: ['user_lookup'] })
    const { keeper, seen, setup } = make({ starts: [{ problems: ['user_lookup'] }], replaceable: old.pid! })
    keeper.start(setup)
    await until('both consoles', () => seen.opened.length === 2)
    expect(seen.stopped).toEqual([`replace ${old.pid}`])
    // The one we started says the same: it is not replaced again.
    await wait(500)
    expect(seen.launched).toEqual([ports[0]])
  })

  const NO_ANSWER = 'Walnut does not answer. Waiting for it...'

  it('that stops answering a page is waited for while it lives, never replaced by one of ours', async () => {
    const other = await others(ports[0])
    const { keeper, seen, setup } = make()
    keeper.start(setup)
    await until('the console', () => seen.opened.length)
    other.kill('SIGSTOP')
    keeper.again()
    await until('the words', () => seen.said.at(-1) === NO_ANSWER)
    // Each takes as long as one that is gone is given.
    const asked = questions()
    await until('three more questions', () => asked.done >= 3)
    expect(seen.launched).toEqual([])
    other.kill('SIGCONT')
    await until('the console again', () => seen.opened.length === 2)
    expect(seen.opened).toEqual([ports[0], ports[0]])
  })

  it('that was stopping as it was shown: once it is gone, one of ours takes its place', async () => {
    // The app quit and was opened again at once: its last server still answers for a while.
    const other = await others(ports[0], { lingerMs: 600 })
    const { keeper, seen, setup } = make({ holder: { pid: other.pid!, port: ports[0] } })
    other.kill('SIGTERM')
    keeper.start(setup)
    await until('the console', () => seen.opened.length)
    await until('its end', () => !alive(other.pid))
    keeper.again()
    await until('the console again', () => seen.opened.length === 2)
    expect(seen.launched).toEqual([ports[0]])
    expect(seen.events).toContain('attached_server_gone')
  })

  it('that a deploy stopped is waited for, however long the next one takes: never a second server', async () => {
    const other = await others(ports[0])
    const { keeper, seen, setup } = make()
    keeper.start(setup)
    await until('the console', () => seen.opened.length)
    fs.mkdirSync(path.join(home, 'local'))
    fs.writeFileSync(path.join(home, 'local/last-planned-stop.json'), JSON.stringify({ reason: 'deploy', pid: other.pid, takenAt: Date.now() }))
    other.kill('SIGKILL')
    await until('its end', () => !alive(other.pid))
    const asked = questions()
    keeper.again()
    // 50 ms apart at least, so twice the time one that is gone is given: each question has the wait's own time.
    for (let n = 1; n <= 20; n++) await until(`question ${n} of twenty`, () => asked.done >= n)
    expect(seen.launched).toEqual([])
    await others(ports[0])
    await until('the console again', () => seen.opened.length === 2)
  })

  it('that answers is shown to a window opened again with no word about waiting', async () => {
    await others(ports[0])
    const { keeper, seen, setup } = make()
    keeper.start(setup)
    await until('the console', () => seen.opened.length)
    keeper.again()
    await until('the console again', () => seen.opened.length === 2)
    expect(seen.said).not.toContain(NO_ANSWER)
  })

  it('is not looked past when the look itself fails: no server is started on a guess', async () => {
    const { keeper, seen, setup } = make({}, { holder: () => Promise.reject(new Error('no answer')) })
    keeper.start(setup)
    await until('the error', () => seen.failed.length)
    expect(seen.failed[0]).toContain('no answer')
    expect(seen.launched).toEqual([])
  })
})

describe('a server of our own', () => {
  it('is started when none runs, its pid is kept, and it ends as the app quits', async () => {
    const { keeper, seen, store, setup } = make()
    keeper.start(setup)
    await until('the console', () => seen.opened.length)
    const pid = await servedBy(ports[0])
    expect(store.pid()).toBe(pid)
    expect(seen.events.filter((e) => e === 'listens' || e === 'served')).toEqual(['listens', 'served'])
    keeper.quit()
    // On record until it has ended, for an app opened again at once.
    expect(store.pid()).toBe(pid)
    await until('it to end', () => !alive(pid!))
    await until('the record to go', () => store.pid() === null)
  })

  for (const [how, what] of [[{ lingerMs: 600 }, 'answers still'], [{ lingerMs: 600, closesAtTerm: true }, 'answers no more']] as const) {
    it(`that ${what} as the app is opened again right after a quit is never shown: the next one is`, async () => {
      const one = make({ starts: [how] })
      one.keeper.start(one.setup)
      await until('the console', () => one.seen.opened.length)
      const last = childOf(one.keeper)!
      started.add(last)
      one.keeper.quit()
      if ('closesAtTerm' in how) await until('it to be silent', async () => (await servedBy(ports[0])) === null)
      const two = make({ orphan: last.pid! })
      two.keeper.start(two.setup)
      await until('the console again', () => two.seen.opened.length)
      expect(alive(last.pid)).toBe(false)
      expect(await servedBy(ports[0])).toBe(childOf(two.keeper)!.pid)
      expect(two.seen.launched).toEqual([ports[0]])
      expect(two.seen.events).not.toContain('existing_server_attached')
    })
  }

  it('left behind by an earlier run is taken back: stopped, and a new one started on its port', async () => {
    const orphan = await others(ports[0])
    const { keeper, seen, store, setup } = make({ orphan: orphan.pid! })
    store.keepPid(orphan.pid!)
    keeper.start(setup)
    await until('the console', () => seen.opened.length)
    expect(seen.stopped).toEqual([`reclaim ${orphan.pid}`])
    expect(seen.launched).toEqual([ports[0]])
    expect(store.pid()).toBe(await servedBy(ports[0]))
  })

  it('is started anew by a Retry only once the last one has ended, and never taken for another\'s', async () => {
    const { keeper, seen, setup } = make({ starts: [{ lingerMs: 700 }, {}] })
    keeper.start(setup)
    await until('the console', () => seen.opened.length)
    const first = childOf(keeper)!
    started.add(first)
    keeper.retry(setup)
    await until('the console again', () => seen.opened.length === 2)
    expect(seen.events.filter((e) => e === 'server_spawn_attempted' || e === 'server_process_exited')).toEqual(['server_spawn_attempted', 'server_process_exited', 'server_spawn_attempted'])
    expect(alive(first.pid)).toBe(false)
    expect(await servedBy(ports[0])).toBe(childOf(keeper)!.pid)
    expect(seen.events).not.toContain('existing_server_attached')
  })

  it('that will not end is taken back by a Retry, as one left behind', async () => {
    const { keeper, seen, world, setup } = make({ starts: [{ lingerMs: 1500 }, {}] }, {}, { stop: 200 })
    keeper.start(setup)
    await until('the console', () => seen.opened.length)
    const first = childOf(keeper)!
    started.add(first)
    world.orphan = first.pid!
    keeper.retry(setup)
    await until('the console again', () => seen.opened.length === 2)
    expect(seen.stopped).toEqual([`reclaim ${first.pid}`])
  })

  it('is shown once to a window that asks while it starts', async () => {
    const { keeper, seen, setup } = make({ starts: [{ listenAfterMs: 200 }] })
    const asked = questions()
    keeper.start(setup)
    const asks = setInterval(() => { if (!seen.opened.length) keeper.again() }, 5)
    try {
      await until('the console', () => seen.events.includes('served'))
      await until('every question to be answered', () => asked.open === 0)
      expect(seen.opened).toEqual([ports[0]])
      expect(seen.said).not.toContain('Walnut does not answer. Waiting for it...')
    } finally { clearInterval(asks) }
  })

  it('has all its five tries again after Reset Setup', async () => {
    const { keeper, seen, setup } = make({ starts: [{}, { exit: 3 }] })
    keeper.start(setup)
    await until('the console', () => seen.opened.length)
    await fetch(`http://localhost:${ports[0]}/die`)
    await until('the error', () => seen.failed.length)
    keeper.reset()
    expect((keeper as unknown as { policy: RestartPolicy }).policy.attempts).toBe(0)
  })

  it('whose kept pid is another program now is forgotten, and what runs is shown', async () => {
    const other = await others(ports[0])
    const { keeper, seen, store, setup } = make({ stale: true })
    store.keepPid(4242)
    keeper.start(setup)
    await until('the console', () => seen.opened.length)
    expect(store.pid()).toBeNull()
    expect(seen.launched).toEqual([])
    expect(alive(other.pid)).toBe(true)
  })

  it('that dies is started again, on the port the page has', async () => {
    const { keeper, seen, setup } = make()
    keeper.start(setup)
    await until('the console', () => seen.opened.length)
    const first = await servedBy(ports[0])
    await fetch(`http://localhost:${ports[0]}/die`)
    await until('the console again', () => seen.opened.length === 2)
    expect(seen.opened).toEqual([ports[0], ports[0]])
    expect(seen.said).toContain('Server stopped. Restarting in 1 second...')
    expect(await servedBy(ports[0])).not.toBe(first)
  })

  it('that dies at every start again ends on a screen, after five tries', async () => {
    const { keeper, seen, setup } = make({ starts: [{}, { exit: 3, say: 'SERVER EXIT: broken {"detail":"disk is full"}' }] })
    keeper.start(setup)
    await until('the console', () => seen.opened.length)
    await fetch(`http://localhost:${ports[0]}/die`)
    await until('the error', () => seen.failed.length)
    expect(seen.failed[0]).toContain('after 5 automatic restart attempts')
    expect(seen.failed[0]).toContain('disk is full')
    expect(seen.launched).toHaveLength(6)
  })

  // Something that is no web server at all has the first port, on either address `localhost` can mean. A
  // server of ours could still bind the other one (2026-12-24, where localhost is ::1 first), and nobody would see it.
  it.each(['127.0.0.1', '::1'])('takes the next port only when the first is in use on %s', async (address) => {
    const taken = net.createServer((s) => s.destroy())
    const has = await new Promise<boolean>((r) => { taken.once('error', () => r(false)).listen(ports[0], address, () => r(true)) })
    // A machine with no IPv6 has no ::1 to take.
    if (!has) return expect(address).toBe('::1')
    try {
      const { keeper, seen, setup } = make()
      keeper.start(setup)
      await until('the console', () => seen.opened.length)
      expect(seen.opened).toEqual([ports[1]])
      expect(seen.launched).toEqual([ports[1]])
    } finally { taken.close() }
  })

  it('takes the next port when the first was taken as it started', async () => {
    const { keeper, seen, setup } = make({ starts: [{ exit: 1, say: 'listen EADDRINUSE' }, {}] })
    keeper.start(setup)
    await until('the console', () => seen.opened.length)
    expect(seen.opened).toEqual([ports[1]])
    expect(seen.launched).toEqual(ports)
  })

  it('waits for a port that is given up a moment later, and keeps to it', async () => {
    const { keeper, seen, setup } = make({}, {}, { readyPoll: 100 })
    // It ends at the first look that is no longer the one for a server that runs already.
    const ending = net.createServer((s) => { s.destroy(); if (seen.said.includes(`Checking port ${ports[1]}...`)) ending.close() })
    await new Promise<void>((r) => { ending.listen(ports[0], '127.0.0.1', r) })
    try {
      keeper.start(setup)
      await until('the console', () => seen.opened.length)
    } finally { ending.close() }
    expect(seen.opened).toEqual([ports[0]])
  })

  it('that exits before it listens is an error at once, with its own last words', async () => {
    const { keeper, seen, store, setup } = make({ starts: [{ exit: 2, say: 'cannot read the data folder' }] })
    keeper.start(setup)
    await until('the error', () => seen.failed.length)
    expect(seen.failed[0]).toContain('exit code 2')
    expect(seen.failed[0]).toContain('cannot read the data folder')
    expect(seen.launched).toEqual([ports[0]])
    expect(store.pid()).toBeNull()
  })

  it('refused because another owns the data folder becomes a wait for that one', async () => {
    const elsewhere = await reservePort()
    const other = await others(elsewhere)
    // The holder is seen only once ours was refused.
    let looks = 0
    const { keeper, seen, setup } = make({ starts: [{ exit: 1, say: 'another Walnut owns this folder' }] }, { holder: async () => (++looks > 1 ? { pid: other.pid!, port: elsewhere } : null) })
    keeper.start(setup)
    await until('the console', () => seen.opened.length)
    expect(seen.opened).toEqual([elsewhere])
    expect(seen.launched).toEqual([ports[0]])
    expect(seen.failed).toEqual([])
  })

  it('that never says it listens is stopped at the deadline', async () => {
    const { keeper, seen, store, setup } = make({ starts: [{ never: true }] }, {}, { startup: 400 })
    keeper.start(setup)
    const pid = await until('its pid', () => store.pid())
    await until('the error', () => seen.failed.length)
    expect(seen.failed[0]).toContain('did not become ready within')
    await until('it to end', () => !alive(pid))
  })

  it('that cannot be started says why, and Retry looks again', async () => {
    let tries = 0
    const { keeper, seen, setup } = make({}, { launch: async (_s, port) => {
      if (++tries === 1) throw new Error('Walnut is no longer installed in /rt.')
      return { executable: process.execPath, arguments: [STANDIN, 'web', '--port', String(port)], directory: dir, env: {} }
    } })
    keeper.start(setup)
    await until('the error', () => seen.failed.length)
    expect(seen.failed).toEqual(['Walnut is no longer installed in /rt.'])
    keeper.retry(setup)
    await until('the console', () => seen.opened.length)
  })

  it('gets its time to end before an update; one that will not end stays on record', async () => {
    const good = make()
    good.keeper.start(good.setup)
    await until('the console', () => good.seen.opened.length)
    const pid = await servedBy(ports[0])
    await good.keeper.stopForUpdate(3000)
    expect(alive(pid!)).toBe(false)
    expect(good.seen.stopped).toEqual(['planned-restart'])
    expect(good.store.pid()).toBeNull()

    const deaf = make({ starts: [{ deafTerm: true }] })
    deaf.keeper.start(deaf.setup)
    await until('the console', () => deaf.seen.opened.length)
    const child = childOf(deaf.keeper)!
    started.add(child)
    await deaf.keeper.stopForUpdate(200)
    expect(deaf.store.pid()).toBe(child.pid)
  })
})

describe('the plain rules', () => {
  it('waits 1, 2, 4, 8, 16 seconds, then no more; two healthy minutes start them over', () => {
    const p = new RestartPolicy()
    expect([1, 2, 3, 4, 5, 6].map(() => p.next(1000))).toEqual([1, 2, 4, 8, 16, null])
    expect(p.next(120_000)).toBe(1)
  })

  it('reads only the two problems a new session would fix', () => {
    expect(endedSessionProblems('{"loginSession":{"problems":["user_lookup","cwd_gone","dns_config"]}}')).toEqual(['user_lookup', 'dns_config'])
    for (const text of ['', 'null', '{}', '{"loginSession":{"problems":"user_lookup"}}']) expect(endedSessionProblems(text), text).toEqual([])
  })

  it('says the reason first and cuts long lines (StartupExitText)', () => {
    const words = exitWords(1, `one\n[t] SERVER EXIT: uncaughtException {"detail":"the lock is held"}\n${'x'.repeat(400)}`, 'hint')
    expect(words).toMatch(/exit code 1\)\.\n\nthe lock is held\n\nLast output:/)
    expect(words).toContain('x'.repeat(300) + '...')
    expect(exitWords(1, '', 'hint')).toContain('No output was captured.')
    expect(timeoutWords(180, 'installing it before starting')).toContain('still installing a Walnut update')
  })
})

describe('the word that this version started', () => {
  it('is said again by a helper that takes the place of one that died with it unread', async () => {
    const heard = path.join(dir, 'heard')
    const helper = path.join(dir, 'helper.cjs')
    // The first one ends at the first line it is sent, as if it had never read it.
    fs.writeFileSync(helper, `const fs = require('node:fs'); process.stdin.on('data', (d) => { if (!fs.existsSync(${JSON.stringify(heard)})) { fs.writeFileSync(${JSON.stringify(heard)}, ''); process.exit(1) } fs.appendFileSync(${JSON.stringify(heard)}, d) })`)
    vi.stubEnv('WALNUT_DESKTOP_CORE', helper)
    vi.stubEnv('WALNUT_DESKTOP_CORE_NODE', process.execPath)
    try {
      startCore({ installStep: () => {}, updateState: () => {}, quitForUpdate: () => {} }).started()
      await until('the word again', () => fs.existsSync(heard) && fs.readFileSync(heard, 'utf8').includes('"op":"started"'))
    } finally {
      vi.unstubAllEnvs()
      for (const end of quits.splice(0)) end()
    }
  })
})
