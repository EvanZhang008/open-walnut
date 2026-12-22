/**
 * What a dialed-in agent answers when something fails, and what it refuses (agent-dial-policy.ts dialReply, the one path machine-agent.ts
 * --dial answers by): a code of MAC_ERROR_CODES, never a word of the error; the full text in the root's run/ folder, which no operation
 * reads or moves. All synthetic: a root made here, operations that throw planted text.
 */
import { afterAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { AGENT_ERRORS, DIAL_READS, dialAnswer, dialRefusal, dialReply, type DialReplyDeps } from '../../scripts/leader-switch/agent-dial-policy.js'
import { CodedError, errorCodeOf, MAC_ERROR_CODES } from '../../scripts/leader-switch/mac-codes.js'
import { runOp, WRITES } from '../../scripts/leader-switch/machine-ops.js'
import { pollWatch } from '../../scripts/leader-switch/watch-poll.js'

const REPO = path.resolve(import.meta.dirname, '../..')
const UUID = '3f2a9c1e-7b4d-4e8a-9c21-5d6e7f8a9b0c'
const PLANTED = `secret words of /Users/x/.local/state/open-walnut/tasks/${UUID}/work`
const R = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mdc-')))
afterAll(() => fs.rmSync(R, { recursive: true, force: true }))
for (const d of ['run', 'machine/home', 'code']) fs.mkdirSync(path.join(R, d), { recursive: true })
for (const f of ['gate.txt', 'procs-before.txt', 'procs-during.txt', 'procs-changed.txt', 'dialogs.txt', 'agent.out', 'agent-errors.txt', 'selftest.out', 'pids.jsonl']) fs.writeFileSync(path.join(R, 'run', f), PLANTED)
fs.symlinkSync(path.join(R, 'run'), path.join(R, 'machine', 'link'))
fs.symlinkSync(path.join(R, 'run', 'gate.txt'), path.join(R, 'machine', 'gate'))
fs.symlinkSync('/nowhere/at/all', path.join(R, 'machine', 'dangling'))

const sent: string[] = []
/** One request as the agent answers it: the reply, and what it kept on the Mac. */
async function ask(line: string | { op: string; args?: unknown[] }, o: Partial<DialReplyDeps> = {}) {
  const kept: string[] = []
  const reply = await dialReply(typeof line === 'string' ? line : JSON.stringify({ id: 7, ...line }), {
    root: R, ofRun: () => true, run: (op, args) => runOp(op as Parameters<typeof runOp>[0], args as never), keep: (t) => { kept.push(t) }, ...o,
  })
  sent.push(JSON.stringify(reply))
  return { reply, kept: kept.join('') }
}
const noPlant = (v: unknown) => { for (const p of [UUID, 'secret', '/Users/']) expect(JSON.stringify(v)).not.toContain(p) }
const code = (error: string) => ({ id: 7, ok: false, error })

describe('an error of a dialed-in agent is a code of the one list; its text stays on the Mac', () => {
  const thrown: Array<[string, unknown, string]> = [
    ['an error with free text', new Error(PLANTED), 'op-failed'],
    ['a coded error', new CodedError('gate-missing', PLANTED), 'gate-missing'],
    ['a file error of Node', Object.assign(new Error(PLANTED), { code: 'ENOENT', path: PLANTED }), 'ENOENT'],
    ['a code outside the list', Object.assign(new Error(PLANTED), { code: PLANTED }), 'op-failed'],
    ['a coded error whose code is free text', Object.assign(new Error(PLANTED), { macCode: PLANTED }), 'op-failed'],
    ['a string', PLANTED, 'op-failed'],
    ['nothing', undefined, 'op-failed'],
    ['a refused connection of bun', Object.assign(new Error(PLANTED), { code: 'ConnectionRefused' }), 'ECONNREFUSED'],
    ['a timeout', Object.assign(new Error(PLANTED), { name: 'TimeoutError' }), 'timed-out'],
  ]
  it.each(thrown)('red: %s, thrown by an operation', async (_n, err, want) => {
    const { reply, kept } = await ask({ op: 'now' }, { run: () => Promise.reject(err) })
    expect(reply).toEqual(code(want))
    expect(MAC_ERROR_CODES).toContain(want)
    if (err !== undefined) expect(kept).toContain(PLANTED)
    expect(kept).toMatch(new RegExp(`^\\S+Z now ${want}: `))
  })
  it('red: an unreadable request, one of another shape, an operation that throws at once, and a refusal check that throws: a code each, never an end of the agent', async () => {
    expect((await ask(`{"id": 7, "op": "text", "args": ["${PLANTED}`)).reply).toEqual(code('bad-request'))
    expect((await ask(PLANTED)).reply).toEqual({ id: -1, ok: false, error: 'bad-request' })
    for (const x of ['null', '3', '{"id":7}', '{"id":7,"op":"text","args":"x"}', '{"op":"now"}']) expect((await ask(x)).reply, x).toMatchObject({ ok: false, error: 'bad-request' })
    expect((await ask({ op: 'now' }, { run: () => { throw new Error(PLANTED) } })).reply).toEqual(code('op-failed'))
    const { reply, kept } = await ask({ op: 'envOfPid', args: [400] }, { ofRun: () => { throw new Error(`lsof did not run: ${PLANTED}`) } })
    expect(reply).toEqual(code('refused-unchecked'))
    expect(kept).toContain('lsof did not run')
    // A file of the root that cannot be written (a full disk) still answers.
    expect((await ask({ op: 'now' }, { run: () => Promise.reject(new Error(PLANTED)), keep: () => { throw new Error('ENOSPC') } })).reply).toEqual(code('op-failed'))
    // An answer that is no JSON is that request's error.
    expect((await ask({ op: 'now' }, { run: async () => 10n })).reply).toEqual(code('op-failed'))
  })
  it('red: an error text inside an answer is a code too (ssh\'s stderr, the relay\'s failed request, a launcher\'s why, a connect\'s error), its text kept', async () => {
    const answers: Array<[string, unknown[], unknown, unknown]> = [
      ['tunnel', ['forward', []], { ok: false, why: PLANTED }, { ok: false, why: 'ssh-failed' }],
      ['tunnel', ['forward', []], { ok: true, why: '' }, { ok: true, why: '' }],
      ['relay', [`${R}/machine/s.sock`], { status: 0, json: { why: PLANTED } }, { status: 0, json: { why: 'relay-failed' } }],
      ['serveLauncher', ['h', {}], { ok: false, why: PLANTED, port: 41000 }, { ok: false, why: 'op-failed', port: 41000 }],
    ]
    for (const [op, args, value, want] of answers) {
      const { reply, kept } = await ask({ op, args }, { run: async () => value })
      expect(reply, op).toEqual({ id: 7, ok: true, value: want })
      if (JSON.stringify(value).includes(UUID)) expect(kept).toContain(PLANTED)
    }
    expect(dialAnswer('connects', `error ${PLANTED}`)).toBe('error op-failed')
    expect(dialAnswer('connects', 'error ENETUNREACH')).toBe('error ENETUNREACH')
    expect(dialAnswer('connects', 'open')).toBe('open')
    expect(dialAnswer('probeIsolation', { opened: [], inconclusive: [`10.0.0.1:41000 (error ${PLANTED})`, '10.0.0.1:41001 (error EHOSTUNREACH)'] })).toEqual({ opened: [], inconclusive: ['10.0.0.1:41000 (error op-failed)', '10.0.0.1:41001 (error EHOSTUNREACH)'] })
    // A server of the run that answered: its own words pass.
    expect(dialAnswer('relay', { status: 409, json: { why: 'began no switch' } })).toEqual({ status: 409, json: { why: 'began no switch' } })
  })
  it('red: a watch answer with a field or a value outside its whitelist is not sent', async () => {
    const proc = { pid: 1, start: 2, version: null, listening: null, changed: false }
    const ok = { kind: 'same', procs: [proc] }
    for (const op of ['watchStart', 'watchSample']) {
      expect((await ask({ op }, { run: async () => ok })).reply).toEqual({ id: 7, ok: true, value: ok })
      for (const bad of [{ ...ok, why: PLANTED }, { kind: PLANTED, procs: [] }, { ...ok, procs: [{ ...proc, cmd: PLANTED }] }, { ...ok, procs: [{ ...proc, version: UUID }] }, { ...ok, procs: [{ ...proc, pid: PLANTED }] }, [ok], null, PLANTED]) {
        expect((await ask({ op }, { run: async () => bad })).reply, JSON.stringify(bad)).toEqual(code('not-whitelisted'))
      }
    }
    expect((await ask({ op: 'dialogWatch' }, { run: async () => [{ pid: 1, kind: 'dialog' }] })).reply).toMatchObject({ ok: true })
    for (const bad of [[{ pid: 1, kind: 'dialog', what: PLANTED }], [{ pid: 1, kind: PLANTED }], { pid: 1 }]) expect((await ask({ op: 'dialogWatch' }, { run: async () => bad })).reply).toEqual(code('not-whitelisted'))
  })
  it('errorCodeOf answers only words of the list', () => { for (const [, e] of thrown) expect(MAC_ERROR_CODES).toContain(errorCodeOf(e)) })
  it('machine-agent.ts sends nothing in dial mode but dialReply\'s answer and its hello', () => {
    const text = fs.readFileSync(path.join(REPO, 'scripts/leader-switch/machine-agent.ts'), 'utf8')
    const first = text.indexOf('    if (policy) { void policy.dialReply(')
    expect(first).toBeGreaterThan(0)
    expect(text.slice(first).split('\n')[0]).toMatch(/\.then\(send\); continue \}$/)
    // Every other send comes after that line's `continue`, but the hello.
    expect(text.slice(0, first).match(/\bsend\(/g)).toHaveLength(1)
  })
})

describe('the root\'s run/ folder is neither read nor moved by any operation', () => {
  const no = async (op: string, args: unknown[]) => { const r = await ask({ op, args }); expect(r.reply, `${op} ${JSON.stringify(args)}`).toEqual(code('refused-outside-root')) }
  it('red: every spelling of a file there is refused: plain, `..`, `//`, `.`, a symlink to it or to its folder, another case', async () => {
    const files = fs.readdirSync(path.join(R, 'run'))
    expect(files.length).toBeGreaterThan(8)
    for (const f of files) for (const p of [`${R}/run/${f}`, `${R}/machine/../run/${f}`, `${R}//run//${f}`, `${R}/./run/./${f}`, `${R}/machine/link/${f}`, `${R}/RUN/${f}`, `${R}/machine/none/../../run/${f}`]) await no('text', [p])
    await no('text', [`${R}/machine/gate`])
    await no('text', [`${R}/machine/dangling`])
    await no('sha256', [`${R}/run/gate.txt`])
  })
  it('red: a folder that holds run/ is refused to every read (ls, treeBytes, snapshotHome, the logs), and so is run/ itself', async () => {
    for (const op of Object.keys(DIAL_READS)) {
      if (op === 'listenersUnder' || op === 'processesIn' || op === 'side' || op === 'oldPathsLeft') continue
      for (const p of [R, `${R}/`, `${R}/machine/..`, `${R}/run`, `${R}/machine/link`]) await no(op, [p])
    }
    await no('side', [{ home: R, standbyDir: `${R}/machine` }])
    await no('oldPathsLeft', [{ fromHome: '/home/u/a', toHome: R }])
    await no('processesIn', [[`${R}/run`]])
    // Only the two that answer about processes take the root itself.
    expect(dialRefusal('listenersUnder', [R], R, () => true)).toBeNull()
    expect(dialRefusal('processesIn', [[R]], R, () => true)).toBeNull()
  })
  it('red: an operation that writes may not move, replace or remove anything there (a rename would carry the gate to a place that is read)', async () => {
    await no('rename', [`${R}/run/gate.txt`, `${R}/machine/gate2`])
    await no('rename', [`${R}/run`, `${R}/machine/run2`])
    await no('rename', [`${R}/machine/home`, `${R}/run/home`])
    for (const op of ['write', 'mkdir', 'rm', 'chmod', 'corrupt', 'randomFiles', 'cli', 'git'] as const) { expect(Object.hasOwn(WRITES, op)).toBe(true); await no(op, [`${R}/run/gate.txt`, []]); await no(op, [R, []]) }
    expect(fs.readFileSync(path.join(R, 'run', 'gate.txt'), 'utf8')).toBe(PLANTED)
  })
  it('red: a word of a read that joins its place may not step out of it', async () => {
    await no('readTargetState', [`${R}/machine/home`, '../../run/x'])
    await no('transcriptHas', [`${R}/machine/home`, '../../../run/x', 'word'])
  })
  it('the run\'s own files and folders are still read, there or not yet', async () => {
    fs.writeFileSync(path.join(R, 'machine', 'home', 'x'), 'mine')
    expect((await ask({ op: 'text', args: [`${R}/machine/home/x`] })).reply).toEqual({ id: 7, ok: true, value: 'mine' })
    expect((await ask({ op: 'exists', args: [`${R}/machine/home/not/yet`] })).reply).toEqual({ id: 7, ok: true, value: false })
    expect((await ask({ op: 'mkdir', args: [`${R}/machine/new/a`] })).reply).toEqual({ id: 7, ok: true, value: null })
    expect((await ask({ op: 'ls', args: [`${R}/runtime`] })).reply).toEqual({ id: 7, ok: true, value: null })
  })
  it('the error file is in that folder', () => { expect(AGENT_ERRORS.startsWith('run/')).toBe(true) })
})

describe('git and walnut, run by a dialed-in agent, name no file outside the root', () => {
  const refusal = (op: string, words: unknown) => dialRefusal(op, [`${R}/machine/home`, words], R, () => true)?.code ?? null
  it('red: git runs only the subcommands the driver uses, and no word of it is a path outside', () => {
    expect(refusal('git', ['--no-optional-locks', 'status', '--porcelain', '--', '.gitignore'])).toBeNull()
    expect(refusal('git', ['--no-optional-locks', 'ls-files', '--', 'tmp', 'voice-archive'])).toBeNull()
    for (const w of [['diff', '--no-index', '/dev/null', '/Users/x/notes'], ['--no-optional-locks', 'show', 'HEAD'], ['config', '-l'], ['-C', '/Users/x', 'status'], ['-c', 'core.pager=x', 'status'], ['--git-dir=/Users/x/.git', 'status'], [], 'status']) expect(refusal('git', w), JSON.stringify(w)).toBe('refused-arguments')
    for (const w of ['--pathspec-from-file=/Users/x/list', '-X/Users/x/list', '-oX/Users/x/list', '../../../etc', '~/x', `${R}/run/gate.txt`, R, 7]) expect(refusal('git', ['ls-files', w]), String(w)).toBe('refused-arguments')
  })
  it('red: a walnut command names only places of the run', () => {
    for (const w of [['leader', 'switch', '--to', 'machine-b', '--standby-dir', `${R}/machine/standby`], ['leader', 'switch', '--back'], ['leader', 'witnesses', 'init'], ['x', '--url', 'http://127.0.0.1:41000/a/b'], ['x', 'a/b', '1/3']]) expect(refusal('cli', w), JSON.stringify(w)).toBeNull()
    for (const w of ['/Users/x/f', '--standby-dir=/Users/x', 'a:/Users/x', '["/Users/x"]', 'file:///Users/x', '../..', `${R}/../x`, '~/x', '--f=~/x', `${R}/run/plan.json`, `${R}/machine/gate`]) expect(refusal('cli', ['notes', 'read', w]), w).toBe('refused-arguments')
  })
})

it('no reply of this file held a word of the planted text', () => { expect(sent.length).toBeGreaterThan(100); noPlant(sent.filter((s) => !s.includes('"ok":true'))) })

describe('a watch that cannot be read stops the run (watch-poll.ts, real-world.ts)', () => {
  const start = (reads: Array<() => Promise<string>>, maxFails: number) => {
    const got: string[] = []
    const lost: string[] = []
    let n = 0
    const stop = pollWatch({ everyMs: 1000, limitMs: 500, maxFails, read: () => reads[Math.min(n++, reads.length - 1)]!(), on: (v) => { got.push(v) }, lost: (w) => { lost.push(w) } })
    return { got, lost, stop, reads: () => n }
  }
  const ok = async () => 'ok'
  const bad = async () => { throw new Error('op-failed') }
  it('red: after so many failed reads in a row, an answer that never comes among them, it is lost, once, and asked no more; a good read starts the count again', async () => {
    vi.useFakeTimers()
    try {
      const x = start([bad, ok, bad, () => new Promise(() => {}), bad], 2)
      await vi.advanceTimersByTimeAsync(3_600)
      expect(x).toMatchObject({ got: ['ok'], lost: [] })
      await vi.advanceTimersByTimeAsync(1_000)
      expect(x.lost).toEqual(['no answer in 0.5 s'])
      await vi.advanceTimersByTimeAsync(10_000)
      expect(x.lost).toHaveLength(1)
      expect(x.reads()).toBe(4)
    } finally { vi.useRealTimers() }
  })
  it('a poll that was stopped tells nothing, whatever its last read does', async () => {
    vi.useFakeTimers()
    try {
      const x = start([bad], 1)
      x.stop()
      await vi.advanceTimersByTimeAsync(5_000)
      expect(x).toMatchObject({ got: [], lost: [] })
    } finally { vi.useRealTimers() }
  })
  it('the driver reads both watches through it (2 failed samples, 3 failed dialog reads) and aborts when one is lost, the fake Mac\'s too', () => {
    const world = fs.readFileSync(path.join(REPO, 'scripts/leader-switch/real-world.ts'), 'utf8')
    expect(world).toMatch(/pollWatch\(\{ everyMs: 60_000, limitMs: 50_000, maxFails: 2, read: \(\) => io\.op\('watchSample'\), on: macSample, lost: lost\('production'\) \}\)/)
    expect(world).toMatch(/everyMs: 10_000, limitMs: 30_000, maxFails: 3, read: \(\) => io\.op\('dialogWatch'\), lost: lost\('dialog'\)/)
    expect(world).not.toMatch(/op\('(watchSample|dialogWatch)'\)\.then/)
    expect(fs.readFileSync(path.join(REPO, 'scripts/leader-switch-rehearsal.ts'), 'utf8')).toContain('onWatchLost: (why) => { void abort(why, 3) },')
  })
})
