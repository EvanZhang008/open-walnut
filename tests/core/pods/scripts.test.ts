/** The scripts a pod's working copy is made with, on real git repositories: the newest commits travel, a branch of its own wins, a copy already there stays. And what a pod's start runs of the user's crontab. */
import { execFile, execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { DAEMON_BOOT_SCRIPT_NAME } from '../../../src/providers/daemon-service-config.js'
import { PROBATION_SCRIPT_NAME } from '../../../src/providers/daemon-update-probation.js'
import { STANDIN_SCRIPT_NAME } from '../../../src/providers/daemon-update-standin.js'
import { DROP_PACK, linesOf, MAKE_COPY, PICK_BASE, SEED_HEAD, SETUP_DIR, SETUP_WAIT, START_SETUP, WHAT_RUNS } from '../../../src/core/pods/scripts.js'

let root: string
let src: string
let home: string
const ENV = { ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.com', GIT_CONFIG_GLOBAL: '/dev/null' }
const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-C', cwd, ...a], { encoding: 'utf8', env: ENV }).trim()
const sh = (script: string, args: string[], h = home) => execFileSync('/bin/sh', ['-c', script, 'sh', ...args], { encoding: 'utf8', env: { ...ENV, HOME: h } })
const commit = (cwd: string, name: string, when?: string) => {
  fs.writeFileSync(path.join(cwd, name), name)
  git(cwd, 'add', '.')
  execFileSync('git', ['-C', cwd, 'commit', '-q', '-m', name], { env: { ...ENV, ...(when ? { GIT_COMMITTER_DATE: when, GIT_AUTHOR_DATE: when } : {}) } })
  return git(cwd, 'rev-parse', 'HEAD')
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'pod-scripts-'))
  src = path.join(root, 'src'); home = path.join(root, 'home')
  fs.mkdirSync(home); fs.mkdirSync(src)
  execFileSync('git', ['init', '-q', '-b', 'main', src], { env: ENV })
  commit(src, 'one')
  // The image's checkout: a clone from before the newest commits.
  execFileSync('git', ['clone', '-q', `file://${src}`, path.join(home, 'repos', 'marina')], { env: ENV })
})

/** What a session is told to do before it runs anything; the setup's exit code. */
const setupEnd = (cwd: string) => { execFileSync('/bin/sh', ['-c', SETUP_WAIT], { cwd }); return fs.readFileSync(path.join(cwd, SETUP_DIR, 'ended'), 'utf8').trim() }

/** What makeCopy does over the links, on one machine. */
function copy(ref: string, from = src, setup = ''): Record<string, string> {
  const have = sh(SEED_HEAD, ['marina']).trim()
  const picked = linesOf(sh(PICK_BASE, [from, ref, have]))
  const task = path.join(home, 'tasks', 't1')
  let pack = ''
  if (picked.pack) { fs.mkdirSync(task, { recursive: true }); pack = path.join(task, 'base.pack'); fs.copyFileSync(picked.pack, pack); sh(DROP_PACK, [picked.pack]); expect(fs.existsSync(picked.pack)).toBe(false) }
  const made = linesOf(sh(MAKE_COPY, ['marina', 'https://git.example/marina', picked.sha, pack, task, 'walnut/t1']))
  if (setup) sh(START_SETUP, [made.cwd, setup])
  return { ...made, picked: picked.sha }
}

describe('a pod\'s working copy', () => {
  it('starts from the newest main, with commits the image does not have', () => {
    commit(src, 'two'); const newest = commit(src, 'three')
    const r = copy('main')
    expect(r.sha).toBe(newest)
    expect(fs.readFileSync(path.join(r.cwd, 'three'), 'utf8')).toBe('three')
    expect(git(r.cwd, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('walnut/t1')
    expect(git(r.cwd, 'config', 'walnut.base')).toBe(newest)
    expect(git(r.cwd, 'config', 'remote.origin.url')).toBe('https://git.example/marina')
    expect(git(src, 'for-each-ref', '--format=%(refname)')).toBe('refs/heads/main')
  })

  it('works from an image whose checkout has a cut history', () => {
    commit(src, 'two'); commit(src, 'three')
    fs.rmSync(path.join(home, 'repos'), { recursive: true })
    execFileSync('git', ['clone', '-q', '--depth', '1', `file://${src}`, path.join(home, 'repos', 'marina')], { env: ENV })
    const newest = commit(src, 'four')
    const r = copy('main')
    expect(r.sha).toBe(newest)
    expect(fs.readdirSync(r.cwd).sort()).toEqual(['.git', 'four', 'one', 'three', 'two'])
    expect(git(r.cwd, 'for-each-ref', 'refs/remotes')).toBe('')
  })

  it('with nothing newer sends no pack', () => {
    const r = copy('main')
    expect(r.sha).toBe(git(src, 'rev-parse', 'main'))
  })

  it('a folder on a branch with recent commits of its own keeps them; one left behind for weeks gives way to main', () => {
    const base = git(src, 'rev-parse', 'main')
    git(src, 'checkout', '-q', '-b', 'feature'); const own = commit(src, 'own')
    git(src, 'checkout', '-q', 'main'); const main = commit(src, 'later')
    git(src, 'checkout', '-q', 'feature')
    expect(copy('main').picked).toBe(own)
    git(src, 'checkout', '-q', '-B', 'stale', base); commit(src, 'old', '2020-01-01T00:00:00Z')
    expect(linesOf(sh(PICK_BASE, [src, 'main', base])).sha).toBe(main)
  })

  it('a copy that is there keeps the task\'s own work, and setup runs once', () => {
    const r = copy('main', src, 'echo run >> ../ran')
    expect(setupEnd(r.cwd)).toBe('0')
    fs.writeFileSync(path.join(r.cwd, 'one'), 'changed'); commit(src, 'newer')
    const again = copy('main', src, 'echo run >> ../ran')
    expect(again.sha).toBe(r.sha)
    expect(setupEnd(r.cwd)).toBe('0')
    expect(fs.readFileSync(path.join(r.cwd, 'one'), 'utf8')).toBe('changed')
    expect(fs.readFileSync(path.join(path.dirname(r.cwd), 'ran'), 'utf8')).toBe('run\n')
  })

  it('asked again while the first is still at work (its answer was lost with the link), it waits for that one', async () => {
    const task = path.join(home, 'tasks', 't2')
    const args = ['marina', 'https://git.example/marina', git(src, 'rev-parse', 'main'), '', task, 'walnut/t2']
    const one = () => new Promise<Record<string, string>>((ok, no) => execFile('/bin/sh', ['-c', MAKE_COPY, 'sh', ...args], { encoding: 'utf8', env: { ...ENV, HOME: home } }, (e, out) => (e ? no(e) : ok(linesOf(out)))))
    const all = await Promise.all([one(), one(), one()])
    expect(new Set(all.map((r) => r.sha)).size).toBe(1)
    expect(git(all[0].cwd, 'status', '--porcelain')).toBe('')
  })

  it('the copy is ready while its setup goes on, and with none there is nothing to wait for', () => {
    const r = copy('main', src, 'while [ ! -e ../go ]; do sleep 0.1; done')
    expect(fs.existsSync(path.join(r.cwd, SETUP_DIR, 'ended'))).toBe(false)
    fs.writeFileSync(path.join(r.cwd, '..', 'go'), '')
    expect(setupEnd(r.cwd)).toBe('0')
    fs.rmSync(path.join(r.cwd, SETUP_DIR), { recursive: true })
    execFileSync('/bin/sh', ['-c', SETUP_WAIT], { cwd: r.cwd, timeout: 900 })
  })

  it('a setup at work is not begun a second time, and one that was cut off runs again', () => {
    const slow = 'echo run >> ../ran; while [ ! -e ../go ]; do sleep 0.1; done'
    const r = copy('main', src, slow); const ran = path.join(r.cwd, '..', 'ran')
    copy('main', src, slow)
    fs.writeFileSync(path.join(r.cwd, '..', 'go'), '')
    expect(setupEnd(r.cwd)).toBe('0')
    expect(fs.readFileSync(ran, 'utf8')).toBe('run\n')
    fs.rmSync(path.join(r.cwd, SETUP_DIR, 'ended')) // As a machine that went under it leaves the folder.
    copy('main', src, slow)
    expect(setupEnd(r.cwd)).toBe('0')
    expect(fs.readFileSync(ran, 'utf8')).toBe('run\nrun\n')
  })

  it('a setup that fails says its code and leaves the copy usable', () => {
    const r = copy('main', src, 'echo no such package; exit 7')
    expect(setupEnd(r.cwd)).toBe('7')
    expect(fs.readFileSync(path.join(r.cwd, SETUP_DIR, 'log'), 'utf8')).toBe('no such package\n')
    expect(git(r.cwd, 'status', '--porcelain')).toBe('')
  })

  it('a pod commit the source does not know is said, never guessed', () => {
    const r = linesOf(sh(PICK_BASE, [src, 'main', 'a'.repeat(40)]))
    expect(r.unknown).toBe('a'.repeat(40))
    expect(r.pack).toBeUndefined()
  })

  it('a whole history is packed only where the disk has room for it, a shared checkout\'s borrowed objects counted; a few new commits always go', () => {
    const shared = path.join(root, 'shared')
    execFileSync('git', ['clone', '-q', '--shared', src, shared], { env: ENV })
    // What the disk says, in df's own columns: 100 GB, with so much free (KB).
    const bin = path.join(root, 'bin'); fs.mkdirSync(bin)
    const df = (free: number) => fs.writeFileSync(path.join(bin, 'df'), `#!/bin/sh\nprintf 'Filesystem 1024-blocks Used Available Capacity Mounted\\n/dev/x 104857600 1 ${free} 1%% /\\n'\n`, { mode: 0o755 })
    const pick = (from: string, have: string) => linesOf(execFileSync('/bin/sh', ['-c', PICK_BASE, 'sh', from, '', have], { encoding: 'utf8', env: { ...ENV, HOME: home, PATH: `${bin}:${process.env.PATH}` } }))
    const packs = () => fs.readdirSync(home).filter((n) => n.startsWith('.walnut-pod-pack.'))
    df(5_242_880) // Exactly what stays free: no room for one more byte.
    for (const from of [src, shared]) {
      const r = pick(from, '')
      expect(r.full, from).toMatch(/no room for a copy of the history/)
      expect(r.pack, from).toBeUndefined()
    }
    expect(packs()).toEqual([])
    const had = git(src, 'rev-parse', 'HEAD'); commit(src, 'next')
    expect(pick(src, had).pack).toMatch(/base\.pack$/)
    df(20_000_000)
    expect(pick(src, '').pack).toMatch(/base\.pack$/)
    expect(packs()).toHaveLength(2)
  })

  it('the history\'s size: loose files by a sample of their folders, a borrowed checkout\'s too, and one that cannot be read is no pack', () => {
    const shared = path.join(root, 'shared')
    execFileSync('git', ['clone', '-q', '--shared', src, shared], { env: ENV })
    const bin = path.join(root, 'bin'); fs.mkdirSync(bin)
    const program = (name: string, body: string) => fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 })
    const pick = (from: string) => spawnSync('/bin/sh', ['-c', PICK_BASE, 'sh', from, '', ''], { encoding: 'utf8', env: { ...ENV, HOME: home, PATH: `${bin}:${process.env.PATH}` } })
    // 100 GB with 8 MB past what stays free: room for this small history.
    program('df', `printf 'Filesystem 1024-blocks Used Available Capacity Mounted\\n/dev/x 104857600 1 ${5_242_880 + 8192} 1%% /\\n'`)
    for (const from of [src, shared]) expect(linesOf(pick(from).stdout).pack, from).toMatch(/base\.pack$/)
    // One loose megabyte in a folder of the sample stands for sixteen.
    const folder = path.join(src, '.git', 'objects', '07'); fs.mkdirSync(folder, { recursive: true })
    fs.writeFileSync(path.join(folder, 'a'.repeat(38)), Buffer.alloc(1024 * 1024, 1))
    for (const from of [src, shared]) expect(linesOf(pick(from).stdout).full, from).toMatch(/no room for a copy of the history \(1[6-9] MB\)/)
    program('du', 'exit 1')
    const blind = pick(src)
    expect(blind.status).not.toBe(0)
    expect(linesOf(blind.stdout).pack).toBeUndefined()
  })

  it('only its own pack folder is ever dropped', () => {
    const other = path.join(root, 'keep.pack'); fs.writeFileSync(other, 'x')
    sh(DROP_PACK, [other])
    expect(fs.existsSync(other)).toBe(true)
  })
})

describe('what runs in a pod', () => {
  /** The script's awk, on a process list made here. */
  const said = (rows: string[], ids = '', ages: Record<number, number | [number, number, string]> | null = null) => {
    const bin = path.join(root, 'bin'); fs.mkdirSync(bin, { recursive: true })
    fs.writeFileSync(path.join(root, 'ps.txt'), rows.join('\n') + '\n')
    fs.writeFileSync(path.join(root, 'ages.txt'), Object.entries(ages ?? {}).map(([pid, s]) => `${pid} ${Array.isArray(s) ? s.join(' ') : `${s} 1 ?`}\n`).join(''))
    fs.writeFileSync(path.join(bin, 'ps'), `#!/bin/sh\ncase "$*" in *etimes*) cat ${path.join(root, 'ages.txt')}; exit;; esac\ncat ${path.join(root, 'ps.txt')}\necho "$PPID 900 /bin/sh -c this script"\necho "900 91 /bin/sh -c IFS= read -r gate"\n`, { mode: 0o755 })
    return execFileSync('/bin/sh', ['-c', WHAT_RUNS], { encoding: 'utf8', env: { ...process.env, WALNUT_IDS: ids, ...(ages ? { WALNUT_YOUNGER: '3600' } : {}), PATH: `${bin}:${process.env.PATH}` } }).trim()
  }
  const OWN = [
    '25 24 /bin/sh -c /bin/sh \'/home/w/.local/share/open-walnut/daemon/daemon-boot.sh\' >/dev/null 2>&1 # open-walnut-daemon',
    '26 25 /bin/sh /home/w/.local/share/open-walnut/daemon/daemon-boot.sh', '27 26 sleep 1',
    '89 1 /home/w/.local/state/open-walnut/net/bin/walnut-net-0.4.3 run --config x',
    '90 1 /home/w/.local/share/coderelay/bin/coderelay serve', '91 1 /home/w/.local/share/open-walnut/daemon/versions/abc/daemon --service', '92 91 bash', '93 91 -bash', '94 91 /bin/bash -l',
  ]
  it('Walnut\'s own programs and idle shells are nothing', () => { expect(said(OWN)).toBe('') })
  it('nor is any script Walnut keeps in its install root, with what it starts', () => {
    for (const name of [DAEMON_BOOT_SCRIPT_NAME, PROBATION_SCRIPT_NAME, STANDIN_SCRIPT_NAME]) {
      expect(said([...OWN, `500 1 /bin/sh /home/w/.local/share/open-walnut/daemon/${name} /home/w/.cache/open-walnut 900 5 /tmp/u`, '501 500 sleep 5', '502 500 date +%s', `503 500 /bin/sh /home/w/.local/share/open-walnut/daemon/${name} /home/w/.cache/open-walnut 900 5 /tmp/u`, '504 503 cksum']), name).toBe('')
    }
    // A second set of services has an install root of its own.
    expect(said([...OWN, '505 1 /bin/sh /home/w/.open-walnut-host/walnuts/0123456789abcdef/daemon/daemon-boot.sh', '506 505 sleep 1', '507 505 date +%s'])).toBe('')
    // A folder of the task's with such a name is no install root, and ssh is no shell.
    expect(said([...OWN, '508 91 sh /home/w/.local/state/open-walnut/tasks/t1/open-walnut/daemon/e2e.sh', '509 508 node server.js'])).toMatch(/e2e[.]sh[^]*server[.]js|server[.]js[^]*e2e[.]sh/)
    expect(said([...OWN, '508 91 ssh /home/w/.local/share/open-walnut/daemon/a.sh'])).toContain('ssh')
    // A command that only names one is the task's, and so is what it starts.
    const reads = ['510 91 /bin/bash -c cat /home/w/.local/share/open-walnut/daemon/daemon-probation.sh && make all', '511 510 make all']
    expect(said([...OWN, ...reads])).toContain('make all')
    expect(said([...OWN, '520 91 bash /home/w/.local/state/open-walnut/tasks/t1/run.sh', '521 520 sleep 600'])).toContain('sleep 600')
  })
  it('asked for what is young, a program left running for long is left out with what it starts, and nothing else', () => {
    const server = ['600 91 bun /home/w/.local/state/open-walnut/tasks/t1/dist/server.js', '601 600 node worker.js']
    // Walnut's own server has run for days, and everything in the pod is under it.
    const days = { 91: 400_000, 26: 400_000, 90: 400_000 }
    expect(said([...OWN, ...server], '', { ...days, 600: 9_000, 601: 2 })).toBe('')
    expect(said([...OWN, ...server, '610 91 make all'], '', { ...days, 600: 9_000, 601: 2, 610: 30 })).toBe('make all')
    expect(said([...OWN, ...server], '', { ...days, 600: 3_599, 601: 3_000 }).split('\n').sort()).toEqual(['bun /home/w/.local/state/open-walnut/tasks/t1/dist/server.js', 'node worker.js'])
    expect(said([...OWN, ...server])).toContain('dist/server.js')
  })
  it('and a terminal, or a program that computes, is never left out', () => {
    const days = { 91: 400_000 }
    expect(said([...OWN, '620 91 tmux new-session -d', '621 620 bash', '622 621 vim a.txt', '623 621 make deploy'], '', { ...days, 620: 9_000, 621: [9_000, 1, 'pts/3'], 622: [9_000, 1, 'pts/3'], 623: [15, 1, 'pts/3'] }).split('\n').sort()).toEqual(['make deploy', 'vim a.txt'])
    expect(said([...OWN, '630 91 python train.py'], '', { ...days, 630: [9_000, 8_000, '?'] })).toBe('python train.py')
    // Under a wrapper that rests, too.
    expect(said([...OWN, '650 91 npm run train', '651 650 sh -c python train.py', '652 651 python train.py'], '', { ...days, 650: [9_000, 1, '?'], 651: [9_000, 0, '?'], 652: [9_000, 8_000, '?'] })).toBe('python train.py')
    // A loop that starts one short heavy step after the other: what they used is its own.
    expect(said([...OWN, '640 91 sh loop.sh', '641 640 python step.py'], '', { ...days, 640: [9_000, 8_000, '?'], 641: [5, 5, '?'] })).toContain('step.py')
  })
  it('a session and a command are seen, whatever Walnut paths their arguments name', () => {
    expect(said([...OWN, '200 91 /home/w/.local/share/claude/versions/2.1/claude -p --settings /home/w/.local/share/open-walnut/hooks.json'])).toContain('claude')
    expect(said([...OWN, '201 91 bash -c cd ~/open-walnut && bun run test'])).toContain('bun run test')
    expect(said([...OWN, '202 92 sleep 600'])).toContain('sleep 600')
    // Built by the task in its own folder, which is in one of Walnut's.
    expect(said([...OWN, '203 1 /home/w/.local/state/open-walnut/tasks/t1/marina/target/debug/server --port 1'])).toContain('debug/server')
    expect(said([...OWN, '204 91 claude -p'], '1')).toBe('204 91 claude -p')
    // Many open sessions hide nothing behind them.
    const claudes = Array.from({ length: 40 }, (_, i) => `${300 + i} 91 claude -p --session-id s${i}`)
    expect(said([...OWN, ...claudes, '400 91 make all'])).toContain('make all')
  })
})

describe('a pod\'s start', () => {
  /** What the entrypoint does with this crontab right after cron started. */
  const start = (lines: string[]) => {
    const entry = fs.readFileSync(new URL('../../../infra/kubernetes/entrypoint.sh', import.meta.url), 'utf8')
    const script = /as_user '(cd; tab=[^']*)' &/.exec(entry)![1]
    expect(entry.indexOf('cron -f &')).toBeLessThan(entry.indexOf(script))
    const bin = path.join(root, 'bin'); fs.mkdirSync(bin, { recursive: true })
    fs.writeFileSync(path.join(root, 'tab'), `${lines.join('\n')}\n`)
    fs.writeFileSync(path.join(bin, 'crontab'), `#!/bin/sh\ncat '${root}/tab'\n`, { mode: 0o755 })
    // What it starts keeps fd 3, the pipe this call reads to its end: it returns once all of that has ended.
    execFileSync('bash', ['-c', `exec 3>&1; ${script}`], { env: { ...ENV, HOME: home, USER: 'w', LOGNAME: 'w', PORT: '1', PATH: `${bin}:${process.env.PATH}` } })
  }
  const there = (f: string) => fs.existsSync(path.join(root, f))

  it('runs at once what cron keeps up every minute, as cron would, and no other line', () => {
    start([
      `@reboot touch ${root}/reboot`,
      `*/5 * * * * touch ${root}/five`,
      `0 3 * * * touch ${root}/nightly`,
      `# * * * * * touch ${root}/off`,
      `* * * * * date +%s > ${root}/percent`,
      `* * * * * echo "$PATH $PWD $PORT" > '${root}/as cron' && mv '${root}/as cron' '${root}/kept up' # a service`,
    ])
    expect(fs.readFileSync(path.join(root, 'kept up'), 'utf8').trim()).toBe(`/usr/bin:/bin ${fs.realpathSync(home)}`)
    expect(['reboot', 'five', 'nightly', 'off', 'percent'].filter(there)).toEqual([])
  })

  /** The entrypoint's join, with a stand-in for the join itself: each word of `ends` is how one try ends. */
  const join = (ends: string[]) => {
    const entry = fs.readFileSync(new URL('../../../infra/kubernetes/entrypoint.sh', import.meta.url), 'utf8')
    const loop = /    JOIN_OUT=[^]*?rm -f "\$JOIN_OUT"\n/.exec(entry)![0].replace('/run/', `${root}/`).replace(/sleep "\$pause"/, 'sleep 0')
    fs.writeFileSync(path.join(root, 'ends'), `${ends.join('\n')}\n`)
    const as = `as_user() { n=$(cat '${root}/n' 2>/dev/null || echo 0); n=$((n + 1)); echo $n > '${root}/n'; case "$(sed -n "$n"p '${root}/ends')" in in) return 0 ;; used) echo '  3/3  Join ... This invite is not valid any more (used)'; return 1 ;; *) echo 'null is not an object'; return 1 ;; esac; }`
    const said = execFileSync('bash', ['-c', `set -u; cmd=x; log() { echo "LOG $*"; }; ${as}\n${loop}`], { encoding: 'utf8', env: ENV })
    return { tries: Number(fs.readFileSync(path.join(root, 'n'), 'utf8')), last: said.trim().split('\n').filter((l) => l.startsWith('LOG')).pop() }
  }
  it('asks to join again when it got no answer, and is in once the companion is back', () => {
    expect(join(['down', 'down', 'in'])).toEqual({ tries: 3, last: 'LOG joined' })
  })
  it.each([['the invite is refused', ['used', 'in'], 1], ['nothing answers', ['down', 'down', 'down', 'in'], 3]])('gives the join up when %s', (_n, ends, tries) => {
    expect(join(ends)).toMatchObject({ tries, last: expect.stringContaining('the join failed') })
  })

  it('leaves a crontab with variables of its own to cron, which knows them', () => {
    start([`* * * * * touch ${root}/up`])
    expect(there('up')).toBe(true)
    fs.rmSync(path.join(root, 'up'))
    start(['PORT = 8081', `* * * * * touch ${root}/up`])
    expect(there('up')).toBe(false)
  })
})
