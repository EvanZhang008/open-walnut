import fs from 'node:fs'
import os from 'node:os'
import { quotedStrings } from '../helpers/source-literals.js'
import path from 'node:path'
import ts from 'typescript'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { STOP_WHY, createDaemonCommandDrain } from '../../src/providers/daemon-command-drain.js'
import { createDemoDaemonQuiesce } from '../../src/providers/demo-daemon-quiesce-core.js'
import { DaemonSessionGate } from '../../src/providers/daemon-cron-controller.js'
import { createRegistryWriter } from '../../src/providers/registry-writer-core.js'
import { armFilePoolDeadline } from '../../src/providers/file-pool-deadline.js'
import { createHostFix } from '../../src/providers/host-fix-core.js'
import { createClaudeInstall } from '../../src/providers/claude-install-core.js'
import { createClaudeDownload } from '../../src/providers/claude-download-core.js'
import { createDtachBuild } from '../../src/providers/dtach-build-core.js'
import type { ClaudeProbe } from '../../src/providers/host-runtime-core.js'
import { resolveAgentCommand } from '../../src/providers/agent-command-map.js'
import {
  applyTurnRetry, clearTurnRetryStreak, decideTurnRetry, newTurnRetryState, parseTurnErrorLine,
  turnRetryGiveUpText, turnRetryMarkerText, turnRetryMessage, TURN_RETRY_DEFAULTS,
} from '../../src/providers/daemon-core.js'
import { compileExtracted as compile } from '../helpers/extracted-free-names.js'
import { pathWithShim } from '../../src/providers/own-walnut-first.js'
import { SESSION_ADDED_ENV, SESSION_PATH_DIRS, blankSessionIdentity, sessionAddedEnv } from '../../src/providers/session-env.js'
import { busyOpenWords } from '../../src/providers/daemon-busy-words.js'
import { waitsForNews } from '../../src/providers/daemon-repeatable-commands.js'
import { daemonRuntimeText } from '../helpers/daemon-runtime-text.js'
import { fail, settleAnswer } from '../../src/providers/daemon-module-deps.js'
import { handoverRelayHold } from '../../src/providers/daemon-relay-hold.js'
import { appendTail, countReads, replayDaemon, writeSmallStreams } from '../helpers/cron-replay-streams.js'
import { eventually } from '../helpers/wall-clock-cures.js'

function deferred<T = void>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

/**
 * One parse per source text: the runtime's text is a few MB, and parsing it again for every
 * extract held a worker's thread for seconds at a time, long enough on a busy host for vitest's
 * own worker calls to time out ("Timeout calling onTaskUpdate", 2026-11-29).
 */
const parsedSources = new Map<string, ts.SourceFile>()
function parsedSource(source: string): ts.SourceFile {
  let parsed = parsedSources.get(source)
  if (!parsed) {
    parsed = ts.createSourceFile('fixture.ts', source, ts.ScriptTarget.ES2022, true)
    parsedSources.set(source, parsed)
  }
  return parsed
}

function extract(source: string, name: string): string {
  const parsed = parsedSource(source)
  // A function declaration of that name wins over a property or variable of it: a deps object
  // handed to an area module names a command (`cmdStart: (ws, id, cmd) => cmdStart(...)`).
  let found: ts.Node | undefined
  let fallback: ts.Node | undefined
  const visit = (node: ts.Node) => {
    if (ts.isFunctionDeclaration(node) && node.name?.text === name) found = node
    else if (!fallback && (ts.isVariableDeclaration(node) || ts.isPropertyAssignment(node)) && node.name.getText(parsed) === name) fallback = node.initializer
    if (!found) ts.forEachChild(node, visit)
  }
  visit(parsed)
  found ??= fallback
  if (!found) throw new Error(`Missing ${name}`)
  return found.getText(parsed)
}

/**
 * A real host.fix whose first claude probe hangs until it is cancelled: an
 * install-claude-native in flight that only cancel() ends (no process runs).
 * `native()` makes the next fix find Claude Code installed.
 */
function claudeFixInFlight() {
  let installed = false
  const hung = new Promise<ClaudeProbe>(() => {})
  const fix = createHostFix({
    env: { HOME: '/fixture-home' }, os: { platform: () => 'linux', tmpdir: () => '/tmp', uid: () => 1000 },
    runtime: {
      resolveOnPath: () => null,
      probeClaude: (command) => (installed ? Promise.resolve({ found: true, kind: 'native', path: command }) : hung),
    },
    execFile: (_file, _args, _opts, cb) => { queueMicrotask(() => cb(null, '2.1.317 (Claude Code)\n', '')); return { stdin: { end: () => {} } } },
    claudeInstall: createClaudeInstall, claudeDownload: createClaudeDownload, dtachBuild: createDtachBuild,
  })
  return { fix, native: () => { installed = true } }
}

/** The daemon's `NAME = new Set([...])` literal. */
function literalSet(source: string, name: string): Set<string> {
  const match = source.match(new RegExp(name + ' = new Set\\(\\[([\\s\\S]*?)\\]'))
  if (!match) throw new Error(`Missing ${name}`)
  return new Set(quotedStrings(match[1]!))
}

/**
 * The daemon's handleCommand with its real dispatcher. Every module-level name handleCommand
 * reads is handed in (missingNames), whichever branch reads it: what its preamble reads is
 * here, a test's own `environment` adds the handlers it drives.
 */
/** demo.quiesce on a daemon that is no Demo's: it never fences, as on every production host. */
function noDemoQuiesce() {
  return createDemoDaemonQuiesce({
    env: {}, daemonDir: '/tmp/open-walnut', isProdDaemonDir: true, serviceMode: false, keepSessions: false,
    resolve: (...parts) => path.resolve(...parts), basename: (p) => path.basename(p),
    settle: async () => {}, endWarmPool: () => {}, oneShot: () => ({ runs: 0, pool: 0, children: 0 }), acpRuntimes: () => [],
  })
}

/** The reply helpers the command path calls, compiled with the real runtime functions below. */
const COMMAND_PATH = ['handleCommand', 'handleCommandFrame', 'passCommandGates', 'admitCommand', 'handlerThrew', 'cutReply', 'cutAnswer', 'sendAnswer', 'answerFrame', 'answerFnOf', 'answerCommand']
/** A reply frame that names the sendOk / sendError call it stands for (trailing undefined arguments dropped). */
const REPLY = Symbol('reply')
const replyCall = (kind: 'sendOk' | 'sendError', args: unknown[]) => {
  while (args.length && args[args.length - 1] === undefined) args.pop()
  return { [REPLY]: { kind, args } }
}

function compileHandle(source: string, environment: Record<string, unknown>): (ws: unknown, msg: string) => void {
  // The daemon parses a socket's text in handleCommand and handles the frame in handleCommandFrame
  // (a client in its own process hands the object over): both are the command path, with its gates
  // (passCommandGates, admitCommand) and the command table (answerFnOf, answerCommand) it runs.
  const text = COMMAND_PATH.map((name) => extract(source, name)).join('\n')
  const env: Record<string, unknown> = {
    demoQuiesce: noDemoQuiesce(), sendOk: vi.fn(),
    // The table commands (commandAnswers) this run answers by function: the ones a test names.
    commandAnswers: Object.create(null), DRAINED_ANSWERS: literalSet(source, 'DRAINED_ANSWERS'), settleAnswer, fail,
    // A reply frame (okFrame / errorFrame) reaches this run's sendOk / sendError, as the daemon's
    // own sendOk / sendError build and send it.
    okFrame: (...args: unknown[]) => replyCall('sendOk', args), errorFrame: (...args: unknown[]) => replyCall('sendError', args),
    SERVED_PUSHES: literalSet(source, 'SERVED_PUSHES'),
    // The companion's commands for a session of another engine (engine-direct.ts): none is asked in this run.
    ENGINE_COMMANDS: literalSet(source, 'ENGINE_COMMANDS'), engineAsked: () => null,
    isServerClient: compile<(ws: unknown) => boolean>(`return ${extract(source, 'isServerClient')};`, {}),
    servedWalnuts: { note: vi.fn() }, walnutScope: { askedHome: () => '' }, gatewayClientHomes: new WeakMap(),
    // Every command names its Walnut by its first home here (walnut-scope-core.ts): none is aliased in this run.
    adoptCommandHome: (_ws: unknown, cmd: unknown) => cmd,
    BRIDGE_ALLOWED_COMMANDS: new Set(), BRIDGE_SESSION_COMMANDS: new Set(), BRIDGE_READ_COMMANDS: new Set(), FOLLOWER_ALLOWED_COMMANDS: new Set(), LANE_ALLOWED_COMMANDS: new Set(),
    waitsForNews,
    // No act of a person holds a session here, and a write is no moved session's (daemon-standalone.ts).
    asOneStart: (_ws: unknown, _id: unknown, _cmd: unknown, run: () => unknown) => run(),
    primaryHeldByAct: () => false, aroundWrite: (_ws: unknown, _cmd: unknown, write: () => unknown) => write(),
    bridgeHearsSession: () => true, bridgeReadsSession: () => true, followerScope: () => false, safeSend: vi.fn(), sendError: vi.fn(), logMsg: vi.fn(),
    // host_exec runs: none here is resumable, so every read is admitted like other work.
    hostExec: { resumableJob: () => false },
    // A read the shutdown cut is answered once (daemon-standalone.ts cutReply).
    cutReplyIds: new WeakMap(),
    // ...and its wait, if it held one, ends (readsAsked).
    readsAsked: new WeakMap(),
    wasCut: () => false,
    ...environment,
  }
  // The daemon answers through sendFrame (an in-process client takes the object): a
  // socket's text is the frame's JSON, through the safeSend this run watches.
  if (!('sendFrame' in env)) {
    env.sendFrame = (ws: unknown, frame: Record<string | symbol, unknown>) => {
      const call = frame[REPLY] as { kind: 'sendOk' | 'sendError'; args: unknown[] } | undefined
      if (call) return (env[call.kind] as (...a: unknown[]) => void)(...call.args)
      ;(env.safeSend as (ws: unknown, text: string) => void)(ws, JSON.stringify(frame))
    }
  }
  // dispatchCommand reads every command's handler, and a run hands in only those it drives: the
  // names checked are the command path's own.
  return compile(`${text}\n${extract(source, 'dispatchCommand')}\nreturn handleCommand;`, env, { text, declared: ['dispatchCommand', ...COMMAND_PATH] })
}

// The whole runtime: daemon-standalone.ts and its area modules (the process-group helpers are daemon-process-groups.ts).
const standalone = daemonRuntimeText()
/** A daemon's host_exec side with no run: stopDaemon ends the resumable ones (none) and waits for them (no wait). */
const idleHostExec = () => ({ stuck: () => false, endForUpdate: vi.fn(), untilEnded: async () => {} })

/**
 * stopDaemon as its source runs it: the daemon's stopDaemon resolves to the exit code and
 * its caller exits (requestDaemonShutdown: options.exit); past the drain limit it ends hard first
 * (options.hardExit). A daemon process passes process.exit and a SIGKILL of itself as those two,
 * so the compiled daemon gets them as runDaemonProcess wires them, over the injected process.
 */
// The runtime exits through exitRuntime (options.exit, then in process what an exit gives back).
// It says why it stops first (sayWhyItStops; tests/providers/daemon-stop-why.test.ts runs that line).
const STANDALONE_SHUTDOWN = 'requestDaemonShutdown = (why) => { if (exitAsked) return; exitAsked = true; sayWhyItStops(why); void stopDaemon().then((code) => exitRuntime(code)) }'
// A production dir's stop never reaps (tests/providers/in-process-stop-reap.test.ts covers the reap).
const STOP_REAP_OFF = 'const shouldReapOnExit = () => false; const ownsDaemonDir = () => true; const reapAllSessionGroups = async () => {};'
/**
 * What every stop run reads that no stop test is about: the standby watch it stops beside the drain,
 * no launcher (its beat is told only on a service update), the sync registry write past the drain
 * cap, and the exit reap off (STOP_REAP_OFF), so its registry hold is never asked for. And the
 * keep of the sessions' cron cursors (daemon-cron-replay.ts saveCursors: in memory, for the
 * registry write that follows): the runs that record their order say where a stop keeps them, and
 * the exit cleanup's own keep runs on the real tailer and registry writer further down.
 */
const stopRunDefaults = () => ({
  standbyWatch: { stop: vi.fn(async () => {}) },
  launcherBeat: null,
  saveCronCursors: vi.fn(() => false),
  persistRegistryNow: vi.fn(),
  core: { holdRegistryForExit: () => { throw new Error('the exit reap is off in this run') } },
})
const stopDaemonSource = (source: string) => {
  if (!source.includes(STANDALONE_SHUTDOWN)) throw new Error('standalone: requestDaemonShutdown no longer exits with stopDaemon\'s code')
  const options = "const options = { exit: (code) => process.exit(code), hardExit: () => process.kill(process.pid, 'SIGKILL') };"
  return `${options} const exitRuntime = (code) => options.exit(code); const daemonEnv = process.env; let shutdown = null; let requestDaemonShutdown = null; let exitAsked = false; const sayWhyItStops = () => {}; ${STOP_REAP_OFF} const stopDaemon = ${extract(source, 'stopDaemon')}; ${STANDALONE_SHUTDOWN}; return requestDaemonShutdown;`
}
describe('daemon command drain', () => {
  const source = standalone
  const createDrain = createDaemonCommandDrain
  it('cancels only an absent initial start and rejects its late command without spawning', async () => {
    const cancelled = new Set<string>();
    const gate = new DaemonSessionGate();
    const startSessionProcess = vi.fn(async () => ({ pid: 42, offset: 0 }));
    const sendOk = vi.fn();
    const kill = vi.fn();
    const commands = compile<{ cancel: Function; start: Function }>(
      `${extract(source, 'cancelledStartPath')}\n${extract(source, 'cmdCancelPendingStart')}\n${extract(source, 'cmdStart')}\nreturn { cancel: cmdCancelPendingStart, start: cmdStart };`, {
        DAEMON_DIR: '/fixture', path, Buffer, sessionStartGate: gate,
        sessions: new Map(), acp: { hasWorker: () => false }, process: { kill },
        fs: { existsSync: (p: string) => cancelled.has(p), promises: { mkdir: async () => {}, writeFile: async (p: string) => { cancelled.add(p); } } },
        sessionStopVersions: new Map(), cronRuntime: () => null, startInItsPlace: startSessionProcess, addSubscriber: vi.fn(), sendOk, sendError: vi.fn(),
        // The frame names no arguments, so no argv file is read (cli-argv-files.ts).
        cliArgvFiles: { resolveRefs: (args: string[]) => ({ args, missing: [] }), rememberRefs: vi.fn() }, logMsg: vi.fn(),
      });
    await commands.cancel({}, 1, { sid: 'late-start' });
    expect(sendOk).toHaveBeenCalledWith({}, 1, { cancelled: true, alive: false });
    await expect(commands.start({}, 2, { sid: 'late-start' })).rejects.toThrow('Initial start was cancelled');
    expect(startSessionProcess).not.toHaveBeenCalled();
    expect(kill).not.toHaveBeenCalled();
  });

  it('waits behind a start and leaves its confirmed process untouched', async () => {
    const gate = new DaemonSessionGate();
    const pending = deferred();
    const sessions = new Map<string, unknown>();
    const starting = gate.run('live-start', async () => { await pending.promise; sessions.set('live-start', { state: 'running', pid: 42 }); });
    const writeFile = vi.fn();
    const kill = vi.fn();
    const sendOk = vi.fn();
    const cancel = compile<Function>(`${extract(source, 'cancelledStartPath')}\n${extract(source, 'cmdCancelPendingStart')}\nreturn cmdCancelPendingStart;`, {
      DAEMON_DIR: '/fixture', path, Buffer, sessionStartGate: gate, sessions,
      acp: { hasWorker: () => false }, process: { kill }, fs: { promises: { mkdir: vi.fn(), writeFile } }, sendOk, sendError: vi.fn(),
    });
    const cancelling = cancel({}, 1, { sid: 'live-start' });
    await Promise.resolve();
    expect(sendOk).not.toHaveBeenCalled();
    pending.resolve();
    await starting;
    await cancelling;
    expect(sendOk).toHaveBeenCalledWith({}, 1, { cancelled: false, alive: true, pid: 42 });
    expect(kill).toHaveBeenCalledExactlyOnceWith(42, 0);
    expect(writeFile).not.toHaveBeenCalled();
  });

  it('closes admission immediately while preserving already accepted work and its result', async () => {
    const drain = createDrain()
    const send = deferred<string>()
    const stop = deferred()
    expect(drain.run(() => 7)).toBe(7)
    expect(drain.run(() => send.promise)).toBe(send.promise)
    drain.run(() => stop.promise)
    let finished = false
    const closing = drain.close().then(() => { finished = true })
    expect(drain.closed).toBe(true)
    const rejectedWork = vi.fn()
    expect(() => drain.run(rejectedWork)).toThrow('shutting down')
    expect(rejectedWork).not.toHaveBeenCalled()
    send.resolve('delivered')
    await send.promise
    expect(finished).toBe(false)
    stop.resolve()
    await closing
    expect(finished).toBe(true)
    await drain.close()
  })

  it.each(['ESRCH', 'EPERM', 'EIO'])('only ESRCH proves that a process group has exited (%s)', (code) => {
    const kill = vi.fn(() => { throw Object.assign(new Error(code), { code }) })
    const alive = compile<(pid: number) => boolean>(`${extract(source, 'isProcessGroupAlive')}\nreturn isProcessGroupAlive;`, { send: kill, onlyKeptLeft: () => false })
    expect(alive(4242)).toBe(code !== 'ESRCH')
    expect(kill).toHaveBeenCalledExactlyOnceWith(-4242, 0)
    kill.mockClear()
    for (const pid of [-1, 0, 1, 1.5, NaN]) expect(alive(pid)).toBe(false)
    expect(kill).not.toHaveBeenCalled()
  })

  it('persists the retry budget with the live process registry', () => {
    const turnRetry = { attempts: 2, streakStartedAt: 100, lastAttemptAt: 200, lastHandledV: 300 }
    const sessions = new Map([['session', { state: 'running', pid: 4242, turnRetry }]])
    const writeFileSync = vi.fn()
    const registryFs = { writeFileSync, unlinkSync: vi.fn(), openSync: () => 123, fsyncSync: vi.fn(), closeSync: vi.fn(), renameSync: vi.fn(), promises: fs.promises }
    // The daemon writes through the one registry writer (registry-writer-core.ts), imported into daemon-core.ts.
    expect(fs.readFileSync(path.resolve('src/providers/daemon-core.ts'), 'utf8')).toMatch(/createRegistryWriter\(\{/)
    const writer = createRegistryWriter({
      fs: registryFs as unknown as typeof fs, dirname: path.dirname, file: '/fixture/sessions.json', sessions, now: () => 0,
      strict: () => true, log: vi.fn(), armDeadline: armFilePoolDeadline,
    })
    writer.writeSync()
    expect(JSON.parse(writeFileSync.mock.calls[0][1]).sessions.session.turnRetry).toEqual(turnRetry)
  })

  it('preserves the retry budget when adopting a live CLI without scheduling another message', async () => {
    const turnRetry = { attempts: 2, streakStartedAt: 100, lastAttemptAt: 200, lastHandledV: 300 }
    const entry = { pid: 4242, startTime: 'start', bootId: 'boot', jsonlPath: '/fixture/session.jsonl', args: ['cli'], turnRetry }
    const sessions = new Map<string, { turnRetry?: typeof turnRetry; turnRetryTimer?: unknown }>()
    // The adopt folds both states in one async pass (stream-fold-core.ts foldFile).
    const streamFold = { foldFile: async () => ({ fold: {}, task: {}, boundary: 400, checkpointV: 0 }) }
    const adopt = compile<(sid: string, value: typeof entry) => Promise<{ turnRetry?: typeof turnRetry }>>(
      `return ${extract(source, 'createAdoptedSession')};`,
      // The adopt also stamps a cron origin and reads where its stderr cause starts; none of
      // these is what this test is about, so each is stubbed to its "nothing known" answer.
      { streamFold, processStartedAtMs: () => null, cronProcess: () => ({ identity: 'fixture' }), budgetStopGroups: new Map(), Subscribers: Set, adoptStderrMark: async () => ({}) },
    )
    sessions.set('session', await adopt('session', entry))
    expect(sessions.get('session')?.turnRetry).toEqual(turnRetry)
    expect(sessions.get('session')?.turnRetryTimer).toBeUndefined()
  })

  it('pauses only when untracked operations have finished and can resume after refusal', async () => {
    const drain = createDrain()
    const download = deferred()
    drain.admit(() => download.promise)
    expect(() => drain.pause()).toThrow('active operations')
    expect(drain.closed).toBe(false)
    download.resolve()
    await download.promise
    const send = deferred()
    drain.admit(() => drain.run(() => send.promise))
    const paused = drain.pause()
    expect(drain.closed).toBe(true)
    expect(drain.stopping).toBe(false)
    expect(() => drain.admit(() => {})).toThrow('shutting down')
    let drained = false
    const waiting = paused.drained.then(() => { drained = true })
    await Promise.resolve()
    expect(drained).toBe(false)
    send.resolve()
    await waiting
    paused.resume()
    expect(drain.admit(() => 7)).toBe(7)
    const finalPause = drain.pause()
    await drain.close()
    finalPause.resume()
    expect(drain.stopping).toBe(true)
    expect(() => drain.admit(() => {})).toThrow('shutting down')
  })

  it('a forced pause (an overdue update) goes over open requests but still drains the commands that change a session', async () => {
    const drain = createDrain()
    const scan = deferred()
    drain.admit(() => scan.promise)
    const send = deferred()
    drain.admit(() => drain.run(() => send.promise))
    expect(() => drain.pause()).toThrow('active operations')
    const paused = drain.pause(undefined, { force: true })
    expect(drain.closed).toBe(true)
    let drained = false
    const waiting = paused.drained.then(() => { drained = true })
    await Promise.resolve()
    expect(drained).toBe(false)
    send.resolve()
    await waiting
    // The open request was not waited for.
    expect(drained).toBe(true)
    paused.resume()
    scan.resolve()
  })

  it('a rejected command does not strand shutdown or change its rejection', async () => {
    const drain = createDrain()
    const write = deferred()
    const result = drain.run(() => write.promise)
    const closing = drain.close()
    write.reject(new Error('write failed'))
    await expect(result).rejects.toThrow('write failed')
    await closing
    expect(() => createDrain().run(() => { throw new Error('sync failure') })).toThrow('sync failure')
  })

  it.each([
    { cmd: 'start' }, { cmd: 'send' }, { cmd: 'sendRaw' }, { cmd: 'stop' },
    { cmd: 'hooks.configure' }, { cmd: 'cron.supervision' }, { cmd: 'bridgeResume' }, { cmd: 'service.handover' }, { cmd: 'service.update' },
    // walnut-trigger: configure/run/ack all persist, so shutdown must wait for
    // them; triggers.test writes nothing and stays on the plain admit path.
    { cmd: 'triggers.configure' }, { cmd: 'triggers.run' }, { cmd: 'triggers.ack' },
    { cmd: 'agent.start', engine: 'claude' }, { cmd: 'agent.send', engine: 'claude' },
    { cmd: 'agent.steer', engine: 'claude' }, { cmd: 'agent.stop', engine: 'claude' },
  ])('drains accepted native delivery or persistence through the actual dispatcher: %j', async (frame) => {
    const daemonCommands = createDrain()
    const accepted = deferred()
    // An answer function answers with its Answer; the other handlers ignore what this resolves to.
    const operation = vi.fn(() => accepted.promise.then(() => ({ ok: true, data: {} })))
    const sendError = vi.fn()
    const handle = compileHandle(source, {
      daemonCommands, sendError, logMsg: vi.fn(), BRIDGE_ALLOWED_COMMANDS: new Set(), SERVED_PUSHES: new Set(), resolveAgentCommand,
      cmdStart: operation, cmdSend: operation, cmdSendRaw: operation, cmdStop: operation,
      cmdCronSupervision: operation, cmdBridgeResume: operation, cmdServiceHandover: operation,
      triggerSet: { cmdTriggersConfigure: operation },
      // hooks.configure, triggers.run and triggers.ack are answer functions, drained by DRAINED_ANSWERS.
      commandAnswers: { 'hooks.configure': operation, 'triggers.run': operation, 'triggers.ack': operation },
    })
    handle({}, JSON.stringify({ id: 1, ...frame }))
    let closed = false
    const closing = daemonCommands.close().then(() => { closed = true })
    handle({}, JSON.stringify({ id: 2, cmd: 'start' }))
    expect(operation).toHaveBeenCalledTimes(1)
    expect(sendError).toHaveBeenCalledWith({}, 2, expect.stringContaining('shutting down'))
    await Promise.resolve()
    expect(closed).toBe(false)
    accepted.resolve()
    await closing
  })

  /**
   * The daemon's handover, compiled with its real dispatcher, so a host.fix sent
   * through it (`fixFrame`) is tracked exactly as the daemon tracks it. The shutdown
   * a handover requests is stopDaemon: it cancels the fix, then drains.
   */
  function handoverFixture(fault?: 'persist' | 'prepare' | 'published' | 'reply', updating = false, cronDrain = Promise.resolve(), hostFix: { cancel: () => boolean; cancellable?: boolean } = { cancel: () => false }) {
    const daemonCommands = createDrain()
    const order: string[] = []
    // The reason each stop was asked with (daemon-command-drain.ts STOP_WHY).
    const whys: string[] = []
    const fixReplies: unknown[] = []
    // The restart mark (daemon-restart-mark.ts): down with the pause, off when a handover does not happen.
    const mark = { note: vi.fn(), clear: vi.fn() }
    let closing: Promise<void> | undefined
    const prepare = vi.fn(async () => {
      order.push('prepare')
      if (fault === 'prepare') throw new Error('snapshot refused')
      if (fault === 'published') throw Object.assign(new Error('snapshot sync failed'), { code: 'handover-published' })
    })
    const handover = `let handoverPrepared = false; let serviceUpdateRequested = false; let hostFixWork; const execHolds = ${extract(source, 'execHolds')}; let armedSwap = null; const options = {}; const relaysHolding = ${extract(source, 'relaysHolding')}; ${['swapHeldBy', 'pauseForSwap', 'endForcedOver', 'endUnadoptedWork', 'cmdServiceHandover'].map((n) => extract(source, n)).join('\n')};`
    const result = compile<{ handle: (ws: unknown, id: number, cmd: unknown) => Promise<void>; prepared: () => boolean; dispatch: (ws: unknown, id: number, cmd: unknown) => unknown }>(
      `${handover}
      ${extract(source, 'dispatchCommand')}
      return { handle: cmdServiceHandover, prepared: () => handoverPrepared, dispatch: dispatchCommand };`, {
        daemonCommands, busyOpenWords, SERVICE_MODE: updating, DAEMON_INSTANCE_ID: 'old-instance', HOME_DIR: '/fixture', REGISTRY_FILE: '/fixture/sessions.json',
        setTimeout, clearTimeout, hostFix, logMsg: vi.fn(), BRIDGE_ALLOWED_COMMANDS: new Set(), resolveAgentCommand,
        // host.fix is a case of the dispatcher, no command of its table.
        answerFnOf: () => null,
        ENGINE_COMMANDS: new Set(),
        cronRuntime: {
          pause: () => ({ drained: cronDrain, resume: () => { order.push('cronResume') } }),
          close: async () => { order.push('cronClose'); await cronDrain },
        },
        process: { platform: 'linux', pid: 4242 }, os: { userInfo: () => ({ uid: 501 }) },
        readStartTime: () => 'start', readStartTimeAsync: async () => 'start', readRegistry: () => ({}), handoverHooks: () => null,
        acp: { workers: new Map(), holdingWorkers: () => 0 }, sttRelayPending: new Map(), launchRelayPending: new Map(),
        controlRelayPending: new Map(), messageRelayPending: new Map(), gatewayRelayPending: new Map(), gatewayWaiting: new Set(),
        // The handover's relay rule (daemon-relay-hold.ts), real; no relay or waiting call is open in these runs.
        handoverRelayHold, openGatewayRelays: () => [], gatewayWaitingCount: () => 0,
        // No host_exec run here; a running one refuses the handover (daemon-service-handover-busy-twins-e2e.test.ts).
        hostExec: { running: () => 0, holding: () => 0 },
        noteRestarting: mark.note, clearRestartMark: mark.clear,
        prepareDaemonServiceHandover: prepare, cronRuntimeCore: { prepareDaemonServiceHandover: prepare },
        // The runtime's child functions and env, handed to the handover's probes (daemon-child-spawn.ts).
        childUse: {},
        persistRegistryDurable: async (strict: boolean) => {
          expect(strict).toBe(true)
          order.push('persist')
          if (fault === 'persist') throw new Error('registry refused')
        },
        sendError: (_ws: unknown, _id: number, _error: string, data: unknown) => {
          expect(data).toEqual({ updateStarted: true, instanceId: 'old-instance' })
          order.push('failedUpdateReply')
        },
        sendOk: (_ws: unknown, id: number, data: unknown) => {
          if (id !== 1) { fixReplies.push(data); return }
          order.push('reply'); if (fault === 'reply') throw new Error('socket closed')
        },
        waitForHandoverReceipt: async () => { order.push('receipt') },
        STOP_WHY,
        requestDaemonShutdown: (why: string) => { order.push('shutdown'); whys.push(why); hostFix.cancel(); closing = daemonCommands.close() },
      },
      { text: handover, declared: ['dispatchCommand'] },
    )
    return {
      ...result, daemonCommands, order, whys, prepare, fixReplies, mark, closing: () => closing,
      // As handleCommand sends every frame: admit(dispatchCommand).
      fixFrame: (action: string) => daemonCommands.admit(() => result.dispatch({}, 7, { cmd: 'host.fix', action })) as Promise<unknown>,
      request: () => daemonCommands.admit(() => daemonCommands.run(() => result.handle({}, 1, {
        cmd: updating ? 'service.update' : 'service.handover', stateDir: '/fixture/service', instanceId: 'old-instance',
      }))),
    }
  }

  it('drains an in-flight send before snapshotting without waiting for its own handover RPC', async () => {
    const fixture = handoverFixture()
    const send = deferred()
    fixture.daemonCommands.admit(() => fixture.daemonCommands.run(() => send.promise))
    const result = fixture.request()
    expect(fixture.daemonCommands.closed).toBe(true)
    expect(fixture.order).toEqual([])
    // Paused: a call now is turned away as stopping, so the mark is down before the drain.
    expect(fixture.mark.note).toHaveBeenCalledTimes(1)
    send.resolve()
    await result
    await fixture.closing()
    expect(fixture.order).toEqual(['persist', 'prepare', 'reply', 'receipt', 'shutdown'])
    expect(fixture.whys).toEqual([STOP_WHY.handover])
    expect(fixture.prepared()).toBe(true)
    expect(fixture.mark.clear).not.toHaveBeenCalled()
  })

  it('does not wait for a Claude Code install in flight: the shutdown after the handover stops it', async () => {
    const claude = claudeFixInFlight()
    const fixture = handoverFixture(undefined, false, Promise.resolve(), claude.fix)
    const install = fixture.fixFrame('install-claude-native')
    // A second ask while it runs answers busy and is not the one the handover skips.
    await fixture.fixFrame('update-claude')
    await fixture.request()
    // Nothing stopped it before the handover was committed (prepared, answered).
    expect(fixture.order).toEqual(['persist', 'prepare', 'reply', 'receipt', 'shutdown'])
    await install
    await fixture.closing()
    expect(fixture.fixReplies).toEqual([
      { result: expect.objectContaining({ action: 'update-claude', error: 'busy' }) },
      { result: expect.objectContaining({ action: 'install-claude-native', ok: false, error: 'cancelled' }) },
    ])
  })

  it('a handover that fails leaves the Claude Code install running, and admission reopens', async () => {
    const claude = claudeFixInFlight()
    const fixture = handoverFixture('prepare', false, Promise.resolve(), claude.fix)
    const install = fixture.fixFrame('install-claude-native')
    await expect(fixture.request()).rejects.toThrow('refused')
    expect(claude.fix.running).toBe('install-claude-native')
    expect(fixture.daemonCommands.admit(() => 'accepted')).toBe('accepted')
    // This daemon carries on: nothing waits for another one.
    expect(fixture.mark.note).toHaveBeenCalledTimes(1)
    expect(fixture.mark.clear).toHaveBeenCalledTimes(1)
    // It runs on to its own end; a cancel (the next real shutdown) is what ends it here.
    claude.fix.cancel()
    await install
    expect(fixture.fixReplies).toEqual([{ result: expect.objectContaining({ error: 'cancelled' }) }])
    claude.native()
    const again = await fixture.daemonCommands.admit(() => fixture.daemonCommands.run(() => claude.fix.run('install-claude-native')))
    expect(again).toMatchObject({ ok: true, skipped: true, claude: { version: '2.1.317' } })
  })

  it('a gcc install in flight is still waited for: the handover is refused, the install never signalled', async () => {
    vi.useFakeTimers()
    try {
      const kill = vi.fn()
      let finishInstall: (() => void) | undefined
      const fix = createHostFix({
        env: { HOME: '/fixture-home' }, os: { platform: () => 'linux', tmpdir: () => '/tmp', uid: () => 0 },
        runtime: { resolveOnPath: () => null, probeClaude: async () => ({ found: false }) },
        // dnf is found at once, and its install answers only when the test lets it: a
        // package manager mid-transaction, inside its own 5-minute limit.
        execFile: (file, _args, _opts, cb) => {
          if (file === '/bin/sh') queueMicrotask(() => cb(null, '/usr/bin/dnf\n', ''))
          else finishInstall = () => cb(null, '', '')
          return { pid: 4321, stdin: { end: () => {} } }
        },
        kill, claudeInstall: createClaudeInstall, claudeDownload: createClaudeDownload, dtachBuild: createDtachBuild,
      })
      const fixture = handoverFixture(undefined, false, Promise.resolve(), fix)
      const install = fixture.fixFrame('install-compiler')
      expect(fix.running).toBe('install-compiler')
      await vi.waitFor(() => expect(finishInstall).toBeDefined())
      let failure: unknown
      const handover = fixture.request().catch((error) => { failure = error })
      await vi.advanceTimersByTimeAsync(15_000)
      await handover
      expect(String(failure)).toContain('timed out')
      expect(kill).not.toHaveBeenCalled()
      expect(fix.running).toBe('install-compiler')
      expect(fixture.order).toEqual([])
      finishInstall!()
      await install
      expect(fixture.fixReplies).toEqual([{ result: expect.objectContaining({ action: 'install-compiler', error: 'verify-failed' }) }])
      expect(kill).not.toHaveBeenCalled()
    } finally { vi.useRealTimers() }
  })

  it.each(['persist', 'prepare'] as const)('reopens admission after a %s refusal without shutting down', async (fault) => {
    const fixture = handoverFixture(fault)
    await expect(fixture.request()).rejects.toThrow('refused')
    expect(fixture.prepared()).toBe(false)
    expect(fixture.daemonCommands.admit(() => 'accepted')).toBe('accepted')
    expect(fixture.order).not.toContain('shutdown')
    expect(fixture.order).not.toContain('reply')
  })

  it('keeps admission closed after snapshot publication even when fsync fails', async () => {
    const fixture = handoverFixture('published')
    await expect(fixture.request()).rejects.toThrow('snapshot sync failed')
    await fixture.closing()
    expect(fixture.prepared()).toBe(true)
    expect(fixture.daemonCommands.closed).toBe(true)
    expect(() => fixture.daemonCommands.admit(() => 'new input')).toThrow('shutting down')
    expect(fixture.order).toEqual(['persist', 'prepare', 'shutdown'])
    expect(fixture.whys).toEqual([STOP_WHY.handover])
  })

  it('does not reopen admission when the confirmation reply fails after the snapshot is prepared', async () => {
    const fixture = handoverFixture('reply')
    await expect(fixture.request()).rejects.toThrow('socket closed')
    await fixture.closing()
    expect(fixture.prepared()).toBe(true)
    expect(fixture.daemonCommands.closed).toBe(true)
    expect(fixture.order).toEqual(['persist', 'prepare', 'reply', 'receipt', 'shutdown'])
  })

  it.each([false, true])('managed update closes recovery and persists before shutdown, including persistence failure (%s)', async (fails) => {
    const fixture = handoverFixture(fails ? 'persist' : undefined, true)
    await fixture.request()
    await fixture.closing()
    expect(fixture.prepared()).toBe(true)
    expect(fixture.daemonCommands.closed).toBe(true)
    expect(fixture.prepare).not.toHaveBeenCalled()
    expect(fixture.order).toEqual(['cronClose', 'persist', fails ? 'failedUpdateReply' : 'reply', 'receipt', 'shutdown'])
    expect(fixture.whys).toEqual([fails ? STOP_WHY.updateFailed : STOP_WHY.update])
  })

  it.each(['native', 'cron'] as const)('abandons an update with stuck %s work without dropping it or keeping admission closed', async (kind) => {
    vi.useFakeTimers()
    const pending = deferred()
    try {
      const fixture = handoverFixture(undefined, true, kind === 'cron' ? pending.promise : Promise.resolve())
      if (kind === 'native') fixture.daemonCommands.admit(() => fixture.daemonCommands.run(() => pending.promise))
      let failure: unknown
      let finished = false
      const updating = fixture.request().catch((error) => { failure = error }).finally(() => { finished = true })
      await vi.advanceTimersByTimeAsync(15_000)
      expect(finished).toBe(true)
      expect(String(failure)).toContain('timed out')
      expect(fixture.prepared()).toBe(false)
      expect(fixture.daemonCommands.admit(() => 'accepted')).toBe('accepted')
      expect(fixture.order).toEqual(['cronResume'])
      pending.resolve()
      await updating
      await vi.advanceTimersByTimeAsync(60_000)
      expect(fixture.order).toEqual(['cronResume'])
      await fixture.request()
      await fixture.closing()
      expect(fixture.order).toEqual(['cronResume', 'cronClose', 'persist', 'reply', 'receipt', 'shutdown'])
      expect(vi.getTimerCount()).toBe(0)
    } finally { pending.resolve(); vi.useRealTimers() }
  })

  it.each([0, 40, null])('waits for the confirmation connection to close, bounded when it never closes (%s)', async (closeAfter) => {
    vi.useFakeTimers()
    try {
      const ws = { readyState: closeAfter === 0 ? 3 : 1 }
      const wait = compile<(socket: typeof ws) => Promise<void>>(`${extract(source, 'waitForHandoverReceipt')}\nreturn waitForHandoverReceipt;`, { Date, setTimeout, daemonEnv: {} })
      let finished = false
      const receipt = wait(ws).then(() => { finished = true })
      if (closeAfter !== null && closeAfter > 0) setTimeout(() => { ws.readyState = 3 }, closeAfter)
      await vi.advanceTimersByTimeAsync(30)
      expect(finished).toBe(closeAfter === 0)
      await vi.advanceTimersByTimeAsync(1470)
      await receipt
      expect(finished).toBe(true)
      expect(vi.getTimerCount()).toBe(0)
    } finally { vi.useRealTimers() }
  })

  it('does not wait for a download but still reports its late failure', async () => {
    const daemonCommands = createDrain()
    const download = deferred()
    const cmdVscodeEnsure = vi.fn(() => download.promise)
    const sendError = vi.fn()
    const handle = compileHandle(source, {
      // vscode.ensure is the fs write module's answer (daemon-fs-write.ts), not drained.
      daemonCommands, commandAnswers: { 'vscode.ensure': cmdVscodeEnsure }, sendError, logMsg: vi.fn(), BRIDGE_ALLOWED_COMMANDS: new Set(),
    })
    handle({}, JSON.stringify({ id: 1, cmd: 'vscode.ensure' }))
    await daemonCommands.close()
    handle({}, JSON.stringify({ id: 2, cmd: 'vscode.ensure' }))
    expect(cmdVscodeEnsure).toHaveBeenCalledTimes(1)
    expect(sendError).toHaveBeenCalledWith({}, 2, expect.stringContaining('shutting down'))
    download.reject(new Error('download failed'))
    await Promise.resolve()
    expect(sendError).toHaveBeenCalledWith({}, 1, expect.stringContaining('download failed'))
  })

  it.each([[false, false], [true, false], [false, true]])('shutdown drains commands with cron failure=%s and service update=%s', async (cronFails, updating) => {
    const daemonCommands = createDrain()
    const work = deferred()
    daemonCommands.run(() => work.promise)
    const cron = deferred()
    const exited = deferred<number>()
    const order: string[] = []
    const exit = vi.fn((code: number) => { order.push(`exit:${code}`); exited.resolve(code) })
    const hostFix = { cancel: vi.fn(() => false) }
    const standbyWatch = { stop: vi.fn(async () => {}) }
    const launcherBeat = { leaving: vi.fn() }
    const stop = compile<() => void>(stopDaemonSource(source), {
      ...stopRunDefaults(), standbyWatch, launcherBeat,
      daemonCommands, hostFix, hostExec: idleHostExec(), RESUMABLE_RUN_ENDED: 'resumable run ended', releaseGatewayWaiters: vi.fn(),
      releaseGatewayRelays: () => { order.push('relays') },
      noteRestarting: () => { order.push('mark') }, noteLeaderLinks: () => {}, tellSwapAhead: () => {}, unadoptedEnding: null,
      cronRuntime: { close: vi.fn(() => cron.promise) },
      netSupervisor: { stop: vi.fn(async () => {}), shutdown: vi.fn(async () => {}) },
      saveCronCursors: () => { order.push('cursors'); return true },
      persistRegistryDurable: async () => { order.push('persist') },
      cleanup: (opts: { registrySaved?: boolean }) => { order.push(`cleanup:${opts.registrySaved}`) },
      server: { stop: () => { order.push('server') } },
      httpServer: { close: () => { order.push('server') } },
      daemonInstanceLock: { release: async () => { order.push('release') } },
      process: { exit, env: {} }, serviceUpdateRequested: updating, logMsg: vi.fn(),
    })
    stop()
    stop()
    expect(daemonCommands.closed).toBe(true)
    if (cronFails) cron.reject(new Error('cron persistence failed'))
    else cron.resolve()
    await Promise.resolve()
    await Promise.resolve()
    // The mark goes down first; nothing else until the drain ends.
    expect(order).toEqual(['mark'])
    work.resolve()
    expect(await exited.promise).toBe(cronFails || updating ? 1 : 0)
    // Relays the server still has are answered once the drain is done (answers still came during it).
    // The cron cursors are kept once, when the drain is over and ahead of the stop's one registry
    // write, which holds them: the exit cleanup is told the registry is saved and keeps none again.
    expect(order).toEqual(['mark', 'cursors', 'relays', 'persist', 'cleanup:true', 'server', 'release', `exit:${cronFails || updating ? 1 : 0}`])
    expect(exit).toHaveBeenCalledTimes(1)
    expect(hostFix.cancel).toHaveBeenCalledTimes(1)
    expect(standbyWatch.stop).toHaveBeenCalledTimes(1)
    expect(launcherBeat.leaving).toHaveBeenCalledTimes(updating ? 1 : 0)
  })

  // S7-H1 (2026-11-22 review): past the cap the file pool may be wedged (the very case the cap is
  // for), and an await of an async registry write there never returned: the stop hung half shut.
  it('shutdown ends after its drain limit when a command never settles, saving the registry first, synchronously', async () => {
    const daemonCommands = createDrain()
    daemonCommands.run(() => new Promise(() => {}))
    const exited = deferred<number>()
    const order: string[] = []
    const logMsg = vi.fn()
    const stop = compile<() => void>(stopDaemonSource(source), {
      ...stopRunDefaults(),
      daemonCommands, hostFix: { cancel: vi.fn(() => false) }, hostExec: idleHostExec(), RESUMABLE_RUN_ENDED: 'resumable run ended', releaseGatewayWaiters: vi.fn(),
      releaseGatewayRelays: () => { order.push('relays') }, noteRestarting: () => { order.push('mark') }, noteLeaderLinks: () => {}, tellSwapAhead: () => {}, unadoptedEnding: null,
      cronRuntime: { close: vi.fn(async () => {}) }, netSupervisor: { stop: vi.fn(async () => {}), shutdown: vi.fn(async () => {}) },
      // A wedged pool: an async write never settles.
      persistRegistryDurable: () => new Promise(() => {}), persistRegistryNow: () => { order.push('persist') },
      saveCronCursors: () => { order.push('cursors'); return true },
      cleanup: (opts: { registrySaved?: boolean }) => { order.push(`cleanup:${opts.registrySaved}`) },
      server: { stop: () => {} }, httpServer: { close: () => {} },
      daemonInstanceLock: { release: async () => {} },
      process: {
        exit: (code: number) => { order.push(`exit:${code}`); exited.resolve(code) },
        kill: (pid: number, signal: string) => { order.push(`kill:${pid}:${signal}`) },
        pid: 4242, env: { WALNUT_DAEMON_SHUTDOWN_DRAIN_MS: '50' },
      },
      serviceUpdateRequested: false, logMsg,
    })
    stop()
    expect(await exited.promise).toBe(0)
    // Saved first, then ended hard: a stuck pool thread would keep a normal exit from returning.
    // The cron cursors are kept in memory before that one synchronous write, never by a write of their own.
    expect(order).toEqual(['mark', 'cursors', 'relays', 'persist', 'cleanup:true', 'kill:4242:SIGKILL', 'exit:0'])
    expect(logMsg).toHaveBeenCalledWith('warn', expect.stringContaining('after the drain limit'), { limitMs: 50 })
  })

  // S7-L2: a strict registry write that fails rejected past cleanup(): no exit write, no pid or
  // port removal, no lock release.
  it('shutdown still cleans up and exits when the registry write fails', async () => {
    const exited = deferred<number>()
    const order: string[] = []
    const logMsg = vi.fn()
    const stop = compile<() => void>(stopDaemonSource(source), {
      ...stopRunDefaults(),
      daemonCommands: createDrain(), hostFix: { cancel: vi.fn(() => false) }, hostExec: idleHostExec(), RESUMABLE_RUN_ENDED: 'resumable run ended', releaseGatewayWaiters: vi.fn(),
      releaseGatewayRelays: vi.fn(), noteRestarting: vi.fn(), noteLeaderLinks: () => {}, tellSwapAhead: () => {}, unadoptedEnding: null,
      cronRuntime: { close: vi.fn(async () => {}) }, netSupervisor: { stop: vi.fn(async () => {}), shutdown: vi.fn(async () => {}) },
      persistRegistryDurable: async () => { throw new Error('EIO: fsync') }, persistRegistryNow: vi.fn(),
      saveCronCursors: () => { order.push('cursors'); return true },
      cleanup: (opts: { registrySaved?: boolean }) => { order.push(`cleanup:${opts.registrySaved}`) },
      server: { stop: () => {} }, httpServer: { close: () => {} },
      daemonInstanceLock: { release: async () => { order.push('release') } },
      process: { exit: (code: number) => { order.push(`exit:${code}`); exited.resolve(code) }, env: {} },
      serviceUpdateRequested: false, logMsg,
    })
    stop()
    await exited.promise
    // The exit cleanup writes again (registrySaved false: it keeps the cron cursors anew for that
    // write, see the cleanup runs below), and the lock is still let go.
    expect(order).toEqual(['cursors', 'cleanup:false', 'release', 'exit:0'])
    expect(logMsg).toHaveBeenCalledWith('error', 'daemon shutdown: registry write failed', { error: expect.stringContaining('EIO') })
  })

  it.each([false, true])('shutdown stops a Claude Code install in flight at once, even when cancel throws (%s)', async (throws) => {
    const daemonCommands = createDrain()
    const claude = claudeFixInFlight()
    const install = daemonCommands.admit(() => daemonCommands.run(() => claude.fix.run('install-claude-native')))
    const exited = deferred<number>()
    const logMsg = vi.fn()
    const hostFix = throws ? { cancel: () => { throw new Error('cancel exploded') } } : claude.fix
    const stop = compile<() => void>(stopDaemonSource(source), {
      ...stopRunDefaults(),
      daemonCommands, hostFix, hostExec: idleHostExec(), RESUMABLE_RUN_ENDED: 'resumable run ended', releaseGatewayWaiters: vi.fn(), noteRestarting: vi.fn(), noteLeaderLinks: () => {}, tellSwapAhead: () => {}, unadoptedEnding: null, releaseGatewayRelays: vi.fn(),
      cronRuntime: { close: async () => {} }, netSupervisor: { stop: async () => {}, shutdown: async () => {} },
      persistRegistryDurable: async () => {}, cleanup: () => {}, server: { stop: () => {} }, httpServer: { close: () => {} },
      daemonInstanceLock: { release: async () => {} },
      process: { exit: (code: number) => exited.resolve(code), env: {} }, serviceUpdateRequested: false, logMsg,
    })
    stop()
    if (throws) {
      // The drain still runs: it waits for the fix, which nothing stopped, so end it here.
      await Promise.resolve()
      expect(logMsg).toHaveBeenCalledWith('warn', 'host fix cancel failed', expect.objectContaining({ error: expect.stringContaining('cancel exploded') }))
      claude.fix.cancel()
    }
    expect(await exited.promise).toBe(0)
    expect(await install).toMatchObject({ error: 'cancelled' })
  })

  /**
   * What the exit cleanup reads that its runs here are not about. Each run hands in its sessions,
   * how their watchers stop, the keep of their cron cursors and the registry write.
   */
  const cleanupRunDefaults = () => ({
    stopTriggerStatePrune: vi.fn(() => Promise.resolve()), flushTriggerWrites: vi.fn(() => 0), abandonTriggerWrites: vi.fn(), triggerWritesOurs: true, offlineHost: { flushSlices: vi.fn(() => 0) },
    // A standalone process manager's: only one inside a server queues files off the loop.
    offLoopFiles: null,
    cronRuntime: null, usageBudget: { close: vi.fn() }, budgetControl: { close: vi.fn() }, stopBridges: vi.fn(), triggerRuns: { stopTriggers: vi.fn() },
    runtimeKeepTimer: null, doorLookTimer: null, hostStarvedProbe: null, daemonStopping: false, oneShot: { disposeAll: vi.fn() }, hostMcp: { closeAll: vi.fn() },
    codeServer: { stopCodeServer: vi.fn() }, checkpointSessionFold: vi.fn(), pushSnapshot: vi.fn(),
    shouldReapOnExit: () => false, stopsForSuccessor: () => false, reapAllSessionGroupsSync: vi.fn(), logAppender: null, clearInterval: vi.fn(),
    fs: { readFileSync: () => '4242', unlinkSync: vi.fn() }, process: { pid: 4242, kill: vi.fn() },
    path, agentSubs: new Map(), logMsg: vi.fn(), DAEMON_START_TS: 0,
    PID_FILE: '/fixture/pid', PORT_FILE: '/fixture/port', INSTANCE_ID_FILE: '/fixture/instance',
    SERVICE_FILE: '/fixture/service', VERSION_FILE: '/fixture/version', STAMP_FILE: '/fixture/stamp',
    GATEWAY_SOCK_PATH: '/fixture/gateway.sock', GATEWAY_SHIM_PATH: '/fixture/walnut', GATEWAY_SHIM_DIR: '/fixture',
  })

  // The stop that could not save the registry leaves the write to the cleanup, which keeps the cron
  // cursors for it first; after a stop that saved it the cleanup keeps none again (the lines a
  // session wrote since are the next daemon's to read) and writes only what was asked for since.
  it.each([false, true])('stops every watcher before publishing the final registry without reaping live CLI processes (the stop saved the registry: %s)', (registrySaved) => {
    const order: string[] = []
    const sessions = new Map(['first', 'second'].map((sid) => [sid, {
      watcher: { pollTimer: `${sid}-watcher`, offset: 100 },
      orphanPollTimer: `${sid}-orphan`, snapshotTimer: null,
      subscribers: new Set(), offset: 0,
    }]))
    const cleared = new Set<unknown>()
    const persistRegistry = vi.fn((_opts?: { unlessClean?: boolean }) => {
      order.push('persist')
      return {
        watchersStopped: [...sessions.values()].every((session) => session.watcher === null),
        orphanPollsStopped: [...sessions.keys()].every((sid) => cleared.has(`${sid}-orphan`)),
      }
    })
    // Kept once every watcher has stopped: a session's offset is then where its tailer stood.
    const saveCronCursors = vi.fn(() => {
      order.push('cursors')
      return [...sessions.values()].every((session) => session.watcher === null && session.offset === 100)
    })
    const reapAllSessionGroupsSync = vi.fn()
    const kill = vi.fn()
    const usageBudget = { close: vi.fn(() => { order.push('budget-close') }) }
    const budgetControl = { close: vi.fn(() => { order.push('budget-control-close') }) }
    // A pass over the trigger state files nobody owns ends at the stop, before the trigger files still
    // queued are written (the dir is this daemon's: its pid file names it): it queues no removal after.
    const triggerFiles: string[] = []
    const stopTriggerStatePrune = vi.fn(() => { triggerFiles.push('prune-stopped'); return Promise.resolve() })
    const flushTriggerWrites = vi.fn(() => { triggerFiles.push('flushed'); return 0 })
    const abandonTriggerWrites = vi.fn()
    // So is a Walnut's copy whose file write was waiting for its gap (offline-host-core.ts persistSlice).
    const flushSlices = vi.fn(() => 0)
    // Inside a server, what else is queued off the loop (the ACP busy file) is written, then the rest given up.
    const offLoop: string[] = []
    const offLoopFiles = { flushSync: vi.fn(() => { offLoop.push('flush'); return 0 }), abandon: vi.fn(() => { offLoop.push('abandon') }) }
    const cleanup = compile<(opts?: { registrySaved?: boolean }) => void>(`${extract(source, 'stopSessionWatcher')}\n${extract(source, 'cleanup')}\nreturn cleanup;`, { persistRegistryNow: persistRegistry, ...cleanupRunDefaults(), offlineHost: { flushSlices }, offLoopFiles, stopTriggerStatePrune, flushTriggerWrites, abandonTriggerWrites, sessions, usageBudget, budgetControl, reapAllSessionGroupsSync, saveCronCursors, clearInterval: (timer: unknown) => { cleared.add(timer); order.push(String(timer)) },
      process: { pid: 4242, kill },
    })
    if (registrySaved) cleanup({ registrySaved: true })
    else cleanup()
    expect(persistRegistry).toHaveBeenCalledExactlyOnceWith({ unlessClean: registrySaved })
    expect(persistRegistry.mock.results[0]?.value).toEqual({ watchersStopped: true, orphanPollsStopped: true })
    expect(order.at(-1)).toBe('persist')
    if (registrySaved) expect(saveCronCursors).not.toHaveBeenCalled()
    else {
      expect(saveCronCursors).toHaveBeenCalledTimes(1)
      expect(saveCronCursors.mock.results[0]?.value).toBe(true)
      expect(order.slice(-2)).toEqual(['cursors', 'persist'])
    }
    expect([...sessions.values()].every((session) => session.offset === 100)).toBe(true)
    expect(reapAllSessionGroupsSync).not.toHaveBeenCalled()
    expect(kill).not.toHaveBeenCalled()
    expect(flushTriggerWrites).toHaveBeenCalledOnce()
    expect(triggerFiles).toEqual(['prune-stopped', 'flushed'])
    expect(flushSlices).toHaveBeenCalledOnce()
    expect(offLoop).toEqual(['flush', 'abandon'])
    expect(abandonTriggerWrites).not.toHaveBeenCalled()
    expect(usageBudget.close).toHaveBeenCalledOnce()
    expect(budgetControl.close).toHaveBeenCalledOnce()
    expect(order.indexOf('budget-close')).toBeLessThan(order.indexOf('persist'))
    expect(order.indexOf('budget-control-close')).toBeLessThan(order.indexOf('persist'))
  })

  /**
   * The exit cleanup's own source over the real session tailer, cron tracker and registry writer
   * (tests/helpers/cron-replay-streams.ts): six sessions whose cron metadata a start has read, in
   * a directory of the run's own with the opens of its stream files counted.
   * `saved`: the stop wrote the registry first, as stopDaemon does (the cursors kept, then the write).
   */
  async function cleanupOverRealSessions(saved: boolean) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drain-cron-cursors-'))
    const reads = countReads(dir)
    // Put back when the test ends, however it ends (a timeout too), before the next one begins.
    onTestFinished(() => { reads.undo(); fs.rmSync(dir, { recursive: true, force: true }) })
    const startedAt = Date.now() - 3_600_000
    const streams = writeSmallStreams(dir, startedAt)
    const registryFile = path.join(dir, 'sessions.json')
    const daemon = replayDaemon({ streams, startedAt, registry: 'spawn', holdMs: 0 })
    daemon.start()
    await eventually('the cron replays of the start to end', daemon.loaded, daemon.loading, 5)
    const writer = daemon.registryWriter(registryFile)
    const keep = vi.fn(daemon.tailer.saveCronCursors)
    if (saved) { keep(); writer.writeSync() }
    const savedCalls = keep.mock.calls.length
    const cleanup = compile<(opts?: { registrySaved?: boolean }) => void>(`${extract(source, 'cleanup')}\nreturn cleanup;`, {
      ...cleanupRunDefaults(),
      sessions: daemon.sessions, stopSessionWatcher: daemon.tailer.stopSessionWatcher, saveCronCursors: keep,
      persistRegistryNow: (opts?: { unlessClean?: boolean }) => writer.writeSync(opts),
    })
    // Where each tailer stands. Then two sessions write on, and no tailer reads it: those lines are the next daemon's.
    const tailerAt = streams.map((s) => s.size)
    for (const i of [1, 4]) appendTail(streams[i]!, startedAt)
    const written = () => (JSON.parse(fs.readFileSync(registryFile, 'utf8')) as { sessions: Record<string, { cronMetadataCursor?: { v: number; offset: number } }> }).sessions
    return {
      streams, tailerAt, daemon, writer, cleanup, written,
      keptByCleanup: () => keep.mock.calls.length - savedCalls,
      // What a keep must not do: open a stream, or ask the registry for a write of its own.
      asked: () => ({ opens: reads.asked, registryWrites: daemon.persists }),
    }
  }

  it('the cleanup of a stop that saved no registry keeps each cron cursor at its tailer\'s place, in its one registry write, and opens no stream for it', async () => {
    const run = await cleanupOverRealSessions(false)
    const before = run.asked()
    run.cleanup()
    expect(run.keptByCleanup()).toBe(1)
    expect(run.asked()).toEqual(before)
    // One write, the synchronous one the cleanup always made.
    expect(run.writer.stats().sync).toBe(1)
    expect([...run.daemon.sessions.values()].every((session) => session.watcher === null)).toBe(true)
    const written = run.written()
    run.streams.forEach((s, i) => {
      expect(written[s.sid]?.cronMetadataCursor, s.sid).toMatchObject({ v: 1, offset: run.tailerAt[i] })
    })
    // Not the file's end: what sessions 1 and 4 wrote since is past their cursors.
    for (const i of [1, 4]) expect(run.streams[i]!.size).toBeGreaterThan(run.tailerAt[i]!)
  })

  it('the cleanup of a stop that saved the registry writes nothing again and leaves the cron cursors as that write held them', async () => {
    const run = await cleanupOverRealSessions(true)
    const held = run.written()
    run.streams.forEach((s, i) => expect(held[s.sid]?.cronMetadataCursor, s.sid).toMatchObject({ v: 1, offset: run.tailerAt[i] }))
    const before = run.asked()
    run.cleanup({ registrySaved: true })
    expect(run.keptByCleanup()).toBe(0)
    expect(run.asked()).toEqual(before)
    // The stop's write is the only one: the cleanup found the registry clean.
    expect(run.writer.stats().sync).toBe(1)
    expect(run.written()).toEqual(held)
  })

  function retryFixture(daemonCommands = createDrain(), allowance: () => Promise<'ok' | 'budget_paused' | 'budget_checking'> = async () => 'ok') {
    const session = { state: 'running', turnRetry: newTurnRetryState(), turnRetryTimer: null as ReturnType<typeof setTimeout> | null }
    const cmdBridgeResume = vi.fn()
    const persistRegistry = vi.fn()
    const appendSystemMarker = vi.fn()
    const sessions = new Map<string, typeof session>([['test-session', session]])
    const cronRuntime = { get: vi.fn<() => unknown>(() => undefined) }
    const retryCheckVersions = new Map<string, number>()
    const budgetAllowance = vi.fn(allowance)
    const functions = ['checkTurnRetry', 'fireTurnRetry', 'cancelTurnRetry'].map((name) => extract(source, name)).join('\n')
    const retry = compile<{
      check: (sid: string, session: unknown, line: string, v: number) => Promise<void>
      cancel: (sid: string, reason: string) => void
    }>(`${functions}\nreturn { check: checkTurnRetry, cancel: cancelTurnRetry };`, {
      // The turn retry (daemon-line-checks.ts) asks the runtime's cron runtime on use.
      daemonCommands, cronRuntime: () => cronRuntime, sessions, retryCheckVersions, budgetAllowance,
      TURN_RETRY_CFG: { ...TURN_RETRY_DEFAULTS, enabled: true, backoffBaseMs: 1000 },
      applyTurnRetry, clearTurnRetryStreak, decideTurnRetry, newTurnRetryState, parseTurnErrorLine,
      turnRetryGiveUpText, turnRetryMarkerText, turnRetryMessage,
      cmdBridgeResume, persistRegistry, appendSystemMarker, RETRY_WS_SINK: {}, logMsg: vi.fn(),
      setTimeout, clearTimeout,
    })
    return {
      ...retry, session, sessions, cronRuntime, cmdBridgeResume, persistRegistry, appendSystemMarker, retryCheckVersions, budgetAllowance,
      error: () => retry.check('test-session', session, JSON.stringify({ type: 'result', is_error: true, result: 'overloaded' }), 100),
      success: () => retry.check('test-session', session, JSON.stringify({ type: 'result', is_error: false }), 200),
    }
  }

  it.each(['before', 'during'] as const)('retains a retry scheduled %s a canceled update without spending another attempt', async (when) => {
    vi.useFakeTimers()
    const pending = deferred()
    const fixture = handoverFixture(undefined, true, pending.promise)
    const retry = retryFixture(fixture.daemonCommands)
    let updating: Promise<unknown> | undefined
    try {
      if (when === 'before') await retry.error()
      updating = fixture.request().then(() => null, (error: unknown) => error)
      if (when === 'during') await retry.error()
      await vi.advanceTimersByTimeAsync(14_000)
      expect(retry.cmdBridgeResume).not.toHaveBeenCalled()
      expect(retry.session.turnRetryTimer).not.toBeNull()
      expect(retry.session.turnRetry.attempts).toBe(1)
      expect(retry.appendSystemMarker).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(2000)
      expect(String(await updating)).toContain('timed out')
      expect(retry.cmdBridgeResume).toHaveBeenCalledExactlyOnceWith({}, 0, expect.objectContaining({ sid: 'test-session', autoRetry: true }))
      expect(retry.session.turnRetry.attempts).toBe(1)
      pending.resolve()
      await vi.advanceTimersByTimeAsync(60_000)
      expect(retry.cmdBridgeResume).toHaveBeenCalledTimes(1)
      expect(fixture.prepared()).toBe(false)
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      pending.resolve()
      await updating
      retry.cancel('test-session', 'test cleanup')
      vi.useRealTimers()
    }
  })

  it.each(['success', 'user-stop', 'daemon-close', 'session-gone', 'session-replaced', 'cron-registered'] as const)('does not revive a deferred retry after %s', async (event) => {
    vi.useFakeTimers()
    const daemonCommands = createDrain()
    const retry = retryFixture(daemonCommands)
    try {
      await retry.error()
      const pause = daemonCommands.pause()
      await vi.advanceTimersByTimeAsync(1500)
      expect(retry.cmdBridgeResume).not.toHaveBeenCalled()
      expect(retry.session.turnRetryTimer).not.toBeNull()
      if (event === 'success') {
        await retry.success()
        expect(retry.session.turnRetry.attempts).toBe(0)
        expect(retry.persistRegistry).toHaveBeenCalledTimes(2)
      } else if (event === 'user-stop') retry.cancel('test-session', 'session-stopped')
      else if (event === 'session-gone') retry.sessions.delete('test-session')
      else if (event === 'session-replaced') retry.sessions.set('test-session', { state: 'running', turnRetry: newTurnRetryState(), turnRetryTimer: null })
      else if (event === 'cron-registered') retry.cronRuntime.get.mockReturnValue({ enabled: true })
      else await daemonCommands.close()
      pause.resume()
      await vi.advanceTimersByTimeAsync(60_000)
      expect(retry.cmdBridgeResume).not.toHaveBeenCalled()
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      retry.cancel('test-session', 'test cleanup')
      vi.useRealTimers()
    }
  })

  it('does not schedule a retry when the owning budget refuses it', async () => {
    const retry = retryFixture(createDrain(), async () => 'budget_paused' as const)
    await retry.error()
    expect(retry.budgetAllowance).toHaveBeenCalledExactlyOnceWith('test-session')
    expect(retry.session.turnRetry.attempts).toBe(0)
    expect(retry.session.turnRetryTimer).toBeNull()
    expect(retry.appendSystemMarker).not.toHaveBeenCalled()
  })

  it.each(['user-stop', 'newer-result'] as const)('does not schedule a stale retry after its awaited allowance and %s', async event => {
    const allowance = deferred<'ok' | 'budget_paused' | 'budget_checking'>()
    const retry = retryFixture(createDrain(), () => allowance.promise)
    const oldCheck = retry.error()
    expect(retry.budgetAllowance).toHaveBeenCalledOnce()
    if (event === 'user-stop') retry.cancel('test-session', 'session-stopped')
    else {
      const newer = retry.success()
      allowance.resolve('ok')
      await newer
    }
    allowance.resolve('ok')
    await oldCheck
    expect(retry.session.turnRetry.attempts).toBe(0)
    expect(retry.session.turnRetryTimer).toBeNull()
    expect(retry.appendSystemMarker).not.toHaveBeenCalled()
    expect(retry.cmdBridgeResume).not.toHaveBeenCalled()
  })

  it('does not dispatch an internal retry after admission closes', async () => {
    const daemonCommands = createDrain()
    await daemonCommands.close()
    const cmdBridgeResume = vi.fn()
    const fire = compile<(sid: string, attempt: number, text: null) => Promise<void>>(`${extract(source, 'fireTurnRetry')}\nreturn fireTurnRetry;`, {
      daemonCommands, cronRuntime: () => null, sessions: new Map([['test-session', {}]]),
      turnRetryMessage: () => 'retry', cmdBridgeResume, RETRY_WS_SINK: {}, logMsg: vi.fn(),
    })
    await fire('test-session', 1, null)
    expect(cmdBridgeResume).not.toHaveBeenCalled()
  })
})

describe('standalone ACP command lifetime', () => {
  it.each([{ cmd: 'acpStart' }, { cmd: 'acpSend' }, { cmd: 'agent.send', engine: 'codex' }])('does not include ACP initialization or provider waits in native draining: %j', async (frame) => {
    const daemonCommands = createDaemonCommandDrain()
    const response = deferred()
    const operation = vi.fn(() => response.promise)
    const sendError = vi.fn()
    const handle = compileHandle(standalone, {
      daemonCommands, cmdAcpStart: operation, cmdAcpOp: operation, sendError, resolveAgentCommand,
      logMsg: vi.fn(), BRIDGE_ALLOWED_COMMANDS: new Set(), SERVED_PUSHES: new Set(),
    })
    handle({}, JSON.stringify({ id: 1, ...frame }))
    await daemonCommands.close()
    handle({}, JSON.stringify({ id: 2, cmd: 'acpStart' }))
    expect(operation).toHaveBeenCalledTimes(1)
    expect(sendError).toHaveBeenCalledWith({}, 2, expect.stringContaining('shutting down'))
    response.resolve()
    await response.promise
  })

  it.each(['cmdAcpStart', 'cmdAcpOp', 'cmdAcpStop'])('%s returns the operation promise to the dispatcher', async (name) => {
    const operation = deferred<Record<string, unknown>>()
    // acpStart puts the walnut shim on the worker's PATH by the one rule (walnutThroughGateway).
    const rule = ['walnutThroughGateway', 'sessionWalnutApiUrl', 'sessionPathWithShim', 'settingsOf', 'keepStart', 'settingsChanged', 'startWorker', 'runOp'].map((f) => extract(standalone, f).replace(/^export /, '')).join('\n')
    const handle = compile<(ws: unknown, id: number, cmd: unknown, op?: string) => Promise<unknown>>(`${rule}\n${extract(standalone, name)}\nreturn ${name};`, {
      acp: { acpStart: () => operation.promise, acpOp: () => operation.promise, acpStop: () => operation.promise },
      sendOk: vi.fn(), sendError: vi.fn(), safeSend: vi.fn(), GATEWAY_SOCK_PATH: '/fixture/gateway',
      // The runtime reads its env as daemonEnv (createDaemonRuntime's options.env).
      GATEWAY_SHIM_DIR: '/fixture/bin', process: { env: {} }, daemonEnv: {}, path,
      sessionStartGate: new DaemonSessionGate(), cancelledStartPath: () => '/fixture/cancelled-starts/fixture',
      fs: { existsSync: () => false },
      // acpStart binds a resumed session's budget first; this frame names no provider session.
      isJournalSid: () => false, usageBudget: { bindRuntime: async () => {} },
      // acpStart names the task's durable directory first (task-dir-core.ts); this frame names no task.
      TASK_DIR_ROOT: '/fixture/tasks', ensureTaskDir: () => null,
      // acpStart hands the session the secrets the user shared with this host (secrets-core.ts).
      secretsSessionEnv: () => ({}), SECRETS_ROOT: () => '/fixture/secrets',
      // acpStart starts the agent with the test-browser silencer preload (pw-silence-core.ts).
      pwSilenceAcpOptions: () => ({}), killGuardOf: () => ({}), pwSilenceFile: async () => null,
      // acpStart hands the worker its host-call entry (host-call-entry-v1); this frame names no home.
      hostCallTokens: { envFor: () => ({}) },
      // A started worker's owner goes on its record (daemon-spawn-journal.ts recordAcpRuntime).
      recordAcpRuntime: async () => {},
      demoQuiesce: noDemoQuiesce(),
      // The session shell's own deps (daemon-session-shell.ts): no service set's own Walnut first,
      // no followed home, and the real PATH rule.
      walnutFirst: false, followsHere: () => false, pathWithShim,
      // The launch shims before it, and what an app the session opens drops (session-env.ts).
      LAUNCH_SHIM_DIR: '/fixture/launch-bin', sessionPathDirs: () => '/fixture/launch-bin:/fixture/bin',
      SESSION_ADDED_ENV, SESSION_PATH_DIRS, blankSessionIdentity, sessionAddedEnv,
      // The branches this frame does not take: a refusal frame, and getState passes no budget gate.
      starts: new Map(), STARTS_KEPT: 1, sendFrame: vi.fn(), budgetGate: vi.fn(), BUDGET_CHECKING_TEXT: 'checking the session budget', logMsg: vi.fn(),
    })
    const result = handle({}, 1, { sid: 'fixture', cwd: '/fixture' }, 'getState')
    expect(typeof result?.then).toBe('function')
    operation.resolve({ ok: true })
    await result
  })
})

describe('command drain settle (demo.quiesce)', () => {
  it('waits for admitted and internal work accepted before it, without closing admission', async () => {
    const drain = createDaemonCommandDrain()
    const start = deferred<string>()
    const retry = deferred()
    drain.admit(() => start.promise)
    drain.run(() => retry.promise)
    let settled = false
    const settle = drain.settle().then(() => { settled = true })
    await Promise.resolve()
    expect(settled).toBe(false)
    start.resolve('spawned')
    await Promise.resolve()
    expect(settled).toBe(false)
    retry.resolve()
    await settle
    expect(settled).toBe(true)
    expect(drain.closed).toBe(false)
    expect(drain.admit(() => 7)).toBe(7)
  })

  it('snapshots at the call: work admitted after it is not waited for, and a rejection still settles', async () => {
    const drain = createDaemonCommandDrain()
    const early = deferred()
    drain.admit(() => early.promise).catch(() => {})
    const settle = drain.settle()
    const late = deferred()
    drain.admit(() => late.promise)
    early.reject(new Error('start failed'))
    await expect(settle).resolves.toBeUndefined()
    late.resolve()
  })
})

describe('handleCommand demo.quiesce fence', () => {
  const source = standalone
  const DATA = '/fixture/open-walnut-demo/data/g1'
  const demoQuiesce = (settle: () => Promise<void>) => createDemoDaemonQuiesce({
    env: { WALNUT_DEMO_ROOT: '/fixture/open-walnut-demo', WALNUT_DEMO_GENERATION: 'g1', HOME: '/fixture/open-walnut-demo/homes/g1' },
    daemonDir: '/fixture/open-walnut-demo/d/g1', isProdDaemonDir: false, serviceMode: false, keepSessions: false,
    resolve: (...parts) => path.resolve(...parts), basename: (p) => path.basename(p),
    settle, endWarmPool: () => {}, oneShot: () => ({ runs: 0, pool: 0, children: 0 }), acpRuntimes: () => [{ sid: 'rt', state: 'running', pid: 9, stopping: false }],
    deadlineMs: 500, pollMs: 5,
  })

  it('answers after the start it admitted first, outside the drain, then refuses new work and still takes a stop', async () => {
    const daemonCommands = createDaemonCommandDrain()
    const start = deferred()
    const sendOk = vi.fn()
    const sendError = vi.fn()
    const cmdStart = vi.fn(() => start.promise)
    const cmdStop = vi.fn(async () => {})
    const handle = compileHandle(source, {
      daemonCommands, demoQuiesce: demoQuiesce(() => daemonCommands.settle()), cmdStart, cmdStop, sendOk, sendError,
    })
    handle({}, JSON.stringify({ id: 1, cmd: 'start', sid: 's1' }))
    handle({}, JSON.stringify({ id: 2, cmd: 'demo.quiesce', home: DATA }))
    await new Promise((r) => setTimeout(r, 20))
    expect(sendOk).not.toHaveBeenCalled()
    handle({}, JSON.stringify({ id: 3, cmd: 'start', sid: 's2' }))
    handle({}, JSON.stringify({ id: 4, cmd: 'acpStart', sid: 'rt2' }))
    handle({}, JSON.stringify({ id: 5, cmd: 'stop', sid: 's1' }))
    expect(cmdStart).toHaveBeenCalledTimes(1)
    expect(cmdStop).toHaveBeenCalledTimes(1)
    expect(sendError).toHaveBeenCalledWith({}, 3, expect.stringContaining('Demo is stopping'), { errorKind: 'demo_stopping' })
    expect(sendError).toHaveBeenCalledWith({}, 4, expect.stringContaining('Demo is stopping'), { errorKind: 'demo_stopping' })
    start.resolve()
    await vi.waitFor(() => expect(sendOk).toHaveBeenCalledWith({}, 2, expect.objectContaining({ ok: true, quiet: true, acpRuntimes: [expect.objectContaining({ sid: 'rt' })] })))
  })

  it('a non-Demo daemon refuses it and keeps starting work', async () => {
    const daemonCommands = createDaemonCommandDrain()
    const sendError = vi.fn()
    const cmdStart = vi.fn(async () => {})
    const handle = compileHandle(source, { daemonCommands, cmdStart, sendError })
    handle({}, JSON.stringify({ id: 1, cmd: 'demo.quiesce', home: DATA }))
    await vi.waitFor(() => expect(sendError).toHaveBeenCalledWith({}, 1, expect.stringContaining('demo.quiesce'), expect.objectContaining({ errorKind: 'demo_quiesce_refused' })))
    handle({}, JSON.stringify({ id: 2, cmd: 'start', sid: 's1' }))
    expect(cmdStart).toHaveBeenCalledTimes(1)
  })

  it('waits for the answer of drained work it follows, instead of refusing it as an open request', async () => {
    // A workspace.create or a tracked transfer runs its work in the drain and is admitted as the
    // promise that delivers its answer (daemon-standalone.ts answerCommand): before follow(), a
    // pause read that promise as an open request and refused a handover while a clone ran.
    const drain = createDaemonCommandDrain()
    let finish!: () => void
    const inner = drain.run(() => new Promise<void>((resolve) => { finish = resolve }))
    const outer = drain.admit(() => {
      const delivered = inner.then(() => 'answered')
      drain.follow(inner, delivered)
      return delivered
    })
    const paused = drain.pause()
    let drained = false
    const waiting = paused.drained.then(() => { drained = true })
    await Promise.resolve()
    expect(drained).toBe(false)
    finish()
    await expect(outer).resolves.toBe('answered')
    await waiting
    expect(drained).toBe(true)
  })

  it('the runtime marks every answer of drained work as followed (answerCommand)', () => {
    const text = fs.readFileSync(path.resolve(__dirname, '../../src/providers/daemon-standalone.ts'), 'utf8')
    const body = text.slice(text.indexOf('function answerCommand'), text.indexOf('// ── Protocol helpers ──'))
    expect(body).toMatch(/const out = settleAnswer\(\(\) => \(made = answerFn\(cmd, from\)\), threw, once\)/)
    expect(body).toContain('if (made !== out) daemonCommands.follow(made, out)')
  })

  it('follow is a no-op for work that is not drained', () => {
    const drain = createDaemonCommandDrain()
    const read = drain.admit(() => new Promise<void>(() => {}))
    drain.follow(Promise.resolve(), read)
    expect(() => drain.pause()).toThrow('active operations')
  })
})
