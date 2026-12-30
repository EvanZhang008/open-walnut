/**
 * A `walnut` call of a practice session labels itself a test run (src/lib/practice-run.ts).
 * 2026-12-26: a prompt tried on `claude -p`, its WALNUT_ variables taken out, made 49 thread_create
 * calls on the user's own Walnut, and nothing in them said they were practice.
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { markPracticeRun, practiceLabelOf, type ParentProcess } from '../../src/lib/practice-run.js'

const SID = 'ab0304cd-0000-4ebb-b45f-05ed25fdefb9'
/** Process 90 is the practice agent's shell, 80 its `claude -p`, 70 the session's script, 60 the session. */
const tree = (over: Record<number, ParentProcess> = {}) => async (pid: number): Promise<ParentProcess | null> =>
  ({ 90: { ppid: 80 }, 80: { ppid: 70 }, 70: { ppid: 60, sid: SID }, 60: { ppid: 1, sid: SID }, ...over })[pid] ?? null

describe('a practice session', () => {
  it('is named by the session above it', async () => {
    expect(await practiceLabelOf({ CLAUDECODE: '1' }, 90, tree())).toBe('practice-in-ab0304cd')
  })

  it.each([
    ['a session\'s own call', { CLAUDECODE: '1', WALNUT_SESSION_ID: SID }],
    ['one that labels itself', { CLAUDECODE: '1', WALNUT_TEST_RUN: 'production:mine' }],
    ['a trigger\'s check', { CLAUDECODE: '1', WALNUT_CHECK_TOKEN: 't' }],
    ['a script or a person\'s terminal, not inside Claude Code', {}],
  ])('%s is none', async (_what, env) => {
    expect(await practiceLabelOf(env, 90, tree())).toBeUndefined()
  })

  it('a Claude Code the user started in a terminal, and a process that cannot be read, are none', async () => {
    expect(await practiceLabelOf({ CLAUDECODE: '1' }, 90, tree({ 70: { ppid: 60 }, 60: { ppid: 1 } }))).toBeUndefined()
    expect(await practiceLabelOf({ CLAUDECODE: '1' }, 90, async () => null)).toBeUndefined()
    expect(await practiceLabelOf({ CLAUDECODE: '1' }, 90, async () => { throw new Error('gone') })).toBeUndefined()
    // A loop in what was read ends.
    expect(await practiceLabelOf({ CLAUDECODE: '1' }, 90, async (pid) => ({ ppid: pid === 90 ? 80 : 90 }))).toBeUndefined()
  })

  it('leaves the environment alone when it is none', async () => {
    const env: NodeJS.ProcessEnv = { WALNUT_SESSION_ID: SID, CLAUDECODE: '1' }
    await markPracticeRun(env)
    expect(env).toEqual({ WALNUT_SESSION_ID: SID, CLAUDECODE: '1' })
  })

  it('reads real processes: a shell whose parent holds a session it does not', async () => {
    const lib = path.resolve(import.meta.dirname, '../../src/lib/practice-run.ts')
    const inner = `import(${JSON.stringify(lib)}).then(async (m) => { await m.markPracticeRun(); console.log('label=' + (process.env.WALNUT_TEST_RUN ?? 'none')) })`
    // The outer shell stays the parent (a second command after it), as a session's script does.
    const child = spawn('/bin/sh', ['-c', 'env -u WALNUT_SESSION_ID CLAUDECODE=1 bun -e "$INNER"; true'], {
      env: { PATH: process.env.PATH, HOME: process.env.HOME, INNER: inner, WALNUT_SESSION_ID: SID },
    })
    let out = ''
    child.stdout.on('data', (d) => { out += String(d) })
    await new Promise((r) => child.once('close', r))
    expect(out).toContain('label=practice-in-ab0304cd')
  }, 30_000)

  // A start of the walnut command names its calls from its environment (cliCallerFromEnv) or runs the
  // host's own client: each of them has to look for a practice session first. cli.ts was left out at first.
  it('is looked for by every program the walnut command starts as', () => {
    const src = path.resolve(import.meta.dirname, '../../src')
    const starts = fs.readdirSync(src).filter((f) => f.endsWith('.ts')).map((f) => path.join(src, f))
      .filter((f) => /\bcliCallerFromEnv\(/.test(fs.readFileSync(f, 'utf8')))
    expect(starts.map((f) => path.basename(f)).sort()).toEqual(expect.arrayContaining(['cli-fast.ts', 'cli.ts']))
    for (const file of [...starts, path.join(src, 'providers/wn-cli.ts')]) {
      expect(fs.readFileSync(file, 'utf8'), path.basename(file)).toMatch(/await markPracticeRun\(\)/)
    }
  })
})
