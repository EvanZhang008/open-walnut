/**
 * A host's Walnut server, asked to step aside for an update, waits only for work a person or an
 * agent started, never for the leader's own reads, waits and polls (daemon-command-drain.ts
 * `passes`, daemon-repeatable-commands.ts REPEATABLE_READS).
 *
 * 2026-12-10: a dev host's update was refused as busy ("open there: 1 to 5 requests") on try after
 * try, 14 times in one day of its log, and landed only when forced over its work: every command the
 * leader had open there counted, its own history reads and host_exec polls too, and a busy pair
 * always has one open.
 *
 * Pinned:
 *  - every command the Walnut server takes is on one side: a read its pause does not wait for, or
 *    a command it waits for (WAITS_FOR here, each with why), so a new command must be put on one;
 *  - a command named like a read, a wait or a poll that the pause waits for says why it is not
 *    one of them, so the leader's next poll does not hold updates again by default;
 *  - the drain: an open read neither refuses the pause nor holds it past PASSING_GRACE_MS, and
 *    anything else open still refuses it; the refusal's log names what held it;
 *  - the shutdown, not the pause, answers a read still open with the drain's refusal (a resumed
 *    pause cuts nothing), once, and the read's own answer then goes nowhere: on a follower's socket
 *    it would go out unscoped;
 *  - the Walnut server's command path names the command it admits, and its drain reads the table.
 *
 * MACHINE SAFETY: source text and a drain in memory, fake timers; nothing runs.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PASSING_GRACE_MS, createDaemonCommandDrain } from '../../src/providers/daemon-command-drain.js'
import { REPEATABLE_COMMANDS, REPEATABLE_PUSHES, REPEATABLE_READS, SWEEP_YIELDS, passesUpdatePause, waitsForNews } from '../../src/providers/daemon-repeatable-commands.js'
import { HELD_FOR_FIELDS, RESEND_AFTER_LOST, isDaemonDrainRefusal } from '../../src/providers/daemon-drain-resend.js'
import { daemonCommandNames } from '../helpers/daemon-runtime-text.js'
import { compileExtracted } from '../helpers/extracted-free-names.js'

const REPO = path.resolve(__dirname, '../..')
const read = (rel: string) => fs.readFileSync(path.join(REPO, rel), 'utf8')

const group = (why: string, names: string[]): Record<string, string> => Object.fromEntries(names.map((n) => [n, why]))

/** Named like a read, a wait or a poll, but waited for: why it is not the leader's own read. */
const READ_SHAPED_WORK: Record<string, string> = {
  'caller.check': 'answered at once (its reply is sent from the case), so never open when a pause looks',
  'cron.metadata': 'answered at once from memory, after it refreshes the sessions\' cron metadata',
  'follower.pending': 'a follower takes the messages waiting for it: answered at once, and the taking is not a read',
  'mcp.tools': 'may start the MCP server to ask it: a process a cut would leave half started',
  'workspace.status': 'run in the drain with the other workspace commands, so a pause waits for it and is never refused by it',
  'workspace.detect': 'run in the drain with the other workspace commands, so a pause waits for it and is never refused by it',
  'workspace.repos': 'run in the drain with the other workspace commands, so a pause waits for it and is never refused by it',
  'sessions.discoverExternal': 'writes its verdict file as it scans',
  'sessions.describeExternal': 'run one at a time behind the scan, which writes its verdict file',
  'transcript.rewindProbe': 'probes a rewind of a session transcript, which a cut could leave half done',
}

/** Every command an update's pause waits for (or that never stays open), with why. */
const WAITS_FOR: Record<string, string> = {
  ...group('changes a session: drained, and a pause waits for it', [
    'start', 'attach', 'send', 'sendRaw', 'stop', 'line.fate', 'appendUserMarker', 'rename', 'setMode', 'bridgeResume',
    'cancelPendingStart', 'write-inbox', 'mobile-event', 'session.control', 'session.launch', 'session.message', 'session.permission',
    'transcript.archive', 'transcript.restore', 'turns.restore', 'turns.guard', 'cron.supervision', 'offline.ack', 'offline.blob', 'offline.drain',
  ]),
  ...group('an ACP turn or its engine: a session at work', [
    'acpCancel', 'acpNewSession', 'acpRespond', 'acpSend', 'acpSetConfigOption', 'acpStart', 'acpSteer', 'acpStop', 'acpSubscribe',
    'agent.cancel', 'agent.newSession', 'agent.respond', 'agent.send', 'agent.setOption', 'agent.start', 'agent.steer', 'agent.stop', 'agent.subscribe',
    'acpHostEngines', 'acpModelCatalog', 'subscribe-agent', 'unsubscribe-agent',
  ]),
  ...group('writes a file: a cut write would tear it', [
    'fs.copy', 'fs.mkdir', 'fs.rename', 'fs.rm', 'fs.write', 'fs.writePart', 'image.save', 'upload.part',
    'attachments.put', 'attachments.drop', 'attachments.sync', 'replica.put', 'replica.drop', 'replica.sync',
    'transfer.apply', 'transfer.clear', 'transfer.fetch', 'transfer.pack', 'secrets.put', 'secrets.remove', 'secrets.sync', 'skills.sync',
    'git.commitJob', 'git.commitPlan', 'git.commitStart', 'git.ensureExcluded',
    'taskdir.ensure',
    'workspace.create', 'workspace.remove', 'workspace.runScript', 'workspace.scriptsFile',
    'triggers.run', 'triggers.ack', 'triggers.claim', 'triggers.test', 'triggers.state.seed',
  ]),
  ...group('a setting pushed whole: the same twice, but it writes a file, and is over in milliseconds (REPEATABLE_PUSHES)', [
    'bridge.configure', 'hooks.configure', 'jobs.configure', 'leader.configure', 'net.configure', 'server.configure',
    'triggers.configure', 'turns.configure', 'usage.budget.configure', 'workspace.configure', 'session.left',
  ]),
  ...group('a command a person or an agent started, which would not run again by itself', [
    'exec.run', 'exec.script', 'exec.kill', 'mcp.call', 'mcp.result', 'oneshot.run', 'oneshot.cancel', 'oneshot.prewarm',
    'http.request', 'jobs.http', 'stt', 'engine.signIn', 'host.fix', 'vscode.ensure', 'ports.stop', 'desktop.restart',
    'net.forward', 'net.invites', 'net.join', 'host.endpoint', 'feature.request', 'feature.result',
  ]),
  ...group('a live stream a person uses (a terminal, a port forward): it ends with the link', [
    'stream.accept', 'stream.ack', 'stream.close', 'stream.data', 'stream.end', 'stream.lane', 'stream.open', 'stream.resize',
  ]),
  ...group("another Walnut's link: a leader or follower handing over, delivering or asking", [
    'leader.claim', 'leader.control', 'leader.deliver', 'leader.settings', 'leader.spawnTemplate', 'leader.start', 'leader.stopping', 'leader.witness',
    'follower.control', 'follower.gateway', 'follower.hello', 'follower.op', 'follower.peer', 'follower.permission', 'follower.report', 'follower.send',
    'follower.start', 'follower.trigger.deliver', 'follower.trigger.test', 'follower.triggers', 'bridge.peer',
  ]),
  ...group('answered at once, never open when a pause looks (a handshake, a result handed back)', [
    'hello', 'ping', 'client.role', 'gateway-result', 'control-result', 'launch-result', 'message-result', 'stt-result',
    // A network-change cue: answered at once, its fresh dials run in walnut-net.
    'net.recheck',
  ]),
  ...group('the update itself: run in the drain, the one asking', ['service.handover', 'service.update']),
  ...READ_SHAPED_WORK,
}


const READ_SHAPED = /(^|[.-])(status|list|ls|stat|state|get[A-Z]\w*|read\w*|find|grep|diff|refs|show|file(Show|Log)|logs?|tail|facts|load|vitals|slice|sizes|holder|identity|preflight|recent|scan|probe|realpath|reach|history|sessions|tools|catalog|engines|metadata|pending|check|detect|repos|discover\w*|describe\w*)$|^get[A-Z]|^read-|Probe$/

describe('every command the Walnut server takes is on one side of an update\'s pause', () => {
  const COMMANDS = daemonCommandNames()

  it('a read the pause does not wait for, or a command it waits for, with why: never both, never neither', () => {
    const unplaced = COMMANDS.filter((c) => !Object.hasOwn(REPEATABLE_READS, c) && !Object.hasOwn(WAITS_FOR, c) && !Object.hasOwn(SWEEP_YIELDS, c))
    expect(unplaced, 'put each on one side: REPEATABLE_READS or SWEEP_YIELDS (daemon-repeatable-commands.ts), or WAITS_FOR here').toEqual([])
    expect(Object.keys(WAITS_FOR).filter((c) => Object.hasOwn(REPEATABLE_READS, c) || Object.hasOwn(SWEEP_YIELDS, c))).toEqual([])
    expect(Object.keys(SWEEP_YIELDS).filter((c) => Object.hasOwn(REPEATABLE_READS, c) || !COMMANDS.includes(c))).toEqual([])
    // Each side names only commands the Walnut server takes.
    expect(Object.keys(REPEATABLE_COMMANDS).filter((c) => !COMMANDS.includes(c))).toEqual([])
    expect(Object.keys(WAITS_FOR).filter((c) => !COMMANDS.includes(c))).toEqual([])
    for (const [cmd, why] of Object.entries({ ...REPEATABLE_COMMANDS, ...WAITS_FOR })) expect(why.length, cmd).toBeGreaterThan(3)
  })

  it('a command named like a read, a wait or a poll is one of the reads, or says why it is not', () => {
    const held = COMMANDS.filter((c) => READ_SHAPED.test(c) && !passesUpdatePause(c) && !Object.hasOwn(READ_SHAPED_WORK, c))
    expect(held, 'the leader\'s own reads must not hold an update: add it to REPEATABLE_READS, or to READ_SHAPED_WORK with why it is work').toEqual([])
    expect(Object.keys(READ_SHAPED_WORK).filter((c) => !Object.hasOwn(WAITS_FOR, c) || !READ_SHAPED.test(c))).toEqual([])
  })

  it('the pause passes the reads only; the pushes are the same twice (sent again after a lost reply) but still waited for', () => {
    for (const cmd of Object.keys(REPEATABLE_READS)) expect(passesUpdatePause(cmd), cmd).toBe(true)
    for (const cmd of [...Object.keys(REPEATABLE_PUSHES), ...Object.keys(WAITS_FOR)]) expect(passesUpdatePause(cmd), cmd).toBe(false)
    // One table: the leader's resend after a lost reply reads the same commands.
    expect(RESEND_AFTER_LOST).toBe(REPEATABLE_COMMANDS)
    // A read the shutdown cuts is answered the drain's refusal after it began: sending it again must be safe.
    for (const cmd of Object.keys(REPEATABLE_READS)) expect(Object.hasOwn(RESEND_AFTER_LOST, cmd), cmd).toBe(true)
    // Never an upload part: an old Walnut server may still append a part whose reply was lost.
    for (const cmd of ['fs.writePart', 'upload.part', 'replica.put', 'attachments.put']) expect(Object.hasOwn(REPEATABLE_COMMANDS, cmd), cmd).toBe(false)
  })
})

describe('the drain an update pauses', () => {
  afterEach(() => { vi.useRealTimers() })
  const deferred = () => { let resolve!: () => void; const promise = new Promise<void>((r) => { resolve = r }); return { promise, resolve } }
  const drain = () => createDaemonCommandDrain({ passes: passesUpdatePause })

  it('an open read of the leader neither refuses the pause nor holds it past its grace', async () => {
    vi.useFakeTimers()
    const d = drain()
    const history = deferred()
    const poll = deferred()
    const cut: Record<string, string[]> = { history: [], poll: [] }
    d.admit(() => history.promise, 'read-history', (e) => cut.history.push(e.message))
    d.admit(() => poll.promise, 'exec.read', (e) => cut.poll.push(e.message))
    expect(d.holdingCommands()).toEqual([])
    const paused = d.pause()
    let drained = false
    void paused.drained.then(() => { drained = true })
    // One read ends in its grace; the other is still open when the grace is over.
    history.resolve()
    await vi.advanceTimersByTimeAsync(PASSING_GRACE_MS - 1)
    expect(drained).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(drained).toBe(true)
    // Nothing is cut by the pause: a handover that fails resumes with every read answered as usual.
    expect(cut.poll).toEqual([])
    // The shutdown cuts the one still open: the drain's refusal, which every leader sends again to the
    // next Walnut server (a closed socket would read as a failure to a caller that saw no refusal).
    expect(d.cutReads()).toBe(1)
    expect(cut.poll).toHaveLength(1)
    expect(isDaemonDrainRefusal({ ok: false, error: `internal daemon error handling exec.read: ${cut.poll[0]}` })).toBe(true)
    expect(cut.history).toEqual([])
    // Once only.
    expect(d.cutReads()).toBe(0)
    poll.resolve()
  })

  it('a poll that only waits for news holds the pause for no time; the shutdown answers it', async () => {
    const d = drain()
    const poll = deferred()
    const cut: string[] = []
    const cmd = { cmd: 'exec.read', jobId: 'hx-1', wait: 55_000 }
    d.admit(() => poll.promise, cmd.cmd, (e) => cut.push(e.message), waitsForNews(cmd))
    // Nothing but the poll is open: the pause is over with no timer run, not after its grace.
    vi.useFakeTimers()
    let drained = false
    void d.pause().drained.then(() => { drained = true })
    await vi.advanceTimersByTimeAsync(0)
    expect(drained).toBe(true)
    expect(cut).toEqual([])
    expect(d.cutReads()).toBe(1)
    expect(cut).toHaveLength(1)
    poll.resolve()
  })

  it('every read that may be told to wait is known as one, and a read that is not waits its grace', () => {
    for (const [cmd, fields] of Object.entries(HELD_FOR_FIELDS)) for (const f of fields) {
      // Only a read is passed by a pause: work that waits (an MCP call) still holds it.
      expect(waitsForNews({ cmd, [f]: 1_000 }), `${cmd} ${f}`).toBe(passesUpdatePause(cmd))
      expect(waitsForNews({ cmd, [f]: 0 })).toBe(false)
    }
    expect(waitsForNews({ cmd: 'exec.read', jobId: 'hx-1' })).toBe(false)
    expect(waitsForNews({ cmd: 'read-history', wait: 1_000 })).toBe(false)
  })

  it('reads that all end in the grace end it at once', async () => {
    const d = drain()
    const read = deferred()
    d.admit(() => read.promise, 'fs.read')
    const paused = d.pause()
    read.resolve()
    await paused.drained
  })

  it('work a person or an agent started still refuses it, and the log names what held it', () => {
    const d = drain()
    const call = deferred()
    const read = deferred()
    d.admit(() => read.promise, 'git.status')
    d.admit(() => call.promise, 'mcp.call', () => { throw new Error('work is never cut') })
    // An admitted command its caller did not name counts as work, as every command did before.
    const unnamed = deferred()
    d.admit(() => unnamed.promise)
    expect(() => d.pause()).toThrow('active operations; retry after they finish (open: 2 requests)')
    expect(d.holdingCommands()).toEqual(['?', 'mcp.call'])
    expect(d.closed).toBe(false)
    // The shutdown cuts the read only, never the work.
    expect(d.cutReads()).toBe(0)
    call.resolve(); read.resolve(); unnamed.resolve()
  })

  it('a drain made with no table counts every open request, as before', () => {
    const d = createDaemonCommandDrain()
    const read = deferred()
    d.admit(() => read.promise, 'read-history')
    expect(() => d.pause()).toThrow('active operations')
    read.resolve()
  })
})

describe('the Walnut server wires it', () => {
  const src = read('src/providers/daemon-standalone.ts')

  it('its drain reads the table, and its command path names the command it admits', () => {
    expect(src).toMatch(/const daemonCommands = createDaemonCommandDrain\(\{ passes: passesUpdatePause, yields: yieldsToUpdatePause \}\)/)
    const admit = src.slice(src.indexOf('function admitCommand<T>('), src.indexOf('\n}\n', src.indexOf('function admitCommand<T>(')))
    expect(admit).toMatch(/daemonCommands\.admit\(work, typeof cmd\.cmd === 'string' \? cmd\.cmd : undefined, cut, waitsForNews\(cmd\)\)/)
    // Both command paths hand it the way to answer a cut read: the socket's reply, the in-process client's.
    expect(src).toContain("admitCommand(ws, cmd, () => dispatchCommand(ws, id, cmd), typeof id === 'number' ? (refusal) => cutReply(ws, id, cmd, refusal) : undefined)")
    expect(src).toContain('(refusal) => resolve(answerFrame(ws, id, cutAnswer(cmd, refusal))))')
    // The shutdown cuts what is still open after its drain, just before its sockets close: a read
    // that ends in the drain answers as usual, whatever the shutdown is for.
    const stop = src.slice(src.indexOf('const stopDaemon = (): Promise<number> => {'))
    const cutAt = stop.indexOf('daemonCommands.cutReads()')
    expect(cutAt).toBeGreaterThan(stop.indexOf('daemonCommands.close()'))
    expect(cutAt).toBeGreaterThan(stop.indexOf('releaseGatewayRelays()'))
    expect(cutAt).toBeLessThan(stop.indexOf('server?.stop(true)'))
  })

  it('a cut read is answered once: its own answer, when it comes, goes nowhere (on a follower socket it would go out unscoped)', () => {
    const fn = (name: string) => { const at = src.indexOf(`\nfunction ${name}(`); return src.slice(at, src.indexOf('\n}\n', at) + 2) }
    const sent: Array<Record<string, unknown>> = []
    const readsAsked = new WeakMap<object, Map<number, AbortController>>()
    const env = {
      cutReplyIds: new WeakMap(), readsAsked, safeSend: (_ws: unknown, text: string) => { sent.push(JSON.parse(text)) },
      fail: (error: string, data?: Record<string, unknown>, level?: string) => ({ ok: false, error, data, level }),
    }
    const text = `const wasCut = ${src.match(/const wasCut = ([^\n]+)/)![1]}\n${fn('sendFrame')}\n${fn('cutAnswer')}\n${fn('cutReply')}\nfunction sendAnswer(ws, id, answer) { sendFrame(ws, { id, ok: answer.ok, error: answer.error, ...(answer.data ?? {}) }) }\nreturn { sendFrame, cutReply };`
    const run = compileExtracted<{ sendFrame: (ws: unknown, frame: Record<string, unknown>) => void; cutReply: (ws: unknown, id: number, cmd: Record<string, unknown>, e: Error) => void }>(text, env)
    const ws = { data: { origin: 'follower' } }
    const other = { data: {} }
    // A wait the cut read held (an exec.read with wait_for) ends: its caller reads again elsewhere,
    // and the job's place (WAITS_PER_JOB) is not held for nobody. Another read on the socket waits on.
    const held = new AbortController()
    const otherRead = new AbortController()
    readsAsked.set(ws, new Map([[7, held], [9, otherRead]]))
    run.cutReply(ws, 7, { cmd: 'fs.grep' }, new Error('Daemon is shutting down; retry after reconnecting'))
    expect(held.signal.aborted).toBe(true)
    expect(otherRead.signal.aborted).toBe(false)
    run.sendFrame(ws, { id: 7, ok: true, matches: ['another Walnut\'s file'] })
    run.sendFrame(ws, { id: 8, ok: true })
    run.sendFrame(other, { id: 7, ok: true })
    // An event whose data carries the same number is no answer: it goes.
    run.sendFrame(ws, { ev: 'stream-data', id: 7 })
    expect(sent).toEqual([
      { id: 7, ok: false, error: 'fs.grep: Daemon is shutting down; retry after reconnecting', errorKind: 'daemon_draining' },
      { id: 8, ok: true }, { id: 7, ok: true }, { ev: 'stream-data', id: 7 },
    ])
    expect(isDaemonDrainRefusal(sent[0])).toBe(true)
  })

  it('a refused handover logs the commands that held it', () => {
    const handover = src.slice(src.indexOf('async function pauseForSwap('))
    const body = handover.slice(0, handover.indexOf('\n}\n'))
    expect(body).toContain('const holding = daemonCommands.holdingCommands()')
    expect(body).toMatch(/if \(holding\.length && !daemonCommands\.closed && !o\.quiet\) logMsg\('info', 'service\.handover: refused while requests are open', \{ updating, holding \}\)/)
    // The swap polls (prepareSwap), so it logs what held it once, when it gives up: daemon-prepare-swap.test.ts.
  })
})
