/**
 * A new checkout shares its files' blocks with a checkout of the same repository
 * (src/providers/checkout-share.ts). The disk here may not clone, so `clone` is a plain copy
 * where the swap itself is tested; everything else is real git on real files.
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { CHECKOUT_SHARE_KEYWORD, CHECKOUT_SHARE_RECORD, checkoutShareEnv, checkoutShareHookLine } from '../../src/providers/checkout-share.js'
import { shareCheckout, shareSources } from '../../src/providers/checkout-share-run.js'

let root = ''
let src = ''
let base: NodeJS.ProcessEnv = {}
const NOSYS = Object.assign(new Error('no clone here'), { code: 'EOPNOTSUPP' })
const copy = (from: string, to: string) => fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL)
const git = (cwd: string, args: string[], env: NodeJS.ProcessEnv = base) =>
  execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const ino = (p: string) => fs.lstatSync(p).ino
const FILES = 400

beforeAll(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'checkout-share-')))
  const gitconfig = path.join(root, 'gitconfig')
  fs.writeFileSync(gitconfig, '[user]\n\tname = T\n\temail = t@example.invalid\n[init]\n\tdefaultBranch = main\n')
  base = { PATH: process.env.PATH, HOME: root, TMPDIR: root, GIT_CONFIG_GLOBAL: gitconfig, GIT_CONFIG_NOSYSTEM: '1', LANG: 'C' }
  src = path.join(root, 'src')
  fs.mkdirSync(path.join(src, 'dir'), { recursive: true })
  git(src, ['init', '-q'])
  for (let i = 0; i < FILES; i++) fs.writeFileSync(path.join(src, 'dir', `file-${i}.txt`), `line ${i}\n`.repeat(50))
  fs.writeFileSync(path.join(src, 'run.sh'), '#!/bin/sh\necho hi\n', { mode: 0o755 })
  fs.writeFileSync(path.join(src, 'sp ace\u00e9.txt'), 'x'.repeat(5 * 1024 * 1024))
  fs.writeFileSync(path.join(src, 'empty'), '')
  fs.symlinkSync('run.sh', path.join(src, 'link'))
  git(src, ['add', '-A'])
  git(src, ['commit', '-qm', 'one'])
})
afterAll(() => fs.rmSync(root, { recursive: true, force: true }))

let n = 0
let dst = ''
beforeEach(() => { dst = path.join(root, `co-${++n}`) })

describe('shareCheckout', () => {
  it('replaces every file equal to the source, keeps modes and times, and leaves git clean', async () => {
    git(root, ['clone', '-q', '--shared', src, dst])
    const before = new Map(['dir/file-1.txt', 'run.sh', 'sp ace\u00e9.txt', 'link', 'empty'].map((f) => [f, fs.lstatSync(path.join(dst, f))]))
    const r = await shareCheckout(dst, { clone: copy })
    expect(r).toMatchObject({ outcome: 'shared', files: FILES + 2, leftForTime: 0, sources: [src] })
    expect(r.bytes).toBe(r.total)
    for (const [f, st] of before) {
      const now = fs.lstatSync(path.join(dst, f))
      expect(now.mode, f).toBe(st.mode)
      expect(Math.abs(now.mtimeMs - st.mtimeMs), f).toBeLessThan(1)
      expect(now.ino === st.ino, f).toBe(f === 'link' || f === 'empty')
    }
    // The index knows the new files already: a plumbing diff, which never refreshes, is empty.
    expect(git(dst, ['diff-files', '--name-only'])).toBe('')
    expect(git(dst, ['status', '--porcelain'])).toBe('')
    expect(fs.existsSync(path.join(dst, '.git', 'walnut-share-tmp'))).toBe(false)
  })

  it('runs once per checkout: a second call touches nothing', async () => {
    git(root, ['clone', '-q', '--shared', src, dst])
    await shareCheckout(dst, { clone: copy })
    const was = ino(path.join(dst, 'run.sh'))
    expect((await shareCheckout(dst, { clone: copy })).outcome).toBe('already')
    expect(ino(path.join(dst, 'run.sh'))).toBe(was)
  })

  it('never takes the source\'s bytes: an edited, a missing and a same-size file keep the checkout\'s own', async () => {
    const own = path.join(root, `src-${n}`)
    git(root, ['clone', '-q', src, own])
    git(root, ['clone', '-q', '--shared', own, dst])
    fs.writeFileSync(path.join(own, 'run.sh'), '#!/bin/sh\necho HI\n')
    fs.appendFileSync(path.join(own, 'dir/file-2.txt'), 'more')
    fs.rmSync(path.join(own, 'dir/file-3.txt'))
    const r = await shareCheckout(dst, { clone: copy })
    // file-2 and file-3 come from no source; run.sh is cloned, compared and dropped.
    expect(r).toMatchObject({ outcome: 'shared', files: FILES - 1 })
    expect(fs.readFileSync(path.join(dst, 'run.sh'), 'utf8')).toContain('echo hi')
    expect(git(dst, ['status', '--porcelain'])).toBe('')
  })

  it('a source edited between the clone and the swap, and a file edited in the checkout, lose nothing', async () => {
    git(root, ['clone', '-q', '--shared', src, dst])
    const mine = path.join(dst, 'dir/file-5.txt')
    const r = await shareCheckout(dst, {
      clone: (from, to) => {
        copy(from, to)
        if (from.endsWith('file-4.txt')) fs.writeFileSync(to, 'X'.repeat(fs.statSync(to).size))
        if (from.endsWith('file-5.txt')) fs.writeFileSync(mine, 'my own edit')
      },
    })
    expect(r.files).toBe(FILES)
    expect(fs.readFileSync(path.join(dst, 'dir/file-4.txt'), 'utf8')).toContain('line 4\n')
    expect(fs.readFileSync(mine, 'utf8')).toBe('my own edit')
  })

  it('a disk that cannot clone is asked once, and nothing changes', async () => {
    git(root, ['clone', '-q', '--shared', src, dst])
    const was = ino(path.join(dst, 'run.sh'))
    let asked = 0
    expect((await shareCheckout(dst, { clone: () => { asked++; throw NOSYS } })).outcome).toBe('unsupported')
    expect(asked).toBe(1)
    expect(JSON.parse(fs.readFileSync(path.join(dst, '.git', CHECKOUT_SHARE_RECORD), 'utf8')).outcome).toBe('unsupported')
    expect(ino(path.join(dst, 'run.sh'))).toBe(was)
    expect(git(dst, ['status', '--porcelain'])).toBe('')
  })

  it('a disk that clones but refuses the rename (two mounts of one disk) stops at the first', async () => {
    git(root, ['clone', '-q', '--shared', src, dst])
    let asked = 0
    const rename = vi.spyOn(fsp, 'rename').mockRejectedValue(Object.assign(new Error('x'), { code: 'EXDEV' }))
    try {
      expect((await shareCheckout(dst, { clone: (a, b) => { asked++; copy(a, b) } })).outcome).toBe('unsupported')
    } finally { rename.mockRestore() }
    expect(asked).toBe(1)
    expect(git(dst, ['status', '--porcelain'])).toBe('')
  })

  it('out of time: the largest files went first, and it says what is left', async () => {
    git(root, ['clone', '-q', '--shared', src, dst])
    let t = 0
    const r = await shareCheckout(dst, { clone: copy, now: () => t++, budgetMs: 5 })
    expect(r.files).toBeGreaterThan(0)
    expect(r.files).toBeLessThan(FILES)
    expect(r.bytes).toBeGreaterThan(5 * 1024 * 1024 - 1)
    expect(r.leftForTime).toBe(r.total - r.bytes)
  })

  it('leaves hard links alone, and a repository with no other checkout', async () => {
    git(root, ['clone', '-q', '--shared', src, dst])
    fs.linkSync(path.join(dst, 'run.sh'), path.join(root, `hard-${n}`))
    await shareCheckout(dst, { clone: copy })
    expect(ino(path.join(dst, 'run.sh'))).toBe(ino(path.join(root, `hard-${n}`)))
    const alone = path.join(root, `alone-${n}`)
    fs.mkdirSync(alone)
    git(alone, ['init', '-q'])
    expect((await shareCheckout(alone, { clone: copy })).outcome).toBe('no-source')
  })
})

describe('disks', () => {
  /** A second disk this machine has anyway (Linux's memory disk). */
  const other = (() => { try { return fs.statSync('/dev/shm').dev !== fs.statSync(os.tmpdir()).dev ? fs.mkdtempSync('/dev/shm/checkout-share-') : '' } catch { return '' } })()
  afterAll(() => { if (other) fs.rmSync(other, { recursive: true, force: true }) })

  it.skipIf(!other)('a worktree on another disk than its repository tries nothing', async () => {
    const wt = path.join(other, 'wt')
    git(src, ['worktree', 'add', '-q', '--detach', wt])
    let asked = 0
    const r = await shareCheckout(wt, { clone: (a, b) => { asked++; copy(a, b) } })
    git(src, ['worktree', 'remove', '--force', wt])
    expect([r.outcome, asked]).toEqual(['unsupported', 0])
  })

  it.skipIf(!other)('a source on another disk is passed over for one on this disk', async () => {
    const own = path.join(root, `src-${n}`)
    git(root, ['clone', '-q', src, own])
    const far = path.join(other, 'far')
    git(own, ['worktree', 'add', '-q', '--detach', far])
    git(root, ['clone', '-q', '--shared', own, dst])
    expect(await shareSources(dst)).toEqual([own])
    expect(await shareSources(far)).toEqual([])
  })
})

describe('shareSources', () => {
  it('finds the source of a --shared clone, a plain local clone and a worktree; the same commit first', async () => {
    const own = path.join(root, `src-${n}`)
    git(root, ['clone', '-q', src, own])
    expect((await shareSources(own))[0]).toBe(src)
    const side = path.join(root, `side-${n}`)
    git(own, ['worktree', 'add', '-q', '-b', 'side', side])
    git(side, ['commit', '-q', '--allow-empty', '-m', 'two'])
    git(own, ['worktree', 'add', '-q', '-b', 'mine', dst, 'side'])
    expect((await shareSources(dst)).slice(0, 2)).toEqual([side, own])
    git(own, ['worktree', 'remove', '--force', side])
  })
})

describe('the hook', () => {
  /** A stand-in for the `walnut` shim: it records the call. */
  const shim = (exit = 0) => {
    const p = path.join(root, `it's a shim-${n}`)
    fs.writeFileSync(p, `#!/bin/sh\necho "$@" >> '${path.join(root, `calls-${n}`)}'\nexit ${exit}\n`, { mode: 0o755 })
    return p
  }
  const calls = () => { try { return fs.readFileSync(path.join(root, `calls-${n}`), 'utf8').trim().split('\n') } catch { return [] } }
  /** Run the hook's line the way git does: a shell, the three arguments appended. */
  const hook = (line: string, cwd: string, ...args: string[]) =>
    execFileSync('/bin/sh', ['-c', `${line} "$@"`, 'hook', ...args], { cwd, env: base, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  const ZERO = '0'.repeat(40)

  it('asks for a new checkout once, and never fails the git command', async () => {
    git(root, ['clone', '-q', '--shared', src, dst])
    const line = checkoutShareHookLine(shim(1))
    expect(hook(line, dst, ZERO, 'a'.repeat(40), '1')).toBe('')
    expect(calls()).toEqual([`${CHECKOUT_SHARE_KEYWORD} ${dst}`])
    fs.writeFileSync(path.join(dst, '.git', CHECKOUT_SHARE_RECORD), '{}')
    hook(line, dst, ZERO, 'a'.repeat(40), '1')
    expect(calls()).toHaveLength(1)
  })

  it('an old checkout, a file checkout and a small repository never start the program', async () => {
    git(root, ['clone', '-q', '--shared', src, dst])
    const line = checkoutShareHookLine(shim())
    const old = new Date(Date.now() - 3600_000)
    fs.writeFileSync(path.join(dst, '.git', 'description'), 'x')
    hook(line, dst, 'b'.repeat(40), 'a'.repeat(40), '0')
    fs.utimesSync(path.join(dst, '.git', 'description'), old, old)
    hook(line, dst, 'b'.repeat(40), 'a'.repeat(40), '1')
    // Leaving an unborn branch (`checkout --orphan`) says all zeros too.
    hook(line, dst, ZERO, 'a'.repeat(40), '1')
    const small = path.join(root, `small-${n}`)
    fs.mkdirSync(small)
    git(small, ['init', '-q'])
    fs.writeFileSync(path.join(small, 'a'), 'a')
    git(small, ['add', 'a'])
    hook(line, small, ZERO, 'a'.repeat(40), '1')
    expect(calls()).toEqual([])
  })

  it('a checkout made with --no-checkout asks at its first `git checkout`', async () => {
    git(root, ['clone', '-q', '-n', '--shared', src, dst])
    fs.writeFileSync(path.join(dst, '.git', 'description'), 'x')
    git(dst, ['checkout', '-q', 'HEAD', '--', '.'])
    hook(checkoutShareHookLine(shim()), dst, 'b'.repeat(40), 'a'.repeat(40), '1')
    expect(calls()).toHaveLength(1)
  })

  it('one command can turn it off', () => {
    git(root, ['clone', '-q', '--shared', src, dst])
    execFileSync('/bin/sh', ['-c', `${checkoutShareHookLine(shim())} "$@"`, 'hook', ZERO, 'a'.repeat(40), '1'], { cwd: dst, env: { ...base, WALNUT_CHECKOUT_SHARE: '0' } })
    expect(calls()).toEqual([])
  })

  it('a missing shim is silent', async () => {
    git(root, ['clone', '-q', '--shared', src, dst])
    expect(hook(checkoutShareHookLine(path.join(root, 'gone')), dst, ZERO, 'a'.repeat(40), '1')).toBe('')
  })

  it('rides git\'s own variable beside what is there, once, and off by its switch', () => {
    const own = { GIT_CONFIG_PARAMETERS: "'user.name=It'\\''s me' 'alias.x'='status'" }
    const one = { ...base, ...own, ...checkoutShareEnv(own, shim()) }
    // Replaced, not repeated, when a Walnut starts inside a session; the last shim is the one that runs.
    const two = { ...one, ...checkoutShareEnv({ ...one, ...checkoutShareEnv(one, "/b/it's/walnut") }, shim()) }
    expect(two.GIT_CONFIG_PARAMETERS).toBe(one.GIT_CONFIG_PARAMETERS)
    expect(two.GIT_CONFIG_PARAMETERS!.startsWith(`${own.GIT_CONFIG_PARAMETERS} `)).toBe(true)
    expect(git(src, ['config', '--get', 'user.name'], two)).toBe("It's me")
    expect(git(src, ['config', '--get', 'alias.x'], two)).toBe('status')
    expect(git(src, ['-c', 'user.name=Other', 'config', '--get', 'hook.walnut-share-checkout.event'], two)).toBe('post-checkout')
    expect(git(src, ['config', '--get', 'hook.walnut-share-checkout.command'], two)).toBe(checkoutShareHookLine(shim()))
    expect(checkoutShareEnv({ WALNUT_CHECKOUT_SHARE: '0' }, '/a')).toEqual({})
    // One variable, and no name an engine's secret filter drops half of (*KEY*, *SECRET*, *TOKEN*).
    expect(Object.keys(checkoutShareEnv({}, '/a'))).toEqual(['GIT_CONFIG_PARAMETERS'])
    // git reads it: one that knows hooks named in config (2.54) runs it.
    git(root, ['clone', '-q', '--shared', src, dst], two)
    const [major, minor] = git(root, ['--version']).replace(/^\D+/, '').split('.').map(Number)
    expect(calls()).toHaveLength(major! > 2 || minor! >= 54 ? 1 : 0)
  })
})
