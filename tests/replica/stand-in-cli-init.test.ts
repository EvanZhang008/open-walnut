/**
 * A stand-in `claude` that a daemon runs as a session's long-running CLI prints its init the way
 * Claude Code does: with each line it takes, never at boot. Probed on the real CLI 2.1.322
 * (2026-11-29): `claude -p --input-format stream-json --output-format stream-json` given no line
 * prints nothing; each line then prints `session_state_changed running`, `init`, the turn,
 * `result`, `session_state_changed idle`.
 *
 * Walnut's turn fold (src/providers/daemon-fold.ts) reads an init as a turn's start. A stand-in
 * that prints one at boot makes every session started with no message (a moved org node, an idle
 * engine switch) read as mid-turn for good, so the next move of it waits for a turn's end that never
 * comes (2026-11-29: the leader-switch rehearsal's second tier, where the first round's lead, moved
 * back with no message after it, waited "for its turn to end" through two more switches).
 *
 * The class: every script under tests/ and scripts/ that prints an init line. The long-running
 * session stand-ins are started here with no line, then given two; every other one is listed with
 * why it may still print its init at boot, so a new one is looked at once (the list only shrinks).
 */
import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const REPO = path.resolve(import.meta.dirname, '../..')

/** The long-running session stand-ins: started idle, then given lines (below). */
const PER_LINE = ['tests/helpers/replica-mock-cli.cjs', 'tests/fleet/host-image/mock-claude.cjs', 'tests/helpers/live-step-cli.cjs']

/** Scripts that still print an init at boot, and why that is allowed for now. */
const BOOT_INIT: Record<string, string> = {
  'tests/providers/mock-claude.mjs': 'the in-process suites\' CLI: a new session and a fork print init at boot, which its tests were written against; a resume prints it with its first line (tests/providers/mock-claude-resume-init.test.ts)',
  'tests/providers/mock-warm-claude.mjs': 'one browser fixture\'s session, always started with its message',
  'tests/providers/mock-ssh.mjs': 'not long-running: prints one canned turn per run',
  'tests/providers/mock-claude-replay.mjs': 'replays one turn per run, started with its message',
  'tests/e2e/fixtures/session-budget-cli.mjs': 'the budget cleanup fixture: no turn fold reads its output',
  'tests/helpers/shell-helper-fake-claude.cjs': 'a one-shot model helper\'s CLI, not a session',
  'tests/helpers/oneshot-fake-claude.cjs': 'a one-shot model helper\'s CLI, not a session',
}

const INIT_LINE = /subtype['"]?\s*:\s*['"]init['"]/

function scriptsPrintingInit(): string[] {
  const found: string[] = []
  const walk = (dir: string): void => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name.startsWith('.')) continue
      const p = path.join(dir, e.name)
      if (e.isDirectory()) walk(p)
      else if (/\.(c|m)?js$/.test(e.name) && INIT_LINE.test(fs.readFileSync(p, 'utf8'))) found.push(path.relative(REPO, p))
    }
  }
  for (const top of ['tests', 'scripts']) walk(path.join(REPO, top))
  return found.sort()
}

let proc: ChildProcess | null = null
let home = ''
afterEach(async () => {
  if (proc && proc.exitCode === null && proc.signalCode === null) {
    const p = proc
    await new Promise<void>((r) => { p.once('exit', () => r()); p.kill('SIGTERM') })
  }
  proc = null
  if (home) fs.rmSync(home, { recursive: true, force: true })
})

type Out = Record<string, any>
function start(script: string) {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'marina-init-'))
  const cwd = fs.realpathSync(fs.mkdtempSync(path.join(home, 'work-')))
  proc = spawn(process.execPath, [path.join(REPO, script), '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--session-id', 'cccccccc-7004-4004-8004-000000000004'], {
    cwd, env: { PATH: process.env.PATH ?? '', HOME: home, CLAUDE_CONFIG_DIR: path.join(home, '.claude'), MOCK_THINK_MS: '30' }, stdio: ['pipe', 'pipe', 'ignore'],
  })
  const lines: Out[] = []
  let buf = ''
  proc.stdout!.on('data', (b: Buffer) => {
    buf += b.toString('utf8')
    for (let nl = buf.indexOf('\n'); nl !== -1; nl = buf.indexOf('\n')) {
      const l = buf.slice(0, nl); buf = buf.slice(nl + 1)
      if (l.trim()) lines.push(JSON.parse(l) as Out)
    }
  })
  const send = (o: unknown) => proc!.stdin!.write(JSON.stringify(o) + '\n')
  const until = async (pred: () => boolean, ms = 10_000) => {
    const t0 = Date.now()
    while (!pred()) {
      if (Date.now() - t0 > ms) throw new Error(`timed out; got ${JSON.stringify(lines.map((l) => `${l.type}:${l.subtype ?? l.state ?? ''}`))}`)
      await new Promise((r) => setTimeout(r, 20))
    }
  }
  return { lines, send, until }
}

describe('a stand-in claude prints its init with each line it takes, never at boot', () => {
  it('every script that prints an init is checked here or listed with its reason', () => {
    const known = [...PER_LINE, ...Object.keys(BOOT_INIT)].sort()
    // A new one: make it print its init with each line (as PER_LINE do) and add it there, or list why not.
    // One gone, or one that no longer prints an init: take it off the list.
    expect(scriptsPrintingInit()).toEqual(known)
  })

  for (const script of PER_LINE) {
    it(`${script}: idle it prints no init; each line opens with running, then its init`, async () => {
      const m = start(script)
      // Up and reading its input: it answers a control request. Nothing said of a turn.
      m.send({ type: 'control_request', request_id: 'r-up', request: { subtype: 'get_settings' } })
      await m.until(() => m.lines.some((l) => l.type === 'control_response'))
      expect(m.lines.filter((l) => l.subtype === 'init' || l.subtype === 'session_state_changed')).toEqual([])
      for (const [i, words] of ['first', 'second'].entries()) {
        m.send({ type: 'user', uuid: `aaaaaaaa-0000-4000-8000-00000000000${i}`, message: { role: 'user', content: [{ type: 'text', text: words }] } })
        await m.until(() => m.lines.filter((l) => l.subtype === 'session_state_changed' && l.state === 'idle').length === i + 1)
      }
      // Per turn, in the real CLI's order: running, init, the answer, the result, idle.
      const kinds = m.lines.filter((l) => l.type !== 'control_response' && l.type !== 'command_lifecycle')
        .map((l) => (l.type === 'system' ? (l.subtype === 'init' ? 'init' : l.state) : l.type))
      expect(kinds).toEqual(['running', 'init', 'assistant', 'result', 'idle', 'running', 'init', 'assistant', 'result', 'idle'])
    })
  }
})
