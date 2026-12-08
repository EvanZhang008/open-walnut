/**
 * The old-kernel VM leg installs qemu with apt, and a runner's own Ubuntu mirror can stall for the
 * whole install loop: 2026-12-08, Release run 48101127926 attempt 2, every refresh ran past 90 s and
 * every install past 300 s, while the same runner fetched its artifacts from GitHub. So on Ubuntu
 * the second and third tries read other mirrors, from a source list and lists of their own (the
 * machine's apt setup is left as it is), and each failed try prints the end of apt's output.
 * These run scripts/binary-old-kernel.sh with fake sudo, apt-get and dpkg, and read what apt was asked.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { afterEach, describe, expect, it } from 'vitest'
import { guardedPath } from '../setup/exec-guard-core.js'

const SCRIPT = path.resolve(__dirname, '../../scripts/binary-old-kernel.sh')
const SYSTEM_TOOLS = ['sh', 'mktemp', 'mkdir', 'tail', 'cat', 'rm', 'dirname', 'basename', 'true', 'grep']

const dirs: string[] = []
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }) })

function which(tool: string): string {
  for (const d of ['/usr/bin', '/bin']) if (fs.existsSync(path.join(d, tool))) return path.join(d, tool)
  throw new Error(`no ${tool} in /usr/bin or /bin`)
}

interface Run { status: number | null; out: string; calls: string[]; sources: string[]; tmpLeft: string[] }

/** Runs the script on a fake machine whose apt answers only from `goodMirror` (or the default when 'default'). */
function run(opts: { id: string; arch: string; goodMirror: string | null }): Run {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'old-kernel-mirror-'))
  dirs.push(dir)
  const bin = path.join(dir, 'bin')
  const tmp = path.join(dir, 'tmp')
  fs.mkdirSync(bin)
  fs.mkdirSync(tmp)
  for (const t of SYSTEM_TOOLS) fs.symlinkSync(which(t), path.join(bin, t))
  const log = path.join(dir, 'apt-calls.log')
  const sources = path.join(dir, 'sources-seen.log')
  const tool = (name: string, body: string) => fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 })
  tool('sudo', '[ "$1" = -n ] && shift\nexec "$@"')
  tool('timeout', 'shift\nexec "$@"')
  tool('sleep', 'exit 0')
  tool('curl', 'exit 22')
  tool('dpkg', `[ "$1" = --print-architecture ] && echo ${opts.arch}\nexit 0`)
  // apt-get: logs its arguments; answers from the mirror its source list names, else from the default.
  tool('apt-get', [
    `echo "$*" >> '${log}'`,
    'src=',
    'for a in "$@"; do case "$a" in Dir::Etc::SourceList=*) src="${a#Dir::Etc::SourceList=}" ;; esac; done',
    'mirror=default',
    `if [ -n "$src" ]; then cat "$src" >> '${sources}'; mirror="$(grep -o 'http://[^ ]*' "$src" | head -n 1)"; fi`,
    `[ "$mirror" = '${opts.goodMirror ?? '-'}' ] && exit 0`,
    'echo "E: fake apt: $mirror did not answer"',
    'exit 100',
  ].join('\n'))
  fs.symlinkSync(which('head'), path.join(bin, 'head'))
  const osRelease = path.join(dir, 'os-release')
  fs.writeFileSync(osRelease, `ID=${opts.id}\nVERSION_CODENAME=noble\n`)
  const file = path.join(dir, 'walnut-linux-x64')
  fs.writeFileSync(file, '')
  const r = spawnSync('sh', [SCRIPT, file], {
    encoding: 'utf8',
    env: { PATH: guardedPath([bin], ''), HOME: dir, TMPDIR: tmp, WALNUT_OS_RELEASE: osRelease, WALNUT_VM_DIR: path.join(dir, 'vm') },
  })
  const read = (f: string) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean) : [])
  return { status: r.status, out: `${r.stdout}${r.stderr}`, calls: read(log), sources: read(sources), tmpLeft: fs.readdirSync(tmp).filter((f) => f.startsWith('walnut-apt.')) }
}

const installs = (r: Run) => r.calls.filter((c) => / install /.test(c))

describe('binary-old-kernel.sh qemu install', () => {
  it('the second try reads another Ubuntu mirror from a source list and lists of its own', () => {
    const r = run({ id: 'ubuntu', arch: 'amd64', goodMirror: 'http://archive.ubuntu.com/ubuntu' })
    expect(installs(r)).toHaveLength(2)
    const [first, second] = installs(r)
    expect(first).not.toMatch(/Dir::/)
    expect(second).toMatch(/Dir::Etc::SourceList=\S+walnut-apt\.\w+\/sources2\.list/)
    expect(second).toMatch(/Dir::Etc::SourceParts=\S+walnut-apt\.\w+\/parts/)
    expect(second).toMatch(/Dir::State::Lists=\S+walnut-apt\.\w+\/lists2/)
    expect(second).toContain('-o Acquire::Languages=none')
    expect(r.calls.every((c) => !c.includes('/etc/apt'))).toBe(true)
    expect(r.sources).toEqual(expect.arrayContaining([
      'deb [signed-by=/usr/share/keyrings/ubuntu-archive-keyring.gpg] http://archive.ubuntu.com/ubuntu noble main universe',
      'deb [signed-by=/usr/share/keyrings/ubuntu-archive-keyring.gpg] http://archive.ubuntu.com/ubuntu noble-updates main universe',
      'deb [signed-by=/usr/share/keyrings/ubuntu-archive-keyring.gpg] http://archive.ubuntu.com/ubuntu noble-security main universe',
    ]))
    // the failed first try printed the end of apt's own output
    expect(r.out).toContain('E: fake apt: default did not answer')
    expect(r.out).toContain('try 2 reads http://archive.ubuntu.com/ubuntu')
    expect(r.out).not.toContain('installing qemu failed 3 times')
    expect(r.tmpLeft).toEqual([])
  })

  it('three failed tries name every mirror they read, stop, and leave no temp files', () => {
    const r = run({ id: 'ubuntu', arch: 'amd64', goodMirror: null })
    expect(r.status).toBe(1)
    expect(installs(r)).toHaveLength(3)
    expect(installs(r)[2]).toMatch(/sources3\.list/)
    expect(r.sources).toContain('deb [signed-by=/usr/share/keyrings/ubuntu-archive-keyring.gpg] http://mirrors.edge.kernel.org/ubuntu noble main universe')
    expect(r.out).toContain('E: fake apt: http://archive.ubuntu.com/ubuntu did not answer')
    expect(r.out).toContain('E: fake apt: http://mirrors.edge.kernel.org/ubuntu did not answer')
    expect(r.out).toContain('installing qemu failed 3 times')
    expect(r.tmpLeft).toEqual([])
  })

  it.each([
    ['a Debian machine', 'debian', 'amd64'],
    ['an arm64 Ubuntu machine (its packages live on another archive)', 'ubuntu', 'arm64'],
  ])('%s keeps its own apt setup on every try', (_name, id, arch) => {
    const r = run({ id, arch, goodMirror: null })
    expect(installs(r)).toHaveLength(3)
    expect(r.calls.every((c) => !/Dir::/.test(c))).toBe(true)
    expect(r.tmpLeft).toEqual([])
  })

  it('the default mirror answering installs on the first try with the machine\'s own setup', () => {
    const r = run({ id: 'ubuntu', arch: 'amd64', goodMirror: 'default' })
    expect(installs(r)).toHaveLength(1)
    expect(installs(r)[0]).not.toMatch(/Dir::/)
    expect(r.out).not.toContain('E: fake apt')
  })
})
