/**
 * transfer.pack against REAL git repos and folders in a temp dir: what the
 * receiving host gets must rebuild the sender's workspace exactly (the patch
 * applies onto a fresh clone, the untracked archive extracts the files, the
 * bundle carries the commits no remote has).
 *
 * MACHINE SAFETY: every repo, remote and output lives under one temp dir, git
 * runs with a temp global config and no inherited GIT_DIR (gitChildEnv), and
 * the core's spawn refuses any cwd outside the temp dir.
 */
import { afterAll, describe, expect, it } from 'vitest'
import { spawn, execFileSync } from 'node:child_process'
import * as crypto from 'node:crypto'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { gitChildEnv } from '../../src/lib/git-env.js'
import { cloneUrlOf } from '../../src/core/transfer/work-words.js'
import { createTransferPack, type TransferPackDeps } from '../../src/providers/transfer-pack-core.js'

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-transfer-pack-')))
afterAll(() => { if (tmp.includes('walnut-transfer-pack-')) fs.rmSync(tmp, { recursive: true, force: true }) })
const gitconfig = path.join(tmp, 'gitconfig')
fs.writeFileSync(gitconfig, '[user]\n\tname = Packer\n\temail = packer@example.com\n[init]\n\tdefaultBranch = main\n')
const env = { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: tmp, TMPDIR: tmp, GIT_CONFIG_GLOBAL: gitconfig, GIT_CONFIG_NOSYSTEM: '1', LANG: 'C' }
const gitEnv = gitChildEnv(env)

const packerDeps = {
  fs, path, crypto, env, home: tmp,
  spawn: ((cmd: string, args: string[], o: Record<string, unknown>) => {
    // The one read outside it: the identity git uses outside any repository (HOME and the
    // global config are the temp ones above).
    const hostIdentity = o.cwd === '/' && cmd === 'git' && args[0] === 'config' && args[1] === '--get' && /^user\.(name|email)$/.test(args[2] ?? '')
    if (!String(o.cwd).startsWith(tmp) && !hostIdentity) throw new Error('spawn outside the temp dir: ' + String(o.cwd))
    return spawn(cmd, args, o)
  }) as unknown as TransferPackDeps['spawn'],
}
const packer = createTransferPack(packerDeps)

let n = 0
function dir(name: string): string {
  const d = path.join(tmp, String(++n) + '-' + name)
  fs.mkdirSync(d, { recursive: true })
  return d
}
const git = (cwd: string, args: string[]) => execFileSync('git', args, { cwd, env: gitEnv, stdio: 'pipe' }).toString('utf8').trim()
const write = (p: string, data: string | Buffer) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, data) }
const sha = (p: string) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex')
const BIN_A = Buffer.from([0, 1, 2, 3, 255, 254, 0, 0, 10, 13, 0, 7])
const BIN_B = crypto.randomBytes(3000)

/** A bare remote plus a clone with one commit pushed to it (upstream set). */
function pushedRepo(name: string): { root: string; remote: string; work: string } {
  const root = dir(name)
  const remote = path.join(root, 'remote.git')
  git(root, ['init', '-q', '--bare', remote])
  const work = path.join(root, 'work')
  git(root, ['clone', '-q', remote, work])
  write(path.join(work, 'src/a.txt'), 'a1\na2\na3\n')
  write(path.join(work, 'keep.txt'), 'keep\n')
  write(path.join(work, 'gone.txt'), 'to be deleted\n')
  write(path.join(work, 'img.bin'), BIN_A)
  write(path.join(work, '.gitignore'), 'node_modules/\n*.log\n')
  git(work, ['add', '-A'])
  git(work, ['commit', '-q', '-m', 'first'])
  git(work, ['push', '-q', '-u', 'origin', 'main'])
  // Another host reaches a remote by its URL: a folder here would make the pack carry every commit.
  git(work, ['remote', 'set-url', 'origin', 'https://example.invalid/' + name + '.git'])
  return { root, remote, work }
}

/** Every file under `d` except .git, as relative path -> sha256. */
function tree(d: string): Record<string, string> {
  const out: Record<string, string> = {}
  const walk = (rel: string) => {
    for (const e of fs.readdirSync(path.join(d, rel), { withFileTypes: true })) {
      const r = rel ? rel + '/' + e.name : e.name
      if (e.name === '.git') continue
      if (e.isDirectory()) walk(r)
      else out[r] = sha(path.join(d, r))
    }
  }
  walk('')
  return out
}

function tarList(file: string): string[] {
  return execFileSync('tar', ['-tzf', file], { encoding: 'utf8' }).split('\n').filter(Boolean)
    .map((l) => l.replace(/^\.\//, '')).filter((l) => l && l !== '.' && !l.endsWith('/')).sort()
}

describe('transfer.pack: git repos', () => {
  it('a clean repo whose HEAD is pushed: meta only, no bundle', async () => {
    const { root, work } = pushedRepo('clean')
    const out = path.join(root, 'out')
    const r = await packer.pack({ cwd: path.join(work, 'src'), outDir: out })
    expect(r.files.map((f) => f.name)).toEqual(['meta.json'])
    expect(r.meta).toMatchObject({
      kind: 'git', root: work, relCwd: 'src', branch: 'main', head: git(work, ['rev-parse', 'HEAD']),
      upstream: 'origin/main', headOnRemote: true, dirty: false, bundle: null,
      remotes: [{ name: 'origin', url: 'https://example.invalid/clean.git' }], untracked: { count: 0, bytes: 0, skipped: [] },
    })
    expect(JSON.parse(fs.readFileSync(path.join(out, 'meta.json'), 'utf8'))).toEqual(r.meta)
    expect(r.files[0].sha256).toBe(sha(path.join(out, 'meta.json')))
    // This repo commits as the machine does: no identity of its own travels.
    expect(r.meta.identity).toBeUndefined()
  })

  it('carries the identity the repository itself sets, its own config or an includeIf for its directory', async () => {
    const { root, work } = pushedRepo('identity')
    git(work, ['config', 'user.email', 'own@example.com'])
    const r = await packer.pack({ cwd: work, outDir: path.join(root, 'out') })
    // Only what it sets for itself: the target keeps its own name.
    expect(r.meta.identity).toEqual({ email: 'own@example.com' })

    const inc = pushedRepo('included')
    const extra = path.join(inc.root, 'personal.gitconfig')
    fs.writeFileSync(extra, '[user]\n\tname = Included\n\temail = included@example.com\n')
    const scoped = path.join(inc.root, 'scoped.gitconfig')
    fs.writeFileSync(scoped, fs.readFileSync(gitconfig, 'utf8') + `[includeIf "gitdir:${fs.realpathSync(inc.work)}/"]\n\tpath = ${extra}\n`)
    const viaInclude = createTransferPack({ ...packerDeps, env: { ...env, GIT_CONFIG_GLOBAL: scoped } })
    const r2 = await viaInclude.pack({ cwd: inc.work, outDir: path.join(inc.root, 'out') })
    expect(r2.meta.identity).toEqual({ name: 'Included', email: 'included@example.com' })
  })

  it('a dirty repo (staged, unstaged, deleted, untracked, binary) rebuilds exactly on a fresh clone', async () => {
    const { root, work, remote } = pushedRepo('dirty')
    write(path.join(work, 'src/a.txt'), 'a1\nCHANGED\na3\n') // unstaged
    write(path.join(work, 'staged.txt'), 'staged new file\n')
    git(work, ['add', 'staged.txt']) // staged add
    write(path.join(work, 'keep.txt'), 'keep, staged edit\n')
    git(work, ['add', 'keep.txt'])
    write(path.join(work, 'keep.txt'), 'keep, staged edit\nthen unstaged on top\n') // both
    fs.rmSync(path.join(work, 'gone.txt')) // deletion
    write(path.join(work, 'img.bin'), BIN_B) // binary change
    write(path.join(work, 'notes/todo.md'), 'untracked é\n') // untracked, nested
    write(path.join(work, 'raw.dat'), crypto.randomBytes(2048)) // untracked binary
    write(path.join(work, 'node_modules/x/index.js'), 'ignored\n')
    write(path.join(work, 'debug.log'), 'ignored\n')
    // A list line starting with `-` must stay a file name for tar, never an option.
    write(path.join(work, '--checkpoint=1'), 'odd name\n')
    const out = path.join(root, 'out')
    const r = await packer.pack({ cwd: work, outDir: out })
    expect(r.files.map((f) => f.name)).toEqual(['meta.json', 'changes.patch', 'untracked.tgz'])
    expect(r.meta.dirty).toBe(true)
    expect(r.meta.headOnRemote).toBe(true)
    expect(r.meta.bundle).toBeNull()
    expect(r.meta.untracked!.count).toBe(3)
    for (const f of r.files) {
      expect(f.sha256).toBe(sha(path.join(out, f.name)))
      expect(f.size).toBe(fs.statSync(path.join(out, f.name)).size)
    }
    expect(tarList(path.join(out, 'untracked.tgz'))).toEqual(['--checkpoint=1', 'notes/todo.md', 'raw.dat'])

    const clone = path.join(root, 'clone')
    git(root, ['clone', '-q', remote, clone])
    git(clone, ['apply', '--index', '--binary', path.join(out, 'changes.patch')])
    execFileSync('tar', ['-xzf', path.join(out, 'untracked.tgz')], { cwd: clone })
    const expected = tree(work)
    delete expected['node_modules/x/index.js']
    delete expected['debug.log']
    expect(tree(clone)).toEqual(expected)
  })

  it('commits no remote has go in a bundle from the merge base', async () => {
    const { root, work, remote } = pushedRepo('ahead')
    const base = git(work, ['rev-parse', 'HEAD'])
    write(path.join(work, 'src/a.txt'), 'second\n')
    git(work, ['commit', '-q', '-am', 'second'])
    write(path.join(work, 'img.bin'), BIN_B)
    git(work, ['commit', '-q', '-am', 'third'])
    const head = git(work, ['rev-parse', 'HEAD'])
    const out = path.join(root, 'out')
    const r = await packer.pack({ cwd: work, outDir: out })
    expect(r.meta).toMatchObject({ headOnRemote: false, head, dirty: false, bundle: { base } })
    expect(r.files.map((f) => f.name)).toEqual(['meta.json', 'repo.bundle'])
    const clone = path.join(root, 'clone')
    git(root, ['clone', '-q', remote, clone])
    expect(git(clone, ['rev-parse', 'HEAD'])).toBe(base)
    git(clone, ['bundle', 'verify', path.join(out, 'repo.bundle')])
    git(clone, ['fetch', '-q', path.join(out, 'repo.bundle'), 'refs/heads/main:refs/heads/moved'])
    expect(git(clone, ['rev-parse', 'moved'])).toBe(head)
  })

  it('a repo with no remote at all gets a full bundle', async () => {
    const root = dir('noremote')
    const work = path.join(root, 'work')
    fs.mkdirSync(work)
    git(work, ['init', '-q'])
    write(path.join(work, 'x.txt'), 'x\n')
    git(work, ['add', '-A'])
    git(work, ['commit', '-q', '-m', 'only'])
    const r = await packer.pack({ cwd: work, outDir: path.join(root, 'out') })
    expect(r.meta).toMatchObject({ headOnRemote: false, remotes: [], upstream: null, bundle: {} })
    const clone = path.join(root, 'clone')
    git(root, ['clone', '-q', path.join(root, 'out', 'repo.bundle'), clone])
    expect(git(clone, ['rev-parse', 'HEAD'])).toBe(git(work, ['rev-parse', 'HEAD']))
  })

  it('a slow bundle (a long history on a busy machine) gets longer than one git call\'s deadline, still bounded', async () => {
    // 2026-11-12: right after the Mac woke, a move failed on "git bundle: timed out" at the 60 s
    // every git call gets. Here every git call gets 1.5 s and the bundle takes 3 s.
    const slow = createTransferPack({
      ...packerDeps,
      timeouts: { gitMs: 1_500 },
      spawn: ((cmd: string, args: string[], o: Record<string, unknown>) => (cmd === 'git' && args[0] === 'bundle'
        ? packerDeps.spawn('/bin/sh', ['-c', 'sleep 3; exec git "$@"', 'sh', ...args], o as never)
        : packerDeps.spawn(cmd, args, o as never))) as unknown as TransferPackDeps['spawn'],
    })
    const root = dir('slow-bundle')
    const work = path.join(root, 'work')
    fs.mkdirSync(work)
    git(work, ['init', '-q'])
    write(path.join(work, 'x.txt'), 'x\n')
    git(work, ['add', '-A'])
    git(work, ['commit', '-q', '-m', 'only'])
    const r = await slow.pack({ cwd: work, outDir: path.join(root, 'out') })
    expect(r.files.map((f) => f.name)).toContain('repo.bundle')
    // The bound: at most 8 minutes, under the server's 10 minute deadline for the whole pack.
    const src = fs.readFileSync(path.join(__dirname, '../../src/providers/transfer-pack-core.ts'), 'utf8')
    expect(src).toMatch(/var BUNDLE_MAX_MS = 8 \* 60000/)
    expect(fs.readFileSync(path.join(__dirname, '../../src/core/transfer/daemon-transfer-client.ts'), 'utf8')).toMatch(/const PACK_RPC_MS = 10 \* 60_000/)
  }, 30_000)

  it('a remote that is a folder on this host is no base: every commit rides, even those it has', async () => {
    const root = dir('folder-remote')
    const remote = path.join(root, 'remote.git')
    git(root, ['init', '-q', '--bare', remote])
    const work = path.join(root, 'work')
    git(root, ['clone', '-q', remote, work])
    write(path.join(work, 'x.txt'), 'x\n')
    git(work, ['add', '-A'])
    git(work, ['commit', '-q', '-m', 'pushed'])
    git(work, ['push', '-q', '-u', 'origin', 'main'])
    write(path.join(work, 'x.txt'), 'y\n')
    git(work, ['commit', '-q', '-am', 'local'])
    const r = await packer.pack({ cwd: work, outDir: path.join(root, 'out') })
    expect(r.meta).toMatchObject({ headOnRemote: false, bundle: {}, ahead: 2 })
    // The bundle alone rebuilds it: no prerequisite commit.
    const clone = path.join(root, 'clone')
    git(root, ['clone', '-q', path.join(root, 'out', 'repo.bundle'), clone])
    expect(git(clone, ['rev-parse', 'HEAD'])).toBe(git(work, ['rev-parse', 'HEAD']))
    // HEAD pushed to the folder remote is no exception: another host cannot fetch it from there.
    git(work, ['push', '-q', 'origin', 'main'])
    const r2 = await packer.pack({ cwd: work, outDir: path.join(root, 'out2') })
    expect(r2.meta).toMatchObject({ headOnRemote: false, bundle: {} })
  })

  it('a detached HEAD has no branch', async () => {
    const { root, work } = pushedRepo('detached')
    git(work, ['checkout', '-q', '--detach'])
    const r = await packer.pack({ cwd: work, outDir: path.join(root, 'out') })
    expect(r.meta.branch).toBeNull()
    expect(r.meta.headOnRemote).toBe(true)
  })

  it('a repo with no commit yet: no patch, no bundle, every file in untracked.tgz', async () => {
    const root = dir('nocommit')
    const work = path.join(root, 'work')
    fs.mkdirSync(work)
    git(work, ['init', '-q'])
    write(path.join(work, 'staged.txt'), 'staged\n')
    git(work, ['add', 'staged.txt'])
    write(path.join(work, 'loose.txt'), 'loose\n')
    write(path.join(work, '.gitignore'), 'skip.me\n')
    write(path.join(work, 'skip.me'), 'ignored\n')
    const out = path.join(root, 'out')
    const r = await packer.pack({ cwd: work, outDir: out })
    expect(r.meta).toMatchObject({ kind: 'git', noCommits: true, head: null, branch: 'main', bundle: null, dirty: true })
    expect(r.files.map((f) => f.name)).toEqual(['meta.json', 'untracked.tgz'])
    expect(tarList(path.join(out, 'untracked.tgz'))).toEqual(['.gitignore', 'loose.txt', 'staged.txt'])
  })

  it('untracked files over the cap are skipped and listed, not packed', async () => {
    const { root, work } = pushedRepo('overcap')
    write(path.join(work, 'big1.dat'), crypto.randomBytes(6000))
    write(path.join(work, 'big2.dat'), crypto.randomBytes(6000))
    const r = await packer.pack({ cwd: work, outDir: path.join(root, 'out'), maxUntrackedBytes: 10_000 })
    expect(r.files.map((f) => f.name)).toEqual(['meta.json'])
    expect(r.meta.untracked).toMatchObject({ count: 2, bytes: 12_000, skipped: ['big1.dat', 'big2.dat'], skippedCount: 2 })
    expect(r.meta.dirty).toBe(true)
  })

  it('refuses an outDir inside the workspace, and a stale output is cleared', async () => {
    const { root, work } = pushedRepo('inside')
    await expect(packer.pack({ cwd: work, outDir: path.join(work, 'out') })).rejects.toMatchObject({ code: 'bad_request' })
    const out = path.join(root, 'out')
    write(path.join(out, 'repo.bundle'), 'stale from an earlier pack')
    const r = await packer.pack({ cwd: work, outDir: out })
    expect(r.files.map((f) => f.name)).toEqual(['meta.json'])
    expect(fs.existsSync(path.join(out, 'repo.bundle'))).toBe(false)
  })

  it('packs only the named files of a folder that holds outDir, and still refuses it whole', async () => {
    const home = dir('home')
    const out = path.join(home, '.transfers', 'pack')
    write(path.join(home, 'notes/own.md'), 'own')
    write(path.join(home, '-odd name.md'), 'odd')
    write(path.join(home, 'notes/foreign.md'), 'foreign')
    fs.symlinkSync(path.join(home, 'notes/foreign.md'), path.join(home, 'link.md'))
    const r = await packer.pack({ cwd: home, outDir: out, asDir: true, paths: ['notes/own.md', '-odd name.md', 'notes', 'link.md', 'gone.md', '.transfers/pack/meta.json'] })
    expect(r.meta).toMatchObject({ kind: 'dir', root: home, own: ['notes/own.md', '-odd name.md'] })
    const names = execFileSync('tar', ['-tzf', path.join(out, 'workspace.tgz')]).toString('utf8').trim().split('\n').sort()
    expect(names).toEqual(['./-odd name.md', './notes/own.md'])
    const over = await packer.pack({ cwd: home, outDir: out, asDir: true, paths: ['notes/own.md'], maxTarBytes: 2 })
    expect(over.meta.tooLarge).toBe(true)
    expect(over.files.map((f) => f.name)).toEqual(['meta.json'])
    const probe = await packer.pack({ cwd: home, outDir: out, paths: [] })
    expect(probe.meta).toMatchObject({ kind: 'dir', root: home, relCwd: '', holdsTransfers: true })
    await expect(packer.pack({ cwd: home, outDir: out })).rejects.toMatchObject({ code: 'bad_request' })
    await expect(packer.pack({ cwd: home, outDir: out, asDir: true })).rejects.toMatchObject({ code: 'bad_request' })
  })

  it('refuses a cwd that is not a folder and a relative path', async () => {
    await expect(packer.pack({ cwd: path.join(tmp, 'nope'), outDir: path.join(tmp, 'o1') })).rejects.toMatchObject({ code: 'not_found' })
    await expect(packer.pack({ cwd: 'relative/dir', outDir: path.join(tmp, 'o2') })).rejects.toMatchObject({ code: 'bad_request' })
  })
})

describe('transfer.pack: a base the target holds (task-move-base-v1)', () => {
  /** A pushed repo two commits ahead of its remote; returns the commits. */
  function ahead(name: string) {
    const r = pushedRepo(name)
    const pushed = git(r.work, ['rev-parse', 'HEAD'])
    write(path.join(r.work, 'src/a.txt'), 'second\n')
    git(r.work, ['commit', '-q', '-am', 'second'])
    const second = git(r.work, ['rev-parse', 'HEAD'])
    write(path.join(r.work, 'src/a.txt'), 'third\n')
    git(r.work, ['commit', '-q', '-am', 'third'])
    return { ...r, pushed, second, head: git(r.work, ['rev-parse', 'HEAD']) }
  }
  const prereqs = (bundle: string) => fs.readFileSync(bundle).subarray(0, 600).toString('latin1').split('\n\n')[0]!
    .split('\n').filter((l) => l.startsWith('-')).map((l) => l.slice(1, 41))

  it('a commit the target holds that HEAD builds on is the base when fewer commits follow it', async () => {
    const a = ahead('have-near')
    const out = path.join(a.root, 'out')
    const r = await packer.pack({ cwd: a.work, outDir: out, haves: [a.pushed, a.second, 'f'.repeat(40)] })
    expect(r.meta).toMatchObject({ bundle: { base: a.second, from: 'target' }, ahead: 1 })
    expect(prereqs(path.join(out, 'repo.bundle'))).toEqual([a.second])
  })

  it('the remote stays the base when no commit the target holds is nearer', async () => {
    const a = ahead('have-far')
    const unrelated = dir('unrelated')
    git(unrelated, ['init', '-q'])
    git(unrelated, ['commit', '-q', '--allow-empty', '-m', 'elsewhere'])
    const r = await packer.pack({ cwd: a.work, outDir: path.join(a.root, 'out'), haves: [a.pushed, git(unrelated, ['rev-parse', 'HEAD'])] })
    expect(r.meta).toMatchObject({ bundle: { base: a.pushed }, ahead: 2 })
    expect((r.meta.bundle as { from?: string }).from).toBeUndefined()
  })

  it('a target that holds HEAD itself gets no bundle at all (git refuses an empty one)', async () => {
    const a = ahead('have-head')
    const r = await packer.pack({ cwd: a.work, outDir: path.join(a.root, 'out'), haves: [a.head] })
    expect(r.meta).toMatchObject({ bundle: { base: a.head, from: 'target' }, ahead: 0 })
    expect(r.files.map((f) => f.name)).toEqual(['meta.json'])
  })

  it('noBundle packs what the checkout is and never its commits', async () => {
    const a = ahead('no-bundle')
    const r = await packer.pack({ cwd: a.work, outDir: path.join(a.root, 'out'), noBundle: true })
    expect(r.meta).toMatchObject({ head: a.head, headOnRemote: false, bundle: null })
    expect(r.files.map((f) => f.name)).toEqual(['meta.json'])
  })

  it('transfer.recent names HEAD and first parents 1, 2, 4, 8 back; a missing or relative root names none', async () => {
    const root = dir('recent')
    git(root, ['init', '-q'])
    for (let i = 0; i < 10; i++) git(root, ['commit', '-q', '--allow-empty', '-m', 'c' + i])
    const all = git(root, ['rev-list', '--first-parent', 'HEAD']).split('\n')
    const r = await packer.recent({ roots: [root, path.join(tmp, 'gone'), 'relative/x'] })
    expect(r.roots).toEqual([
      { root, commits: [all[0], all[1], all[2], all[4], all[8]] },
      { root: path.join(tmp, 'gone'), commits: [] },
    ])
  })
  it('transfer.recent with contains says whether each root holds that commit', async () => {
    const a = ahead('recent-contains')
    const other = dir('recent-other')
    git(other, ['init', '-q'])
    git(other, ['commit', '-q', '--allow-empty', '-m', 'elsewhere'])
    const r = await packer.recent({ roots: [a.work, other, path.join(tmp, 'gone')], contains: a.pushed })
    expect(r.roots.map((x) => x.holds)).toEqual([true, false, false])
  })

  it('a probe (noFullBundle) of a repository no host can clone bundles only from a commit the target holds', async () => {
    const root = dir('probe-local')
    const work = path.join(root, 'work')
    fs.mkdirSync(work)
    git(work, ['init', '-q'])
    git(work, ['commit', '-q', '--allow-empty', '-m', 'one'])
    const one = git(work, ['rev-parse', 'HEAD'])
    git(work, ['commit', '-q', '--allow-empty', '-m', 'two'])
    const missed = await packer.pack({ cwd: work, outDir: path.join(root, 'out1'), noFullBundle: true, haves: ['e'.repeat(40)] })
    expect(missed.meta.bundle).toBeNull()
    expect(missed.files.map((f) => f.name)).toEqual(['meta.json'])
    const hit = await packer.pack({ cwd: work, outDir: path.join(root, 'out2'), noFullBundle: true, haves: [one] })
    expect(hit.meta).toMatchObject({ bundle: { base: one, from: 'target' }, ahead: 1 })
  })

  it('a shared checkout\'s pack (paths) says how far its own branch is past the default one', async () => {
    const a = ahead('branch-ahead')
    git(a.work, ['checkout', '-q', '-b', 'fix/it'])
    git(a.work, ['commit', '-q', '--allow-empty', '-m', 'mine 1'])
    git(a.work, ['commit', '-q', '--allow-empty', '-m', 'mine 2'])
    const r = await packer.pack({ cwd: a.work, outDir: path.join(a.root, 'out1'), paths: [], noBundle: true })
    expect(r.meta.branchAhead).toEqual({ of: 'main', ahead: 2 })
    // On the default branch, or a branch with nothing past it: none.
    git(a.work, ['checkout', '-q', 'main'])
    expect((await packer.pack({ cwd: a.work, outDir: path.join(a.root, 'out2'), paths: [], noBundle: true })).meta.branchAhead).toBeUndefined()
    git(a.work, ['checkout', '-q', '-b', 'fresh'])
    expect((await packer.pack({ cwd: a.work, outDir: path.join(a.root, 'out3'), paths: [], noBundle: true })).meta.branchAhead).toBeUndefined()
    // The remote's default branch name wins when it is known.
    git(a.work, ['checkout', '-q', 'fix/it'])
    git(a.work, ['branch', '-q', 'trunk', 'main'])
    git(a.work, ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/trunk'])
    expect((await packer.pack({ cwd: a.work, outDir: path.join(a.root, 'out4'), paths: [], noBundle: true })).meta.branchAhead).toEqual({ of: 'trunk', ahead: 2 })
  })
})

/**
 * "A remote has it" means the one remote the target clones (cloneUrlOf). Every other ref under
 * refs/remotes (a folder on this host, a second remote, one left by a remote that is gone) names
 * commits the target cannot get: counted as published, they stayed behind and the check out failed.
 */
describe('transfer.pack: only the remote the target clones counts as having a commit', () => {
  const URL = 'https://example.invalid/lantern.git'
  /** Refs that hold HEAD here although the cloned remote does not. */
  const elsewhere: Record<string, (work: string, root: string) => void> = {
    'a remote that is a folder on this host': (work) => {
      git(work, ['config', 'remote.trunk.url', work])
      git(work, ['config', 'remote.trunk.fetch', '+refs/remotes/trunk/*:refs/remotes/trunk/*'])
      git(work, ['update-ref', 'refs/remotes/trunk/main', 'HEAD'])
    },
    'a second remote with an address of its own, which the branch follows': (work) => {
      git(work, ['remote', 'add', 'fork', 'https://example.invalid/fork.git'])
      git(work, ['update-ref', 'refs/remotes/fork/main', 'HEAD'])
      git(work, ['branch', '-q', '--set-upstream-to=fork/main'])
    },
    'a pull request fetched beside the branches of the cloned remote': (work) => {
      git(work, ['config', '--add', 'remote.origin.fetch', '+refs/pull/*/head:refs/remotes/origin/pr/*'])
      git(work, ['update-ref', 'refs/remotes/origin/pr/7', 'HEAD'])
    },
    'a ref left by a remote that is gone': (work) => { git(work, ['update-ref', 'refs/remotes/gone/main', 'HEAD']) },
  }
  function landed(name: string, hold: (work: string, root: string) => void) {
    const r = pushedRepo(name)
    git(r.work, ['remote', 'set-url', 'origin', URL])
    const pushed = git(r.work, ['rev-parse', 'HEAD'])
    write(path.join(r.work, 'src/a.txt'), 'landed, not pushed\n')
    git(r.work, ['commit', '-q', '-am', 'landed'])
    hold(r.work, r.root)
    return { ...r, pushed, head: git(r.work, ['rev-parse', 'HEAD']) }
  }
  /** A host on which URL answers: the bare remote stands for it. */
  function reaching(r: { root: string; remote: string }) {
    const conf = path.join(r.root, 'reaching.gitconfig')
    fs.writeFileSync(conf, fs.readFileSync(gitconfig, 'utf8') + `[url "${r.remote}"]\n\tinsteadOf = ${URL}\n`)
    return createTransferPack({ ...packerDeps, env: { ...env, GIT_CONFIG_GLOBAL: conf } })
  }
  /** Set up as a move and a subagent's copy do: a clone of the address the pack names. */
  async function arrives(r: { root: string; remote: string }, from: string, head: string, source = packer) {
    const out = path.join(r.root, 'out')
    const { meta } = await source.pack({ cwd: from, outDir: out })
    const url = cloneUrlOf(meta as never)
    expect(url).toBe(URL)
    const target = reaching(r)
    const dest = path.join(r.root, 'target')
    await target.apply({ dest, bundleDir: out, url })
    expect(git(dest, ['rev-parse', 'HEAD'])).toBe(head)
    return meta
  }

  for (const [what, hold] of Object.entries(elsewhere)) {
    const slug = what.replace(/\W+/g, '-')
    it(`${what}: the commit rides and the target checks it out`, async () => {
      const r = landed('own-' + slug, hold)
      expect(await arrives(r, r.work, r.head)).toMatchObject({ headOnRemote: false, bundle: { base: r.pushed }, ahead: 1 })
    })

    it(`${what}: the same from a --shared clone of that checkout`, async () => {
      const r = landed('shared-' + slug, hold)
      const clone = path.join(r.root, 'clone')
      git(r.root, ['clone', '-q', '--shared', r.work, clone])
      expect(await arrives(r, clone, r.head)).toMatchObject({ headOnRemote: false, bundle: { base: r.pushed }, ahead: 1, upstreamUrl: URL })
    })

    it(`${what}: a look counts it as unpushed, and a shared checkout is offered at the commit the target can clone`, async () => {
      const r = landed('look-' + slug, hold)
      const look = await packer.pack({ cwd: r.work, outDir: path.join(r.root, 'look'), paths: ['src/a.txt'], noBundle: true })
      expect(look.meta).toMatchObject({ headOnRemote: false, unpushed: { all: 1, own: 1 } })
      const pub = await packer.pack({ cwd: r.work, outDir: path.join(r.root, 'pub'), paths: [], whole: true, published: true })
      expect(pub.meta).toMatchObject({ head: r.pushed, headOnRemote: true, unpublished: 1 })
    })
  }

  it('the cloned remote listed after a folder still counts, whatever it is called', async () => {
    const r = pushedRepo('second-listed')
    git(r.work, ['remote', 'rename', 'origin', 'hub'])
    git(r.work, ['remote', 'set-url', 'hub', URL])
    const conf = path.join(r.work, '.git/config')
    fs.writeFileSync(conf, `[remote "trunk"]\n\turl = ${r.work}\n` + fs.readFileSync(conf, 'utf8'))
    const { meta } = await packer.pack({ cwd: r.work, outDir: path.join(r.root, 'out') })
    expect(meta).toMatchObject({ headOnRemote: true, bundle: null, remotes: [{ name: 'trunk' }, { name: 'hub' }] })
  })

  for (const [what, hold] of Object.entries(elsewhere)) {
    it(`${what}: another branch held only there rides too`, async () => {
      const r = pushedRepo('side-' + what.replace(/\W+/g, '-'))
      const main = git(r.work, ['rev-parse', 'HEAD'])
      git(r.work, ['checkout', '-q', '-b', 'side'])
      git(r.work, ['commit', '-q', '--allow-empty', '-m', 'on the side'])
      hold(r.work, r.root)
      git(r.work, ['checkout', '-q', 'main'])
      const { meta } = await packer.pack({ cwd: r.work, outDir: path.join(r.root, 'out'), whole: true })
      expect(meta).toMatchObject({ head: main, headOnRemote: true, refs: { branches: [{ name: 'side' }] } })
    })
  }

  it('a branch of a plain clone rides although the checkout it came from has fetched since', async () => {
    const r = pushedRepo('fetched-since')
    git(r.work, ['remote', 'set-url', 'origin', URL])
    const clone = path.join(r.root, 'clone')
    git(r.root, ['clone', '-q', '--no-local', r.work, clone])
    git(clone, ['branch', '-q', 'theirs', 'origin/main'])
    git(clone, ['checkout', '-q', '-b', 'side'])
    git(clone, ['commit', '-q', '--allow-empty', '-m', 'on the side'])
    git(clone, ['checkout', '-q', 'main'])
    git(r.work, ['commit', '-q', '--allow-empty', '-m', 'newer'])
    git(r.work, ['update-ref', 'refs/remotes/origin/main', 'HEAD'])
    const { meta } = await packer.pack({ cwd: clone, outDir: path.join(r.root, 'out'), whole: true })
    expect(meta).toMatchObject({ headOnRemote: true, upstreamUrl: URL })
    expect(meta.refs?.branches.map((b) => b.name)).toEqual(['side'])
  })

  it('an address never fetched here gives way to one that was, and the pack names that one', async () => {
    const r = pushedRepo('never-fetched')
    git(r.work, ['remote', 'set-url', 'origin', URL])
    const conf = path.join(r.work, '.git/config')
    fs.writeFileSync(conf, '[remote "fork"]\n\turl = https://example.invalid/fork.git\n' + fs.readFileSync(conf, 'utf8'))
    const clone = path.join(r.root, 'clone')
    git(r.root, ['clone', '-q', '--shared', r.work, clone])
    for (const [i, cwd] of [r.work, clone].entries()) {
      const { meta } = await packer.pack({ cwd, outDir: path.join(r.root, 'out' + i) })
      expect(meta).toMatchObject({ headOnRemote: true, bundle: null, upstreamUrl: URL })
    }
    // With none fetched, the clone still names an address another host can reach.
    git(r.work, ['update-ref', '-d', 'refs/remotes/origin/main'])
    const { meta } = await packer.pack({ cwd: clone, outDir: path.join(r.root, 'none') })
    expect(meta).toMatchObject({ headOnRemote: false, bundle: {}, upstreamUrl: 'https://example.invalid/fork.git' })
  })

  it('a remote\'s branches are where its fetch line keeps them, and only branches count', async () => {
    const r = landed('refspec', (work) => {
      git(work, ['config', 'remote.origin.fetch', '+refs/heads/*:refs/remotes/up/*'])
      git(work, ['update-ref', 'refs/remotes/up/main', 'HEAD'])
    })
    expect((await packer.pack({ cwd: r.work, outDir: path.join(r.root, 'out') })).meta).toMatchObject({ headOnRemote: true, bundle: null })
    git(r.work, ['config', 'remote.origin.fetch', '+refs/remotes/up/*:refs/remotes/up/*'])
    expect((await packer.pack({ cwd: r.work, outDir: path.join(r.root, 'out2') })).meta).toMatchObject({ headOnRemote: false, bundle: {} })
  })

  it('a remote with hundreds of branches: only what is past all of them counts as unpushed', async () => {
    const r = pushedRepo('many-branches')
    const first = git(r.work, ['rev-parse', 'HEAD'])
    for (let i = 0; i < 5; i++) { write(path.join(r.work, 'src/a.txt'), `more ${i}\n`); git(r.work, ['commit', '-q', '-am', 'more']) }
    const tip = git(r.work, ['rev-parse', 'HEAD'])
    const sideTree = git(r.work, ['rev-parse', 'HEAD^{tree}'])
    const refs = Array.from({ length: 230 }, (_, i) => `create refs/remotes/origin/b${i} ${git(r.work, ['commit-tree', sideTree, '-p', first, '-m', 'b' + i])}\n`).join('')
    execFileSync('git', ['update-ref', '--stdin'], { cwd: r.work, env: gitEnv, input: refs + `create refs/remotes/origin/zzz ${tip}\n` })
    git(r.work, ['remote', 'set-url', 'origin', URL])
    git(r.work, ['push', '-q', r.remote, 'refs/remotes/origin/*:refs/heads/*'])
    const live = reaching(r)
    git(r.work, ['branch', '-q', '--unset-upstream'])
    write(path.join(r.work, 'src/a.txt'), 'mine\n')
    git(r.work, ['commit', '-q', '-am', 'mine'])
    const clone = path.join(r.root, 'clone')
    git(r.root, ['clone', '-q', '--shared', r.work, clone])
    for (const [i, cwd] of [r.work, clone].entries()) {
      const { meta } = await live.pack({ cwd, outDir: path.join(r.root, 'look' + i), paths: ['src/a.txt'], noBundle: true })
      expect(meta.unpushed).toEqual({ all: 1, own: 1 })
    }
  })

  /** A branch `side` pushed with one commit, tracked here, HEAD on it; then the remote changes. */
  function side(name: string, then: (r: { remote: string; work: string; pushed: string }) => void) {
    const r = pushedRepo('side-' + name)
    const pushed = git(r.work, ['rev-parse', 'HEAD'])
    git(r.work, ['checkout', '-q', '-b', 'side'])
    write(path.join(r.work, 'src/a.txt'), 'on the side\n')
    git(r.work, ['commit', '-q', '-am', 'on the side'])
    git(r.work, ['push', '-q', r.remote, 'side'])
    git(r.work, ['update-ref', 'refs/remotes/origin/side', 'HEAD'])
    git(r.work, ['branch', '-q', '--set-upstream-to=origin/side'])
    git(r.work, ['remote', 'set-url', 'origin', URL])
    then({ ...r, pushed })
    return { ...r, pushed, head: git(r.work, ['rev-parse', 'HEAD']) }
  }
  const gone: Record<string, (r: { remote: string; work: string; pushed: string }) => void> = {
    'deleted there': (r) => { git(r.remote, ['update-ref', '-d', 'refs/heads/side']) },
    'rewritten there': (r) => { git(r.remote, ['update-ref', 'refs/heads/side', r.pushed]) },
    'deleted there after its commit was squashed into main': (r) => {
      const squashed = git(r.remote, ['-c', 'user.name=a', '-c', 'user.email=a@example.com', 'commit-tree', 'side^{tree}', '-p', 'main', '-m', 'squashed'])
      git(r.remote, ['update-ref', 'refs/heads/main', squashed])
      git(r.remote, ['update-ref', '-d', 'refs/heads/side'])
    },
  }
  for (const [what, then] of Object.entries(gone)) {
    for (const [asks, answers] of [['answers', true], ['does not answer', false]] as const) {
      it(`a branch ${what}, still tracked here, publishes nothing (the remote ${asks})`, async () => {
        const slug = `${what.replace(/\W+/g, '-')}-${answers}`
        const r = side(slug, then)
        expect(await arrives(r, r.work, r.head, answers ? reaching(r) : packer)).toMatchObject({ headOnRemote: false, bundle: { base: r.pushed }, ahead: 1 })
        const s = side('shared-' + slug, then)
        const clone = path.join(s.root, 'clone')
        git(s.root, ['clone', '-q', '--shared', s.work, clone])
        expect(await arrives(s, clone, s.head, answers ? reaching(s) : packer)).toMatchObject({ headOnRemote: false, ahead: 1 })
      })
    }
  }

  it('a branch the remote still has carries nothing; a remote that does not answer makes it ride', async () => {
    const r = side('still-there', () => {})
    expect((await reaching(r).pack({ cwd: r.work, outDir: path.join(r.root, 'live') })).meta).toMatchObject({ headOnRemote: true, bundle: null })
    expect(await arrives(r, r.work, r.head)).toMatchObject({ headOnRemote: false, bundle: { base: r.pushed } })
  })

  it('a default branch that moved on past what is held here is still trusted; one set back is not', async () => {
    const r = pushedRepo('moved-on')
    const first = git(r.work, ['rev-parse', 'HEAD'])
    git(r.work, ['commit', '-q', '--allow-empty', '-m', 'second'])
    git(r.work, ['push', '-q', r.remote, 'main'])
    git(r.work, ['update-ref', 'refs/remotes/origin/main', 'HEAD'])
    git(r.work, ['remote', 'set-url', 'origin', URL])
    const newer = git(r.remote, ['-c', 'user.name=a', '-c', 'user.email=a@example.com', 'commit-tree', 'main^{tree}', '-p', 'main', '-m', 'newer'])
    git(r.remote, ['update-ref', 'refs/heads/main', newer])
    expect((await reaching(r).pack({ cwd: r.work, outDir: path.join(r.root, 'on') })).meta).toMatchObject({ headOnRemote: true, bundle: null })
    git(r.remote, ['update-ref', 'refs/heads/main', first])
    expect(await arrives(r, r.work, git(r.work, ['rev-parse', 'HEAD']), reaching(r))).toMatchObject({ headOnRemote: false, bundle: { base: first }, ahead: 1 })
  })

  it('a pushed branch the remote cannot vouch for: its commits ride, and a shared checkout is still offered at them', async () => {
    for (const [i, answers] of [true, false].entries()) {
      // With an answer: a teammate pushed on top, and nothing here knows that commit.
      const r = side('teammate-' + i, (x) => {
        const on = git(x.remote, ['-c', 'user.name=a', '-c', 'user.email=a@example.com', 'commit-tree', 'side^{tree}', '-p', 'side', '-m', 'on top'])
        git(x.remote, ['update-ref', 'refs/heads/side', on])
      })
      const source = answers ? reaching(r) : packer
      expect(await arrives(r, r.work, r.head, source)).toMatchObject({ headOnRemote: false, ahead: 1 })
      const pub = await source.pack({ cwd: r.work, outDir: path.join(r.root, 'pub'), paths: [], whole: true, published: true })
      expect(pub.meta).toMatchObject({ head: r.head, headOnRemote: true, unpublished: 0 })
    }
  })

  it('a partial clone is only read: no commit it lacks is downloaded to answer', async () => {
    const r = pushedRepo('partial')
    git(r.remote, ['config', 'uploadpack.allowFilter', 'true'])
    git(r.remote, ['config', 'uploadpack.allowAnySHA1InWant', 'true'])
    const work = path.join(r.root, 'partial')
    git(r.root, ['clone', '-q', '--filter=blob:none', 'file://' + r.remote, work])
    git(work, ['remote', 'set-url', 'origin', URL])
    for (let i = 0; i < 5; i++) git(r.remote, ['update-ref', 'refs/heads/b' + i, git(r.remote, ['-c', 'user.name=a', '-c', 'user.email=a@example.com', 'commit-tree', 'main^{tree}', '-p', 'main', '-m', 'b' + i])])
    git(r.remote, ['update-ref', 'refs/heads/main', 'refs/heads/b0'])
    const objects = () => git(work, ['count-objects', '-v'])
    const before = objects()
    expect((await reaching(r).pack({ cwd: work, outDir: path.join(r.root, 'out') })).meta).toMatchObject({ headOnRemote: true, bundle: null })
    expect(objects()).toBe(before)
  })

  it('a default branch of another name that moved on is trusted with no origin/HEAD here; a new address is asked again', async () => {
    const r = pushedRepo('develop')
    git(r.work, ['branch', '-q', '-m', 'main', 'develop'])
    git(r.work, ['push', '-q', r.remote, 'develop'])
    git(r.work, ['update-ref', '-d', 'refs/remotes/origin/main'])
    git(r.work, ['update-ref', 'refs/remotes/origin/develop', 'HEAD'])
    git(r.remote, ['update-ref', '-d', 'refs/heads/main'])
    git(r.remote, ['update-ref', 'refs/heads/develop', git(r.remote, ['-c', 'user.name=a', '-c', 'user.email=a@example.com', 'commit-tree', 'develop^{tree}', '-p', 'develop', '-m', 'newer'])])
    git(r.work, ['remote', 'set-url', 'origin', URL])
    const source = reaching(r)
    expect((await source.pack({ cwd: r.work, outDir: path.join(r.root, 'out') })).meta).toMatchObject({ headOnRemote: true, bundle: null })
    const empty = path.join(r.root, 'empty.git')
    git(r.root, ['init', '-q', '--bare', empty])
    git(r.work, ['remote', 'set-url', 'origin', 'ext::' + empty])
    fs.appendFileSync(path.join(r.root, 'reaching.gitconfig'), `[url "${empty}"]\n\tinsteadOf = ext::${empty}\n`)
    expect((await source.pack({ cwd: r.work, outDir: path.join(r.root, 'out2') })).meta).toMatchObject({ headOnRemote: false, bundle: {} })
  })

  it('a default branch rewritten there, unseen here: the target asks for the commit by its id', async () => {
    const r = pushedRepo('rewritten')
    git(r.work, ['remote', 'set-url', 'origin', URL])
    const head = git(r.work, ['rev-parse', 'HEAD'])
    const other = git(r.remote, ['-c', 'user.name=a', '-c', 'user.email=a@example.com', 'commit-tree', 'main^{tree}', '-m', 'another history'])
    git(r.remote, ['update-ref', 'refs/heads/main', other])
    git(r.remote, ['config', 'uploadpack.allowAnySHA1InWant', 'true'])
    await arrives(r, r.work, head, reaching(r))
  })

  it('the pack asks for every remote\'s refs in one place only: the branches of the checkout a clone was made from', () => {
    const src = ['transfer-pack-core.ts', 'transfer-refs-core.ts'].map((f) => fs.readFileSync(path.join(__dirname, '../../src/providers', f), 'utf8')).join('\n')
    // Another reader of them is how a commit no target can get counted as published.
    expect(src.match(/'--remotes'|'refs\/remotes'/g) ?? []).toEqual(["'--remotes'"])
    expect(src).toContain("o.ofCheckoutHere ? ['--not', '--remotes']")
  })
})

describe('transfer.pack: the bundle deadline (bundleMs)', () => {
  let clock = 1_000_000
  /** A packer whose git calls get 1 s and whose `git count-objects -v` prints `out` (null: the real one). */
  const withObjects = (out: string | null) => createTransferPack({
    ...packerDeps,
    now: () => clock,
    timeouts: { gitMs: 1_000 },
    spawn: ((cmd: string, args: string[], o: Record<string, unknown>) => (out !== null && cmd === 'git' && args[0] === 'count-objects'
      ? packerDeps.spawn('/bin/sh', ['-c', 'printf "%s" "$1"', 'sh', out], o as never)
      : packerDeps.spawn(cmd, args, o as never))) as unknown as TransferPackDeps['spawn'],
  })
  const repo = () => { const d = dir('objects'); git(d, ['init', '-q']); return d }

  it('normal output: a second per MB of loose and packed objects on top of one git call', async () => {
    expect(await withObjects('count: 10\nsize: 2048\nin-pack: 5\npacks: 1\nsize-pack: 10240\nprune-packable: 0\ngarbage: 0\nsize-garbage: 0\n').bundleMs(repo())).toBe(13_000)
  })

  it('empty output: the floor of three git calls', async () => {
    expect(await withObjects('').bundleMs(repo())).toBe(3_000)
  })

  it('huge output: capped at BUNDLE_MAX_MS (8 minutes)', async () => {
    expect(await withObjects('size-pack: 99999999\n').bundleMs(repo())).toBe(8 * 60_000)
  })

  it('a --shared clone counts the packs of its alternate (count-objects leaves them out)', async () => {
    const src = repo()
    write(path.join(src, 'big.bin'), crypto.randomBytes(6 * 1024 * 1024))
    git(src, ['add', '-A'])
    git(src, ['commit', '-q', '-m', 'big'])
    git(src, ['repack', '-q', '-a', '-d'])
    const clone = path.join(dir('shared-clone'), 'c')
    git(tmp, ['clone', '-q', '--shared', src, clone])
    expect(git(clone, ['count-objects', '-v'])).toMatch(/^alternate: /m)
    const ms = await withObjects(null).bundleMs(clone)
    expect(ms).toBeGreaterThanOrEqual(1_000 + 6_000)
    expect(ms).toBeLessThan(1_000 + 9_000) // wall-clock-ok: ms is the bundle budget bundleMs computes from object sizes, nothing is timed
  })

  it('the bundle gets only what is left of the pack\'s 9 minutes, never less than one git call', async () => {
    const p = withObjects('size-pack: 99999999\n')
    expect(await p.bundleMs(repo(), clock - 8.5 * 60_000)).toBe(30_000)
    expect(await p.bundleMs(repo(), clock - 9.5 * 60_000)).toBe(1_000)
    expect(await p.bundleMs(repo(), clock)).toBe(8 * 60_000)
  })
})

describe('transfer.pack: plain folders', () => {
  it('tars the folder without build output and dependency dirs', async () => {
    const root = dir('plain')
    const work = path.join(root, 'work')
    write(path.join(work, 'main.py'), 'print(1)\n')
    write(path.join(work, 'lib/util.py'), 'x = 1\n')
    write(path.join(work, 'node_modules/a/index.js'), 'dep\n')
    write(path.join(work, 'lib/node_modules/b.js'), 'nested dep\n')
    write(path.join(work, '.venv/bin/python'), 'venv\n')
    write(path.join(work, 'dist/out.js'), 'built\n')
    write(path.join(work, 'lib/__pycache__/util.pyc'), 'cache\n')
    write(path.join(work, 'target/debug/app'), 'rust\n')
    const out = path.join(root, 'out')
    const r = await packer.pack({ cwd: '~/' + path.relative(tmp, work), outDir: out })
    expect(r.meta).toMatchObject({ kind: 'dir', root: work, relCwd: '' })
    expect(r.meta.tooLarge).toBeUndefined()
    expect(r.files.map((f) => f.name)).toEqual(['meta.json', 'workspace.tgz'])
    expect(tarList(path.join(out, 'workspace.tgz'))).toEqual(['lib/util.py', 'main.py'])
    expect(r.meta.tarBytes).toBe(fs.statSync(path.join(out, 'workspace.tgz')).size)
  })

  it('a folder over maxTarBytes is cut, deleted and marked tooLarge', async () => {
    const root = dir('huge')
    const work = path.join(root, 'work')
    write(path.join(work, 'noise.bin'), crypto.randomBytes(400_000))
    const out = path.join(root, 'out')
    const r = await packer.pack({ cwd: work, outDir: out, maxTarBytes: 50_000 })
    expect(r.meta.tooLarge).toBe(true)
    expect(r.meta.tarBytes).toBeGreaterThan(50_000)
    expect(r.files.map((f) => f.name)).toEqual(['meta.json'])
    expect(fs.existsSync(path.join(out, 'workspace.tgz'))).toBe(false)
  })
})
