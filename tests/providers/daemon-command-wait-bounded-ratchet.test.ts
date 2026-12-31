/**
 * Ratchet: nothing holds a command to a host's Walnut server unbounded, before its timer or by
 * re-arming it. A host read (host_exec_read's exec.read, host_mcp_result's mcp.result) answers by
 * its wait plus the timers of its steps (a dial's 15 s, the command's reply margin), and those hold
 * only while each step can: a wait in front of the command's own timer (DaemonConnection.send,
 * gatedSend, sendAdmitted, sendOnce, and readRangeInProcess for a range read in this process) that nothing bounds would let a read that asked for 20 s hold its caller
 * for as long as that wait, whatever the read's own timeout said.
 *
 * Every `await` on that way is listed below with the commands it holds and what bounds it; a new one
 * fails here until it is classified. Every re-arm of the command's timer is held to a ceiling.
 *
 * Bounds count awake time (lib/awake-deadline.ts): when the machine running Walnut sleeps during a
 * read, the read answers soon after the wake, so its wall time can far exceed its timeout with no
 * unbounded wait here. This guard pins the other half: every wait in front of a read's timer is
 * bounded.
 *
 * MACHINE SAFETY: reads source files only.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { waitsOutSleep } from '../../src/providers/daemon-repeatable-commands.js'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const FILE = path.join(repoRoot, 'src/providers/daemon-connection.ts')

/** [method, a fragment of the awaited line, the commands it holds, what bounds it]. */
const WAITS: Array<[string, string, string, string]> = [
  ['gatedSend', 'await this._setHold.admit(', 'work only (service-set-hold.ts WORK: exec.run, exec.script, starts); never a read',
    'SET_HOLD_MAX_WAIT_MS (15 min), then refused. host_exec with wait_ms can wait that long during a service set move, on purpose: answering 503 sooner could let the run start after its caller was told it failed'],
  ['gatedSend', 'await hold', 'a command keyed by a runtime id (acp*, agent.*) while the boot\'s seed of host-judged runtimes reads, where host-judged rows may exist, and every command after it on the link',
    'judge-of.ts HOST_JUDGED_SEED_WAIT_MS (10 s) from the seed\'s start: the seed or that, whichever is first'],
  ['gatedSend', 'await this.leftDaemonSet()', 'leaving duties only (LEAVING_COMMANDS)', 'a read of a local record'],
  ['gatedSend', 'await meterRemoteWait(', 'every command', 'a wrapper: it waits on sendAdmitted (or readRangeInProcess\'s read), whose waits are below'],
  ['readRangeInProcess', 'await this.homeMoveGate', 'fs.readRange to the process manager in this process, on a connection whose Walnut moved home',
    'as sendAdmitted\'s: the switch confirmation\'s deadline'],
  ['readRangeInProcess', 'await Promise.race([answered, late])', 'fs.readRange to the process manager in this process', 'its own COMMAND_TIMEOUT_MS awake timer (late)'],
  ['sendAdmitted', 'await this.homeMoveGate', 'every command but leader.configure and ping, on a connection whose Walnut moved home',
    'the switch confirmation has its deadline (home-move.ts HomeMoveHeld), then two leader.configure sends of 15 s each'],
  ['sendAdmitted', 'await sendWholePaced(', 'uploads on a host network link (BULK_UPLOADS)', 'each slice is a send with its own timer'],
  ['sendAdmitted', 'await sendWritePartPaced(', 'uploads on a host network link (BULK_UPLOADS)', 'each slice is a send with its own timer'],
  ['sendOnce', 'await packReplicaSyncLists(', 'replica.sync', 'a local gzip'],
  ['sendOnce', 'await this.waitBulkChannel(', 'uploads', 'min(BULK_UPLOAD_WAIT_MS, half the command\'s timeout)'],
  ['sendOnce', 'await this.waitOverBusySwap()', 'file changes (SWAP_HELD_FILE_COMMANDS)', 'SWAP_FILE_HOLD_MAX_MS'],
  ['sendOnce', 'await turn', 'uploads on the own paced bulk connection', 'the paced gate\'s stallMs (the timeout) and UPLOAD_PROGRESS_CEILING_MS'],
]

/** The body of `name` in the class (2-space indented method), up to its closing brace. */
function methodBody(src: string, name: string): string {
  const head = new RegExp(`^  (?:private )?async ${name}(?:<[^>]*>)?\\(`, 'm').exec(src)
  if (!head) throw new Error(`no method ${name} in daemon-connection.ts`)
  const rest = src.slice(head.index)
  const end = rest.search(/\n  \}\n/)
  return rest.slice(0, end)
}

/** Its code lines, comments dropped. */
function codeLines(body: string): string[] {
  return body.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).map((l) => l.replace(/\s\/\/ .*$/, ''))
}

describe('a command to a host waits only as long as something bounds', () => {
  const src = fs.readFileSync(FILE, 'utf8')

  it('every await in front of the command\'s timer is listed with its bound', () => {
    const unlisted: string[] = []
    const seen = new Set<string>()
    // send() and readRangeInProcess go through gatedSend (its holds), then their own sending.
    for (const method of ['send', 'gatedSend', 'readRangeInProcess', 'sendAdmitted', 'sendOnce']) {
      let body = methodBody(src, method)
      // sendOnce: from the promise on, the command's own timer holds it (the next test).
      if (method === 'sendOnce') body = body.slice(0, body.indexOf('return new Promise<DaemonCommandResult>'))
      for (const line of codeLines(body)) {
        if (!/\bawait\b/.test(line)) continue
        const hit = WAITS.find(([m, frag]) => m === method && line.includes(frag))
        if (hit) seen.add(`${hit[0]}:${hit[1]}`)
        else unlisted.push(`${method}: ${line.trim()}`)
      }
    }
    expect(unlisted, 'a new wait in front of a host command\'s timer: list it in WAITS with what bounds it, or bound it').toEqual([])
    const stale = WAITS.map(([m, f]) => `${m}:${f}`).filter((k) => !seen.has(k))
    expect(stale, 'listed but no longer there: drop it from WAITS').toEqual([])
  })

  it('the waits a host read meets are bounded, and the set hold never holds a read', () => {
    const hold = fs.readFileSync(path.join(repoRoot, 'src/providers/service-set-hold.ts'), 'utf8')
    const work = /const WORK = new Set\(\[([\s\S]*?)\]\)/.exec(hold)?.[1] ?? ''
    expect(work).toContain("'exec.run'")
    for (const read of ['exec.read', 'mcp.result', 'exec.list']) expect(work, read).not.toContain(`'${read}'`)
  })

  it('every re-arm of the command\'s timer sits behind a ceiling', () => {
    const body = methodBody(src, 'sendOnce')
    const timeout = body.slice(body.indexOf('const onTimeout = () => {'), body.indexOf('const timer = '))
    expect(timeout.length).toBeGreaterThan(0)
    const rearms = [...timeout.matchAll(/pending\.timer = setTimeout\(onTimeout, (\w+)\)/g)]
    expect(rearms.length).toBeGreaterThanOrEqual(3)
    for (const m of rearms) {
      // The branch that re-arms: the text from the `if` that opens it.
      const before = timeout.slice(0, m.index)
      const branch = before.slice(before.lastIndexOf('if ('))
      if (m[1] === 'awakeMore') {
        // The awake re-arm only gives back time a sleep took (lib/awake-deadline.ts, its wall ceiling).
        expect(branch).toContain('awakeMore > 0')
        // Without the wall ceiling only for this machine's own cleanup commands: awake time alone still ends
        // them (at most the timeout plus AFTER_WAKE_EXTRA_MAX_MS), and no read is one (waitsOutSleep).
        expect(before).toContain("const awakeMore = awakeLeftMs(windowAt, timeoutMs, AFTER_WAKE_GRACE_MS, !(this.hostKey === '__local__' && waitsOutSleep(cmd)))")
        for (const read of ['exec.read', 'mcp.result', 'exec.list', 'fs.readRange', 'host.preflight', 'start']) expect(waitsOutSleep(read), read).toBe(false)
        continue
      }
      expect(branch, `a re-arm of the command's timer with no ceiling: ${branch.slice(0, 200)}`).toMatch(/underCeiling|UPLOAD_PROGRESS_CEILING_MS/)
    }
    // The ceilings themselves: from the command's start, for an answer arriving and for a request going up.
    expect(/const sending = [^\n]*\n[^\n]*UPLOAD_PROGRESS_CEILING_MS/.test(timeout), 'sending re-arms only under UPLOAD_PROGRESS_CEILING_MS').toBe(true)
    expect(timeout).toMatch(/const underCeiling = [^\n]*startedAt[^\n]*COMMAND_PROGRESS_CEILING_MS/)
  })
})
