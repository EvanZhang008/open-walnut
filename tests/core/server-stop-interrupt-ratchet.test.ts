/**
 * Work this server's own stop cuts short is never read as a host going away, and a task move
 * (engine switch) it cuts short is paused for the next boot, never failed (2026-11-12: three moves
 * from this Mac died 1 to 2 s after a deploy began, each recorded as "Walnut is not connected to
 * this Mac right now." and each asked for again by hand). server-stopping.ts holds the flag.
 *
 * Each rule enumerates its members from the source (comments left out), so a new member that
 * skips the rule fails:
 *  1. every module that reads TransferHostOfflineError also handles TransferServerStoppingError;
 *  2. in the transfer client, every daemon command leaves through sendOn and every "offline"
 *     comes from noLink, both of which read the stop;
 *  3. every catch in src/core/transfer/ that does not rethrow handles interruptedByShutdown first,
 *     or is listed with why a stop cannot reach it;
 *  4. engine-switch.ts: fail() pauses before it writes and restore() puts nothing back while
 *     stopping, every catch throws what fail() answers and hands restore() its error, and the
 *     failures outside a catch are the listed ones;
 *  5. every write of a failed engine_switch is a listed one;
 *  6. every long transfer step (pack, copy, relay, apply, a task's work, a workspace) runs under a
 *     link wait (transfer/link-wait.ts), so a dropped link to either host is waited out (2026-11-12:
 *     the link to a dev host dropped every few minutes while a move uploaded), or is listed with
 *     the bound it keeps instead; so does every sender of fs.writePart and every caller of a file
 *     write in parts (2026-11-12: a move failed on "daemon command lost: fs.writePart", a member
 *     the first list of steps did not name); a move runs under the wait up to its new session's
 *     start, and from the start on outside it (nothing that outlives the run carries it), and a cut
 *     final part goes again final;
 *  7. only the leader resumes switches at boot (a replica holds a copy of the leader's tasks).
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../..')
/** Source without its comments, newlines kept (so line numbers still point at the file). */
function code(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:'"`\\])\/\/[^\n]*/g, (m, pre: string) => pre + ' '.repeat(m.length - pre.length))
}
const read = (rel: string) => code(fs.readFileSync(path.join(ROOT, rel), 'utf8'))
function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, out)
    else if (/\.tsx?$/.test(e.name)) out.push(p)
  }
  return out
}
const SOURCES = walk(path.join(ROOT, 'src')).map((f) => ({ rel: path.relative(ROOT, f), text: code(fs.readFileSync(f, 'utf8')) }))
const lineOf = (src: string, at: number) => src.slice(0, at).split('\n').length

/** The index just past the `}` that closes the block opened at `open` (a `{`). */
function blockEnd(src: string, open: number): number {
  let depth = 0
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++
    else if (src[i] === '}' && --depth === 0) return i + 1
  }
  throw new Error(`no end for the block at ${open}`)
}

/** Every `catch (...) {` block of `src`, as [start, bodyStart, end) ranges. */
function catchBlocks(src: string): Array<[number, number, number]> {
  const out: Array<[number, number, number]> = []
  for (const m of src.matchAll(/catch\s*(?:\([^)]*\))?\s*\{/g)) {
    const open = m.index! + m[0].length - 1
    out.push([m.index!, open, blockEnd(src, open)])
  }
  return out
}

/** The body of the function declared as `head` (its first `{` to its end). */
function body(src: string, head: string): string {
  const at = src.indexOf(head)
  expect(at, head).toBeGreaterThanOrEqual(0)
  const open = src.indexOf('{', src.indexOf(')', at))
  return src.slice(open, blockEnd(src, open))
}

describe('a server stop is never a host offline', () => {
  it('every reader of TransferHostOfflineError also handles TransferServerStoppingError', () => {
    // part-retry.ts reads the stop as ServerStoppingError, the class TransferServerStoppingError extends.
    const own = new Set(['src/core/transfer/daemon-transfer-client.ts', 'src/core/transfer/transfer-errors.ts', 'src/core/transfer/part-retry.ts'])
    const readers = SOURCES.filter((f) => !own.has(f.rel) && /\bTransferHostOfflineError\b/.test(f.text))
    expect(readers.map((f) => f.rel).sort()).toEqual(expect.arrayContaining([
      'src/core/hosts/host-copy.ts', 'src/core/transfer/transfer.ts', 'src/web/routes/session-upload-v1.ts',
    ]))
    const missing = readers.filter((f) => !/\bTransferServerStoppingError\b/.test(f.text)).map((f) => f.rel)
    expect(missing, 'these read a host as offline without telling this server\'s own stop apart (server-stopping.ts)').toEqual([])
  })

  it('in the transfer client every command goes through sendOn and every offline through noLink', () => {
    const src = read('src/core/transfer/daemon-transfer-client.ts')
    const sends = [...src.matchAll(/\.send\(/g)]
    expect(sends, 'a raw conn.send skips the stop check: use sendOn').toHaveLength(1)
    expect(body(src, 'async function sendOn(')).toContain('.send(')
    const offline = [...src.matchAll(/new TransferHostOfflineError\(/g)]
    expect(offline).toHaveLength(1)
    expect(body(src, 'function noLink(')).toMatch(/isServerStopping\(\)[\s\S]*new TransferHostOfflineError\(/)
    // connectionFor reads the stop before it resolves or dials anything.
    const conn = body(src, 'async function connectionFor(')
    expect(conn.indexOf('isServerStopping()')).toBeLessThan(conn.indexOf('await resolver('))
  })

  it('every catch in src/core/transfer/ that does not rethrow handles interruptedByShutdown first, or is listed', () => {
    // The catches no daemon call reaches, by file and a word of their body.
    const LISTED: Record<string, { marks: string[]; why: string }> = {
      'src/core/transfer/brief.ts': { marks: ['handoff brief model call failed'], why: 'a model call; the transcript tail stands in' },
      'src/core/transfer/engine-records.ts': {
        marks: ['{   }', 'could not be set aside'],
        why: 'a torn task item read from bytes already in hand; the old cron file\'s set-aside runs after the new session holds the task, and its failure is said in the move\'s record',
      },
      'src/core/transfer/source-in-use.ts': { marks: ['{   }', '{   }', '{   }'], why: 'local store reads for a refusal; no daemon call' },
    }
    const unlisted: string[] = []
    const used: Record<string, number> = {}
    for (const f of SOURCES.filter((s) => s.rel.startsWith('src/core/transfer/'))) {
      for (const [start, open, end] of catchBlocks(f.text)) {
        const b = f.text.slice(open, end)
        // retry.next (part-retry.ts) throws a stop as it is.
        if (/\bthrow\b/.test(b) || /interruptedByShutdown\(/.test(b) || /\bretry\.next\(/.test(b)) continue
        const flat = b.replace(/\s+/g, ' ')
        const mark = LISTED[f.rel]?.marks.find((m, i) => flat.includes(m.replace(/\s+/g, ' ')) && (used[`${f.rel}#${i}`] ?? 0) === 0 && (used[`${f.rel}#${i}`] = 1))
        if (!mark) unlisted.push(`${f.rel}:${lineOf(f.text, start)}`)
      }
    }
    expect(unlisted, 'a catch that swallows an error this server\'s stop caused reads it as the work\'s own failure').toEqual([])
  })
})

describe('a move a server stop cuts short is paused for the next boot', () => {
  const file = 'src/core/sessions/engine-switch.ts'
  const src = read(file)
  const blocks = catchBlocks(src)
  const inCatch = (at: number) => blocks.some(([s, , e]) => s < at && at < e)

  it('fail() pauses before it writes, and restore() puts nothing back while stopping', () => {
    const f = body(src, 'async function fail(')
    expect(f.indexOf('pauseForRestart(')).toBeGreaterThan(0)
    expect(f.indexOf('pauseForRestart(')).toBeLessThan(f.indexOf('updateTaskRaw('))
    const r = body(src, 'async function restore(')
    expect(r.indexOf('interruptedByShutdown(err)')).toBeGreaterThan(0)
    // Only the start that did not confirm is let go of before it.
    const before = r.slice(0, r.indexOf('interruptedByShutdown(err)'))
    expect(before).not.toMatch(/updateSessionRecord|linkSession|putQueuedRows|releaseMoveHeldRows|releaseToOldSession/)
  })

  it('every catch throws what fail() answers, and hands restore() its error', () => {
    const calls = [...src.matchAll(/\bfail\(/g)].map((m) => m.index!).filter((at) => !/function\s*$/.test(src.slice(at - 12, at)))
    expect(calls.length).toBeGreaterThan(5)
    const bad = calls.filter((at) => inCatch(at) && !/throw await $/.test(src.slice(at - 12, at))).map((at) => `${file}:${lineOf(src, at)}`)
    expect(bad, 'its answer is the pause while this server stops: throw it').toEqual([])
    const restores = [...src.matchAll(/await restore\(([^;]*)\);/g)]
    expect(restores.length).toBeGreaterThan(3)
    for (const m of restores) expect(m[1], `${file}:${lineOf(src, m.index!)}`).toMatch(/, err$/)
  })

  it('the failures outside a catch are the listed ones', () => {
    const outside = [...src.matchAll(/await fail\(/g)].map((m) => m.index!).filter((at) => !inCatch(at))
      .map((at) => src.slice(src.lastIndexOf('\n', at) + 1, src.indexOf('\n', at)).trim())
    expect(outside).toEqual([
      // noteRefusedAfterWait: a person's pick refused before it ever ran.
      'await fail(req.taskId, state, err);',
      // switchFrom: a pick that would wait for the turn, refused by a setting first (nothing done yet).
      'if (setting) throw await fail(task.id, state, setting.words, setting.as);',
      // switchFrom: the same pick, refused because part of the conversation would be lost (nothing done yet).
      'if (refusal) throw await fail(task.id, state, refusal.words, refusal.as);',
      // failUnrun: a person's switch whose run broke before its claim (nothing done yet).
      "if (now?.id === state.id && now.state === 'pending' && !isSwitching(taskId)) await fail(taskId, state, err);",
      // execute: the session it started from is gone, before the claim (nothing done yet).
      "throw await fail(taskId, state, new EngineSwitchError('The session this switch started from is gone or already replaced', 409, 'switch_stale'));",
      // execute: a setting refuses the start, right after the claim (nothing done yet).
      'if (setting) throw await fail(taskId, state, setting.words, setting.as);',
      // The engine is missing on the host: an answer about the host, asked before anything is written.
      'if (missing) throw await fail(taskId, state, new EngineSwitchError(`${clause(missing)}.`, 409, \'engine_not_on_host\'));',
      // execute: a move that must continue the conversation and cannot, asked again there (nothing done yet).
      "if (!can.ok) throw await fail(taskId, state, new EngineSwitchError(notContinuedText(host, can.why), 409, 'conversation_not_continued'));",
      // execute: part of the conversation would be lost, right after them (nothing done yet).
      'if (plan.refusal) throw await fail(taskId, state, plan.refusal.words, plan.refusal.as);',
    ])
  })

  it('every write of a failed engine_switch is a listed one', () => {
    const allowed: Record<string, { count: number; why: string }> = {
      'src/core/sessions/engine-switch.ts': { count: 5, why: 'fail() (it pauses first), a refused waiting pick, a pick a newer one replaced, a cancel, words that could not be sent to the session instead (left for the boot while this server stops)' },
      'src/core/sessions/engine-switch-watch.ts': { count: 2, why: 'a pending wait that ran out; at boot, a cut start that may still run (two CLIs otherwise)' },
      'src/core/sessions/team-move.ts': { count: 3, why: 'the team\'s own record of a member (Task.team_move), read from the switches or of one refused before its switch was recorded; no engine_switch is written' },
    }
    const found: Record<string, number> = {}
    for (const f of SOURCES) {
      if (!/engine_switch|EngineSwitchState/.test(f.text)) continue
      const n = (f.text.match(/state: 'failed'/g) ?? []).length
      if (n) found[f.rel] = n
    }
    expect(found).toEqual(Object.fromEntries(Object.entries(allowed).map(([k, v]) => [k, v.count])))
  })

  it('a paused switch stays `switching`, which the boot resumes after stopping a cut start', () => {
    const restart = read('src/core/sessions/engine-switch-restart.ts')
    expect(restart).not.toMatch(/state: 'failed'/)
    expect(restart).toContain("sw.state !== 'switching'")
    const watch = read('src/core/sessions/engine-switch-watch.ts')
    const resume = body(watch, 'async function resumeSwitches(')
    expect(resume).toContain("sw.state !== 'pending' && sw.state !== 'switching'")
    expect(resume).toContain('await resumeOne(task, sw)')
    const one = body(watch, 'async function resumeOne(')
    // A cut run took over only by the new session's own record, and its unconfirmed start is stopped first.
    expect(one).toMatch(/tookOver\(/)
    expect(one.indexOf('endUnconfirmedStarts(')).toBeLessThan(one.indexOf("state: 'pending'"))
  })

  it('only the leader resumes switches at boot', () => {
    const server = read('src/web/server.ts')
    const call = server.indexOf('m.resumeEngineSwitches()')
    const gate = server.lastIndexOf("if (bootPolicy('one-session-per-task') && !IS_EPHEMERAL)", call)
    expect(gate).toBeGreaterThan(0)
    expect(call - gate).toBeLessThan(1500)
    expect(fs.readFileSync(path.join(ROOT, 'src/core/boot-policy.ts'), 'utf8')).toMatch(/job: 'one-session-per-task', leader: true, replica: false/)
  })
})

describe('a long transfer waits out a dropped link', () => {
  const STEP = /\b(relayFile|copyPack|packWorkspace|applyPack|fetchFromHost|moveTaskWork)\(/g
  /** Each file that calls a long transfer step, its count, and how a dropped link is handled there. */
  const CALLERS: Record<string, { count: number; way: string }> = {
    'src/core/sessions/engine-switch.ts': { count: 1, way: 'task_move: runEngineSwitch runs a move under the link wait up to its start' },
    'src/core/transfer/task-work.ts': { count: 2, way: 'inside moveWork, which moveTaskWork runs under withLinkWait' },
    'src/core/transfer/work-plan.ts': { count: 3, way: 'planWork: called from moveWork (under withLinkWait), and from the look before a move (work-look.ts), whose route has a deadline and says the host is away' },
    'src/core/transfer/held-folder.ts': { count: 3, way: 'lookAtFolder and ownOf: called from moveWork and from work-copy\'s place, each under withLinkWait' },
    'src/core/transfer/move-unstarted.ts': { count: 2, way: 'moveTaskWork waits itself; the look at a shared checkout, and its clone, run under withLinkWait (2 min)' },
    'src/core/transfer/fetch-left-work.ts': { count: 1, way: 'moveTaskWork waits itself; one that fails is tried again, and at the host\'s next connect' },
    'src/core/transfer/move-resume.ts': { count: 1, way: 'copyNow, the probe pack, called from moveWork only' },
    'src/core/transfer/target-base.ts': { count: 3, way: 'packAgainstTarget: called from moveWork (under withLinkWait) and from start-placement\'s setUpOn (its own deadline)' },
    'src/core/transfer/workspace.ts': { count: 2, way: 'copyPack\'s direct copy and relay: called from waits only (task-work under withLinkWait, work-copy) and start-placement (its own deadline)' },
    'src/core/transfer/engine-records.ts': { count: 1, way: 'a move\'s Claude Code records (carryEngineRecords), in its prepare: runEngineSwitch runs it under withLinkWait' },
    'src/core/sessions/start-placement.ts': { count: 3, way: 'a first start placed on another host: its own deadline (a start never hangs; task-start.ts runs it under noLinkWait), then it starts where the folder is' },
    'src/core/pods/host.ts': { count: 2, way: 'a pod being opened: under withLinkWait and a deadline of its own (manager.ts overLinks, COMMITS_MS, BRING_MS); a link lost for longer begins the step again, and commits too slow to come start the copy from the remote\'s main' },
    'src/core/pods/manager.ts': { count: 1, way: 'what was kept, put back on a pod opened again: under withLinkWait and SETUP_MS (overLinks); a copy that fails fails the open, everything stays kept here, and the next message tries once more' },
    'src/core/pods/checks.ts': { count: 1, way: 'the scripts of a pod\'s trigger checks, 5 MB at most: a minute, then a new check stays in its pod and its author is told, and a later copy is made after the next turn' },
    'src/core/pods/closing.ts': { count: 1, way: 'what is kept of a done task\'s pod: under withLinkWait (2 min) and RELAY_MS; a copy that fails keeps the pod, and the look is made again in 6 hours' },
    'src/core/hosts/host-copy.ts': { count: 1, way: 'host_copy: its own deadline and grant gate; a dropped link answers "Copy it again"' },
    'src/core/subagents/work-copy.ts': { count: 4, way: 'subagent_run with host: placeWorkCopy runs the copy under withLinkWait (2 min), inside the run\'s own deadline' },
  }

  it('every caller of a long transfer step is listed with how it handles a dropped link', () => {
    const found: Record<string, number> = {}
    for (const f of SOURCES) {
      if (f.rel === 'src/core/transfer/daemon-transfer-client.ts') continue
      // Calls, not the definitions.
      const n = [...f.text.matchAll(STEP)].filter((m) => !/function\s*$/.test(f.text.slice(Math.max(0, m.index! - 16), m.index!))).length
      if (n) found[f.rel] = n
    }
    expect(found).toEqual(Object.fromEntries(Object.entries(CALLERS).map(([k, v]) => [k, v.count])))
  })

  it('every sender of fs.writePart is listed', () => {
    const SENDERS: Record<string, string> = {
      'src/core/transfer/daemon-transfer-client.ts': 'writePart, the transfer client\'s one sender; its callers are listed below',
      'src/providers/daemon-net-update-io.ts': 'a daemon update\'s upload, one part on its own link; not a step of a move or a transfer',
    }
    const found = SOURCES.filter((f) => /(?:\.send\(|call<[^>]*>\([^)]*?)'fs\.writePart'/.test(f.text)).map((f) => f.rel).sort()
    expect(found).toEqual(Object.keys(SENDERS).sort())
  })

  it('every write of a file in parts is listed with whether it runs under the wait', () => {
    const WRITE = /\b(writePart|writeFileInParts|writeTargetFile)\(/g
    const WRITERS: Record<string, { count: number; way: string }> = {
      'src/core/transfer/daemon-transfer-client.ts': { count: 2, way: 'relayFile and writeFileInParts, each part through partRetry (part-retry.ts)' },
      'src/core/transfer/transfer.ts': { count: 2, way: 'writeTargetFile: in parts that wait inside a wait, else whole or in parts with one try each' },
      'src/core/transfer/engine-records.ts': { count: 2, way: 'a move\'s Claude Code records in prepare, under withLinkWait (runEngineSwitch); each part through partRetry. A note over 1 MB brought after the move (create): no wait, one that fails is tried at the next connect' },
      'src/core/sessions/engine-switch-io.ts': { count: 1, way: 'the switch\'s transcript, in prepare: a move runs it under withLinkWait (runEngineSwitch), a plain switch keeps one try' },
      'src/core/plugins/plugin-host-push.ts': { count: 1, way: 'a plugin\'s hosts.push, its own deadline; no wait: a dropped link fails the push and the target stays as it was' },
      'src/core/hosts/host-mcp-images.ts': { count: 1, way: 'one picture for a tool\'s answer, its own deadline; no wait' },
      'src/providers/daemon-connection.ts': { count: 1, way: 'joined-host server upload: checked parts with three attempts per part; a dropped link fails the install and the existing manager retries on reconnect' },
      'src/web/terminal/host-shell.ts': { count: 1, way: 'a terminal script over 1 MB (dtach install with a large prebuilt), its own deadline; no wait: a dropped link fails the provision and the next open probes again' },
      // The receivers: the daemon and its transfer core.
      'src/providers/daemon-standalone.ts': { count: 1, way: 'the receiver' },
      'src/providers/transfer-core.ts': { count: 1, way: 'the receiver' },
    }
    const found: Record<string, number> = {}
    for (const f of SOURCES) {
      const n = [...f.text.matchAll(WRITE)].filter((m) => !/function\s*$/.test(f.text.slice(Math.max(0, m.index! - 16), m.index!))).length
      if (n) found[f.rel] = n
    }
    expect(found).toEqual(Object.fromEntries(Object.entries(WRITERS).map(([k, v]) => [k, v.count])))
    const client = read('src/core/transfer/daemon-transfer-client.ts')
    for (const fn of ['export async function relayFile(', 'export async function writeFileInParts(']) expect(body(client, fn)).toContain('partRetry(')
    expect(body(read('src/core/transfer/transfer.ts'), 'export async function writeTargetFile(')).toMatch(/if \(currentLinkWait\(\)\) \{[\s\S]*writeFileInParts\(host, filePath, bytes\)/)
  })

  it('a move runs under the wait up to its new session\'s start; from the start on, and the steps with their own deadline, leave it', () => {
    const file = 'src/core/sessions/engine-switch.ts'
    const src = read(file)
    // A plain engine switch never waits 10 minutes for a link; a move does, until the start. Its reads wait, under their own bound.
    const runner = body(src, 'export function runEngineSwitch(')
    expect(runner).toContain('state.move ? withLinkWait(MOVE_LINK_WAIT_MS, run) : run()')
    expect(runner).toContain('withReadWait(state.move ? MOVE_LINK_WAIT_MS : SWITCH_READ_WAIT_MS,')
    const exec = body(src, 'async function execute(')
    expect(exec).toMatch(/return noLinkWait\(async \(\) => \{\s*(?:await noteWentOn\([^;]*;\s*)?const done = await handOver\(/)
    // What outlives the run (a start, a send, a queue that delivers) never carries the wait: none of
    // it is in execute or prepare, and restore puts rows back outside it.
    const LONG = /\b(startSessionForTask|sendMessageToSession|putQueuedRows|landHeldRows|releaseMoveHeldRows|releaseToOldSession)\(/
    expect(exec).not.toMatch(LONG)
    expect(body(src, 'async function prepare(')).not.toMatch(LONG)
    const r = body(src, 'async function restore(')
    expect(r.slice(r.indexOf('noLinkWait('))).toMatch(/landHeldRows\([\s\S]*releaseToOldSession\(/)
    expect(r.slice(0, r.indexOf('noLinkWait('))).not.toMatch(LONG)
    // The new session holds the task and its messages before the source's cleanup runs.
    const hand = body(src, 'async function handOver(')
    expect(hand.indexOf('landHeldRows(')).toBeGreaterThan(0)
    expect(hand.indexOf('landHeldRows(')).toBeLessThan(hand.indexOf('clearMovedCopies('))
    const leavers = SOURCES.filter((f) => /\bnoLinkWait\(/.test(f.text) && f.rel !== 'src/core/transfer/link-wait.ts').map((f) => f.rel).sort()
    expect(leavers).toEqual(['src/core/sessions/endpoint-wait.ts', file, 'src/core/sessions/task-start.ts', 'src/core/transfer/move-check.ts'])
    expect(read('src/core/sessions/endpoint-wait.ts')).toContain('noLinkWait(() => probeModelEndpoint(')
    expect(read('src/core/sessions/task-start.ts')).toContain('noLinkWait(() => placeStartByLoad(')
    expect(read('src/core/transfer/move-check.ts')).toContain('noLinkWait(() => Promise.all([answered(probeHostSetup(')
  })

  it('every bound of a link wait counts awake time only, never Date.now (a sleep never uses it up)', () => {
    // 2026-11-12: a 41 minute sleep used up both moves' 10 minute bounds; they failed on wake.
    const lw = read('src/core/transfer/link-wait.ts')
    expect(lw.match(/Date\.now\(\)/g)).toHaveLength(2) // the default clock, and its reset
    expect(body(lw, 'export async function awaitLink<C>(')).toContain('awakeStopwatch(POLL_JUMP_MS, pollMs + DIAL_WAIT_MS)')
    // The one stopwatch (lib/awake-deadline.ts), read on link-wait's clock.
    expect(lw.slice(lw.indexOf('export function awakeStopwatch('))).toMatch(/^[^]*?awakeStopwatchOn\(jumpMs, jumpCountMs, \(\) => wallNow\(\)\)/)
    const shared = read('src/lib/awake-deadline.ts')
    expect(shared.slice(shared.indexOf('export function awakeStopwatch('))).toMatch(/^[^]*?sleptBetween\(last, t\)/)
    expect(read('src/core/transfer/part-retry.ts')).not.toMatch(/Date\.now\(\)/)
    const client = read('src/core/transfer/daemon-transfer-client.ts')
    const c = body(client, 'async function call<T>(')
    expect(c).not.toMatch(/Date\.now\(\)/)
    expect(c).toContain('awakeStopwatch()')
  })

  it('a cut final part is sent again final, never as a smaller part that starts the file over', () => {
    const retry = body(read('src/core/transfer/part-retry.ts'), 'export function partRetry(')
    expect(retry).toMatch(/kind === 'no-link' \|\| kind === 'lost' \|\| kind === 'no-answer'/)
    expect(retry).toMatch(/!sent\?\.final \|\| sent\.jump/)
    const client = read('src/core/transfer/daemon-transfer-client.ts')
    // Every writer hands the retry the part it sent.
    const nexts = [...client.matchAll(/retry\.next\(([^)]*)\)/g)].map((m) => m[1])
    expect(nexts).toHaveLength(2)
    for (const args of nexts) expect(args.split(',').length).toBeGreaterThanOrEqual(3)
    // The relay jumps ahead only when no byte must pass through it in order.
    expect(body(client, 'export async function relayFile(')).toContain('jump: !hasher && !opts.onBytes')
  })

  it('the moves run under the link wait, and the client waits inside one', () => {
    const work = read('src/core/transfer/task-work.ts')
    expect(body(work, 'export async function moveTaskWork(')).toContain('withLinkWait(MOVE_LINK_WAIT_MS, () => moveWork(opts))')
    const client = read('src/core/transfer/daemon-transfer-client.ts')
    expect(body(client, 'async function connectionFor(')).toMatch(/currentLinkWait\(\)[\s\S]*awaitLink\(/)
    // A part a lost link cut is not counted as a failed part inside a wait (relay and file writes alike).
    expect(body(read('src/core/transfer/part-retry.ts'), 'export function partRetry(')).toMatch(/if \(wait && \(kind === 'no-link' \|\| kind === 'lost'/)
    // A lost command goes again only when it can run twice: never an apply, a clear, a fetch or a write.
    const resend = read('src/core/transfer/transfer-errors.ts')
    const list = resend.slice(resend.indexOf('RESEND_ON_LOST'))
    for (const never of ['transfer.apply', 'transfer.clear', 'transfer.fetch', 'fs.writePart', 'upload.part']) expect(list).not.toContain(`'${never}'`)
  })
})
