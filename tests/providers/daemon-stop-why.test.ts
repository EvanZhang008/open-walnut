/**
 * A host's Walnut server that stops says why, once, in its own log.
 *
 * 2026-12-20: a dev host's server was replaced by an update every two hours (the update gap,
 * daemon-update-gap.ts). The instance that ended logged no reason: its log ended with refusals
 * and the gateway's "the leader's link dropped with no notice", written as it closed its own
 * sockets. That was read as an outage of the link, twelve times a day.
 *
 * The class: every way a server is asked to stop names its reason, and the server writes it
 * (STOP_LINE) before it drains. A new ask with no reason fails here.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'
import { SIGNAL_START_WAIT_MS, STOP_LINE, STOP_WHY, stopOnSignals, stopWhyOfSignal } from '../../src/providers/daemon-command-drain.js'
import { testBun } from '../helpers/bun-runtime.js'
import { startDaemonTwin, type DaemonTwin } from '../helpers/daemon-twin.js'
import { compileExtracted, extractNamed } from '../helpers/extracted-free-names.js'

const ROOT = path.resolve(__dirname, '../..')
const STANDALONE = fs.readFileSync(path.join(ROOT, 'src/providers/daemon-standalone.ts'), 'utf8')

/** The stop request as the runtime sets it (daemon-command-drain.test.ts pins the same text and runs stopDaemon). */
const REQUEST = 'requestDaemonShutdown = (why) => { if (exitAsked) return; exitAsked = true; sayWhyItStops(why); void stopDaemon().then((code) => exitRuntime(code)) }'

function tsFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) tsFiles(full, out)
    else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')) out.push(full)
  }
  return out
}

describe('a server that stops says why', () => {
  it('writes one line with the reason before it drains, and only for the first ask', async () => {
    expect(STANDALONE).toContain(REQUEST)
    const logMsg = vi.fn()
    const order: string[] = []
    const run = compileExtracted<{ ask: (why: string) => void; say: (why: string) => void; why: () => string | null }>(
      `let stopWhy = null; let exitAsked = false; let requestDaemonShutdown = null;
      ${extractNamed(STANDALONE, 'sayWhyItStops')}
      ${REQUEST}
      return { ask: requestDaemonShutdown, say: sayWhyItStops, why: () => stopWhy };`, {
        STOP_LINE, DAEMON_START_TS: Date.now() - 7_350_000, sessions: new Map([['a', 1], ['b', 2]]), wsClients: new Set([1, 2, 3]),
        logMsg: (...args: unknown[]) => { order.push('line'); logMsg(...args) },
        stopDaemon: async () => { order.push('drain'); return 0 },
        exitRuntime: (code: number) => { order.push(`exit:${code}`) },
      })
    expect(run.why()).toBeNull()
    run.ask(STOP_WHY.update)
    run.ask(stopWhyOfSignal('SIGTERM'))
    // Asked another way meanwhile (the stop of the server it runs inside): the first reason stands.
    run.say('server stop')
    await Promise.resolve()
    await Promise.resolve()
    expect(order).toEqual(['line', 'drain', 'exit:0'])
    expect(logMsg).toHaveBeenCalledTimes(1)
    const [level, msg, data] = logMsg.mock.calls[0] as [string, string, { why: string; uptimeSec: number; sessions: number; clients: number }]
    expect([level, msg]).toEqual(['info', STOP_LINE])
    expect(data.why).toBe(STOP_WHY.update)
    expect(data.uptimeSec).toBeGreaterThanOrEqual(7_350)
    expect([data.sessions, data.clients]).toEqual([2, 3])
    expect(run.why()).toBe(STOP_WHY.update)
  })

  it('the reasons are told apart, and a signal names itself', () => {
    const reasons = Object.values(STOP_WHY)
    expect(new Set(reasons).size).toBe(reasons.length)
    for (const why of reasons) expect(why.length).toBeGreaterThan(10)
    expect(stopWhyOfSignal('SIGTERM')).toContain('SIGTERM')
    expect(stopWhyOfSignal('SIGINT')).toContain('SIGINT')
    expect(STOP_WHY.update).toContain('update')
  })

  it('a link this server closes as it stops is not logged as a leader that dropped with no notice', () => {
    const lines = STANDALONE.split('\n').filter((line) => line.includes('logMsg(') && line.includes('dropped with no notice while it took calls'))
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatch(/if \(!saidStops && !stopWhy\) logMsg\(/)
  })

  it('a runtime stopped by the process it runs in says the reason that process gave', async () => {
    const said: string[] = []
    const stop = compileExtracted<(why?: string) => Promise<number>>(`${extractNamed(STANDALONE, 'stopRuntime')}\nreturn stopRuntime;`, {
      starting: null, stopStarted: async () => 0, listeningServer: null, daemonInstanceLock: null,
      netSupervisor: { stop: async () => {} }, oneShot: { disposeAll: () => {} }, hostMcp: { closeAll: () => {} },
      usageBudget: { close: () => {} }, budgetControl: { close: () => {} },
      stopTriggerStatePrune: () => Promise.resolve(), releaseWhatAnExitWould: () => {},
      stopWhy: null, STOP_WHY, sayWhyItStops: (why: string) => { said.push(why) },
    })
    await stop('server stop')
    await stop()
    expect(said).toEqual(['server stop', STOP_WHY.unnamed])
    // The server passes its own reason on (in-process-daemon.ts stopInProcessDaemon).
    const inProcess = fs.readFileSync(path.join(ROOT, 'src/providers/in-process-daemon.ts'), 'utf8')
    expect(inProcess).toContain('entry.runtime.stop(reason)')
    // One that ended itself has said why: sayWhyItStops keeps the first reason (the test above).
    expect(extractNamed(STANDALONE, 'stopRuntime')).toContain('sayWhyItStops(why ?? STOP_WHY.unnamed)')
  })

  // The runtime's own exits (its heartbeat: another server took the dir, its parent is gone, its lease ended).
  it('every exit the runtime takes by itself says its reason first', () => {
    const parsed = ts.createSourceFile('daemon-standalone.ts', STANDALONE, ts.ScriptTarget.ES2022, true)
    const exits: number[] = []
    const silent: number[] = []
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'endSelf') {
        const line = parsed.getLineAndCharacterOfPosition(node.getStart(parsed)).line + 1
        exits.push(line)
        // The statements of its own block, up to the exit.
        let block: ts.Node = node
        while (block.parent && !ts.isBlock(block)) block = block.parent
        const before = STANDALONE.slice(block.getStart(parsed), node.getStart(parsed))
        if (!/\bsayWhyItStops\(STOP_WHY\.\w+\)/.test(before)) silent.push(line)
      }
      ts.forEachChild(node, visit)
    }
    visit(parsed)
    expect(exits.length).toBeGreaterThanOrEqual(3)
    expect(silent, 'endSelf calls with no sayWhyItStops(STOP_WHY.x) before them in their block').toEqual([])
  })

  // The class guard: an ask to stop with no reason, anywhere in src.
  it('every ask to stop, in every module, names a reason', () => {
    const asks: string[] = []
    const bare: string[] = []
    for (const file of tsFiles(path.join(ROOT, 'src'))) {
      const text = fs.readFileSync(file, 'utf8')
      if (!/requestDaemonShutdown|requestStop/.test(text)) continue
      const parsed = ts.createSourceFile(file, text, ts.ScriptTarget.ES2022, true)
      const visit = (node: ts.Node): void => {
        if (ts.isCallExpression(node)) {
          const callee = node.expression
          const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : ''
          if (name === 'requestDaemonShutdown' || name === 'requestStop') {
            const at = `${path.relative(ROOT, file)}:${parsed.getLineAndCharacterOfPosition(node.getStart(parsed)).line + 1}`
            asks.push(at)
            const first = node.arguments[0]
            if (!first || (ts.isStringLiteralLike(first) && !first.text.trim()) || first.kind === ts.SyntaxKind.NullKeyword
              || ts.isVoidExpression(first) || ts.isSpreadElement(first) || (ts.isIdentifier(first) && first.text === 'undefined')) bare.push(at)
          }
          // Handed on as a callback (setTimeout(requestDaemonShutdown, 0)): whoever calls it gives no reason.
          for (const arg of node.arguments) {
            if (ts.isIdentifier(arg) && arg.text === 'requestDaemonShutdown') bare.push(`${path.relative(ROOT, file)}:${parsed.getLineAndCharacterOfPosition(arg.getStart(parsed)).line + 1} (handed on as a callback)`)
          }
        }
        ts.forEachChild(node, visit)
      }
      visit(parsed)
    }
    // The asks of today: a handover's three, the service's own restart, the runtime's requestStop, two signals, a trial's end.
    expect(asks.length).toBeGreaterThanOrEqual(8)
    expect(bare, 'asks to stop that name no reason (daemon-command-drain.ts STOP_WHY, stopWhyOfSignal)').toEqual([])
  })
})

/**
 * 2026-12-20: the process's signal handlers went on only once start() had returned, and the port is
 * printed inside it. A parent that read the port and sent SIGTERM at once ended the process by the
 * signal's default action: no stop line, no cleanup (35 of 40 tries; the test below failed 3 of 35).
 *
 * The class: a signal to a server from the moment its entry begins is handled by the server, never
 * by the signal's default action.
 */
describe('a signal to a server that is still starting', () => {
  type Signal = 'SIGTERM' | 'SIGINT'
  function rig(waitMs?: number) {
    const handlers = new Map<Signal, () => void>()
    const asked: string[] = []
    const ends: Signal[] = []
    let takes = false
    const signals = stopOnSignals({
      on: (signal, handler) => { handlers.set(signal, handler) },
      requestStop: (why) => { if (takes) asked.push(why); return takes },
      endBySignal: (signal) => { ends.push(signal) },
      ...(waitMs === undefined ? {} : { waitMs }),
    })
    return {
      asked, ends,
      signal: (signal: Signal) => handlers.get(signal)!(),
      /** The start ended: the runtime takes a stop from here on, and the entry says so. */
      startEnds: () => { takes = true; signals.started() },
    }
  }

  it('is kept, and asked once the start has ended', () => {
    vi.useFakeTimers()
    try {
      const run = rig()
      run.signal('SIGTERM')
      // A second one meanwhile: the first signal's reason stands.
      run.signal('SIGINT')
      expect([run.asked, run.ends]).toEqual([[], []])
      run.startEnds()
      expect(run.asked).toEqual([stopWhyOfSignal('SIGTERM')])
      // The start ended in time: nothing ends the process but the stop it asked for.
      vi.advanceTimersByTime(SIGNAL_START_WAIT_MS * 3)
      expect(run.ends).toEqual([])
    } finally { vi.useRealTimers() }
  })

  it('goes straight to the runtime once it has started, each time', () => {
    const run = rig()
    run.startEnds()
    expect(run.asked).toEqual([])
    run.signal('SIGINT')
    run.signal('SIGTERM')
    expect(run.asked).toEqual([stopWhyOfSignal('SIGINT'), stopWhyOfSignal('SIGTERM')])
    expect(run.ends).toEqual([])
  })

  it.each(['SIGTERM', 'SIGINT'] as const)('%s ends a start that never ends by that signal, as it alone would have, after the wait', (signal) => {
    vi.useFakeTimers()
    try {
      const run = rig()
      run.signal(signal)
      vi.advanceTimersByTime(SIGNAL_START_WAIT_MS - 1)
      expect(run.ends).toEqual([])
      vi.advanceTimersByTime(1)
      expect([run.asked, run.ends]).toEqual([[], [signal]])
    } finally { vi.useRealTimers() }
  })

  // The entry itself: no handler of its own, and the ones it has are on before the runtime exists.
  it('the entry takes its signals before it creates the runtime, and in no other way', () => {
    const parsed = ts.createSourceFile('daemon-standalone.ts', STANDALONE, ts.ScriptTarget.ES2022, true)
    const at = { signals: [] as number[], create: [] as number[], start: [] as number[], started: [] as number[] }
    const own: number[] = []
    const visit = (node: ts.Node, inEntry: boolean, inPort: boolean): void => {
      const entry = inEntry || (ts.isFunctionDeclaration(node) && node.name?.text === 'runDaemonProcess')
      const port = inPort || (entry && ts.isCallExpression(node) && node.expression.getText(parsed) === 'stopOnSignals')
      if (ts.isCallExpression(node)) {
        const callee = node.expression
        const text = callee.getText(parsed)
        const pos = node.getStart(parsed)
        // A listener this file puts on the process, anywhere in it: one for a signal, or for an
        // event not written out (a variable may hold a signal's name). The one inside
        // stopOnSignals' own port is the entry's.
        if (/^process\.(on|once|addListener|prependListener|prependOnceListener)$/.test(text)) {
          const event = node.arguments[0]
          const named = event && ts.isStringLiteralLike(event) ? event.text : null
          if (named === null ? !inPort : named.startsWith('SIG')) own.push(parsed.getLineAndCharacterOfPosition(pos).line + 1)
        }
        if (entry) {
          if (text === 'stopOnSignals') at.signals.push(pos)
          if (text === 'createDaemonRuntime') at.create.push(pos)
          if (text === 'runtime.start') at.start.push(pos)
          if (/^signals\??\.started$/.test(text)) at.started.push(pos)
        }
      }
      ts.forEachChild(node, (child) => visit(child, entry, port))
    }
    visit(parsed, false, false)
    expect(own, 'signal handlers this file installs by itself (stopOnSignals installs the entry\'s)').toEqual([])
    expect([at.signals.length, at.create.length, at.start.length, at.started.length]).toEqual([1, 1, 1, 1])
    expect(at.signals[0]).toBeLessThan(at.create[0])
    expect(at.create[0]).toBeLessThan(at.start[0])
    expect(at.start[0]).toBeLessThan(at.started[0])
    // A start that never ends: the process ends by the signal itself, never with an exit code of its own.
    const entryText = STANDALONE.slice(STANDALONE.indexOf('export async function runDaemonProcess('))
    expect(entryText).toContain('endBySignal: (signal) => { process.removeAllListeners(signal); process.kill(process.pid, signal) },')
  })
})

/** How a process ended: its own exit code, or the signal whose default action ended it. */
function ended(proc: DaemonTwin['proc'], withinMs: number): Promise<{ code: number | null; signal: string | null } | null> {
  if (proc.exitCode !== null || proc.signalCode !== null) return Promise.resolve({ code: proc.exitCode, signal: proc.signalCode })
  return new Promise((resolve) => {
    const late = setTimeout(() => resolve(null), withinMs)
    proc.once('exit', (code, signal) => { clearTimeout(late); resolve({ code, signal }) })
  })
}

/** The server's own log, each line once: the exit's synchronous flush may land the batch in flight a second time (log-appender-core.ts flushSync). */
function logRows(dir: string): Array<{ msg: string; why?: string; uptimeSec?: number }> {
  const logs = fs.readdirSync(dir).filter((f) => /^daemon-.*\.log$/.test(f) && !f.startsWith('daemon-exit-'))
  expect(logs).toHaveLength(1)
  const lines = [...new Set(fs.readFileSync(path.join(dir, logs[0]), 'utf8').split('\n').filter(Boolean))]
  return lines.map((line) => JSON.parse(line) as { msg: string; why?: string; uptimeSec?: number })
}

function expectSaidWhyThenCleanedUp(dir: string): void {
  const rows = logRows(dir)
  const said = rows.filter((row) => row.msg === STOP_LINE)
  expect(said).toHaveLength(1)
  expect(said[0].why).toBe(stopWhyOfSignal('SIGTERM'))
  expect(typeof said[0].uptimeSec).toBe('number')
  const msgs = rows.map((row) => row.msg)
  expect(msgs.indexOf(STOP_LINE)).toBeLessThan(msgs.indexOf('daemon cleanup complete'))
  expect(msgs.filter((msg) => msg.includes('dropped with no notice'))).toEqual([])
}

// The real process manager, a process of its own, stopped the way a service manager stops it.
describe.skipIf(!testBun())('a real server stopped by a signal', () => {
  const mockCli = path.join(ROOT, 'tests/helpers/mock-daemon-process.mjs')

  it('sent the moment its port is read: it ends by itself, its log says the reason, then its cleanup, and no dropped leader', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-stop-why-'))
    const twin = await startDaemonTwin({ home, mockCli })
    try {
      twin.proc.kill('SIGTERM')
      // Its own exit, code 0: a signal's default action would say { code: null, signal: 'SIGTERM' }.
      expect(await ended(twin.proc, 30_000), 'how the server ended within 30 s of its SIGTERM').toEqual({ code: 0, signal: null })
      expectSaidWhyThenCleanedUp(twin.dir)
    } finally {
      await twin.stop()
      fs.rmSync(home, { recursive: true, force: true })
    }
  }, 60_000)

  // Sent as soon as the server's dir is there, which start() itself makes: it lands while start()
  // still runs (or, when this process was held up meanwhile, just after: the test above). It was the
  // signal's default action every time while the handlers went on after start().
  it('sent while it still starts (its dir just made): it finishes the start, then stops the same way', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-stop-why-'))
    let sentAt: 'starting' | null = null
    let watch: ReturnType<typeof setInterval> | null = null
    const twin = await startDaemonTwin({
      home, mockCli,
      whileStarting: (proc, runDir) => {
        // The dir is made by start() itself (startDaemon), so the entry's handlers are on by then.
        watch = setInterval(() => {
          if (!fs.existsSync(runDir)) return
          clearInterval(watch!)
          if (proc.exitCode === null && proc.signalCode === null) { proc.kill('SIGTERM'); sentAt = 'starting' }
        }, 1)
      },
    }).finally(() => { if (watch) clearInterval(watch) })
    try {
      expect(sentAt).toBe('starting')
      expect(await ended(twin.proc, 30_000), 'how the server ended within 30 s of its SIGTERM').toEqual({ code: 0, signal: null })
      expectSaidWhyThenCleanedUp(twin.dir)
      // It was signalled before it served: the start it finished is in its log too.
      expect(logRows(twin.dir).map((row) => row.msg)).toContain('daemon started')
    } finally {
      await twin.stop()
      fs.rmSync(home, { recursive: true, force: true })
    }
  }, 60_000)
})
