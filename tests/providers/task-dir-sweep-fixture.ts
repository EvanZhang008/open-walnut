/**
 * Shared setup of the task-dir sweep tests against real git repos (task-dir-sweep-checkpoints.test.ts,
 * task-dir-sweep-unseen-work.test.ts): a fresh temp dir per test, the task-dir root inside it, and
 * git with a clean env and a temp HOME (no user config, no hooks), run only on repos made here.
 */
import { beforeAll, afterAll, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { ensureTaskDir, TASK_DIR_MARKER } from '../../src/providers/task-dir-core.js'

export const OLD = new Date(Date.now() - 30 * 86_400_000)
/**
 * The clock a test's borrow index walks by: later than every folder time the test just made, by
 * more than CHANGE_CLOCK_SLACK_MS, as a walk on a real host comes long after the folders it reads.
 * A walk begun in the same millisecond as a test's last mkdir reads that folder as changed (CI,
 * 2026-12-13). Every index of one test takes it, so a record one writes is not "in the future" of another.
 * A change a test makes after a walk is stamped by it too (utimes, ensureTaskDir's time).
 */
export const walkClock = (): number => Date.now() + 10_000
export const isRoot = typeof process.getuid === 'function' && process.getuid() === 0

/** Registers the hooks; read `fx.tmp` and `fx.root` inside a test (they change per test). */
export function useSweepFixture() {
  const fx = { tmp: '', root: '', locked: [] as string[] }
  const prevVolatile = process.env.WALNUT_TASK_DIR_VOLATILE
  beforeAll(() => { process.env.WALNUT_TASK_DIR_VOLATILE = '' })
  afterAll(() => { if (prevVolatile === undefined) delete process.env.WALNUT_TASK_DIR_VOLATILE; else process.env.WALNUT_TASK_DIR_VOLATILE = prevVolatile })
  beforeEach(() => {
    fx.tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-sweep-cp-')))
    fs.mkdirSync(path.join(fx.tmp, 'home'))
    fx.root = path.join(fx.tmp, 'state', 'open-walnut', 'tasks')
  })
  afterEach(() => {
    for (const d of fx.locked.splice(0)) fs.chmodSync(d, 0o700)
    fs.rmSync(fx.tmp, { recursive: true, force: true })
  })

  const gitEnv = () => ({ PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: path.join(fx.tmp, 'home'), GIT_CONFIG_NOSYSTEM: '1' })
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'init.defaultBranch=main', '-c', 'core.hooksPath=/dev/null', ...args], { cwd, env: gitEnv(), encoding: 'utf8' })

  /** A pushed repo outside the root: the bare remote, and a seed checkout that pushed to it. */
  function remote(name: string): { bare: string; seed: string } {
    const bare = path.join(fx.tmp, `remote-${name}.git`)
    fs.mkdirSync(bare, { recursive: true })
    git(bare, 'init', '--bare', '-q')
    const seed = path.join(fx.tmp, `seed-${name}`)
    fs.mkdirSync(seed)
    git(seed, 'init', '-q')
    fs.writeFileSync(path.join(seed, 'a.txt'), 'a\n')
    git(seed, 'add', '.')
    git(seed, 'commit', '-qm', 'seed')
    git(seed, 'push', '-q', bare, 'HEAD:main')
    git(seed, 'remote', 'add', 'origin', bare)
    git(seed, 'fetch', '-q', 'origin')
    return { bare, seed }
  }

  const doneDir = async (id: string): Promise<string> => (await ensureTaskDir(fx.root, id, undefined, OLD))!
  const marker = (dir: string) => JSON.parse(fs.readFileSync(path.join(dir, TASK_DIR_MARKER), 'utf8')) as Record<string, string>

  /** A finished task directory with a clean, pushed clone, and another whose clone borrows its objects. */
  async function lenderAndBorrower(): Promise<{ lender: string; borrower: string; borrowerDir: string }> {
    const { bare } = remote('lend2')
    const lender = await doneDir('lender-task')
    git(lender, 'clone', '-q', bare, path.join(lender, 'app'))
    const borrowerDir = await doneDir('borrower-task')
    const borrower = path.join(borrowerDir, 'borrower')
    git(borrowerDir, 'clone', '-q', '--shared', path.join(lender, 'app'), borrower)
    git(borrower, 'remote', 'add', 'up', bare)
    git(borrower, 'fetch', '-q', 'up')
    return { lender, borrower, borrowerDir }
  }

  return { fx, git, remote, doneDir, marker, lenderAndBorrower }
}
