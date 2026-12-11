import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

// 2026-10-29: Docker Hub answered two rows' image pulls with a 500, and `docker run`
// failed them before the file ran. The script pulls a missing image first, three tries.
const SCRIPT = path.resolve(__dirname, '../../scripts/binary-matrix.sh')
const dirs: string[] = []
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }) })

/** A docker stand-in: no image is local, a pull fails `failPulls` times (a pull from `goodMirror` always works), a run passes. */
function fakeDocker(failPulls: number, opts: { image?: string; goodMirror?: string } = {}) {
  const image = opts.image ?? 'ubuntu:24.04'
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'matrix-pull-'))
  dirs.push(dir)
  const calls = path.join(dir, 'calls.log')
  const count = path.join(dir, 'pulls')
  fs.writeFileSync(path.join(dir, 'docker'), `#!/bin/sh
echo "$*" >> "${calls}"
case "$1" in
  image) exit 1 ;;
  pull) ${opts.goodMirror ? `case "$3" in ${opts.goodMirror}/*) exit 0 ;; esac` : ''}
        n=$(cat "${count}" 2>/dev/null || echo 0); n=$((n + 1)); echo $n > "${count}"
        [ $n -gt ${failPulls} ] || { echo 'received unexpected HTTP status: 500 Internal Server Error' >&2; exit 1; } ;;
  tag) exit 0 ;;
  run) exit 0 ;;
esac
`, { mode: 0o755 })
  const bin = path.join(dir, 'walnut-linux-x64')
  fs.writeFileSync(bin, '#!/bin/sh\n', { mode: 0o755 })
  const run = () => spawnSync('sh', [SCRIPT, bin, image], {
    encoding: 'utf8',
    env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, BINARY_MATRIX_PULL_DELAY: '0', BINARY_MATRIX_MIRRORS: 'mirror-a.test/library mirror-b.test/library', BINARY_MATRIX_OWNER_MIRRORS: 'mirror-c.test' },
  })
  const lines = () => fs.readFileSync(calls, 'utf8').trim().split('\n')
  return { run, lines }
}

describe('binary matrix pulls an image again when the registry fails', () => {
  it('a pull that fails twice is tried a third time, and the row runs', () => {
    const d = fakeDocker(2)
    const r = d.run()
    expect(r.stdout, r.stderr).toContain('PASS ubuntu:24.04')
    expect(r.status).toBe(0)
    expect(d.lines().filter((l) => l.startsWith('pull')).length).toBe(3)
    expect(d.lines().some((l) => l.startsWith('run'))).toBe(true)
  })

  it('a registry and its mirrors that never answer fail the row by name, without running it', () => {
    const d = fakeDocker(99)
    const r = d.run()
    expect(r.status).toBe(1)
    expect(r.stdout).toContain('FAIL ubuntu:24.04 (could not pull the image: the registry, not Walnut)')
    // three tries on Docker Hub, then one on each mirror
    expect(d.lines().filter((l) => l.startsWith('pull'))).toEqual([
      'pull -q ubuntu:24.04', 'pull -q ubuntu:24.04', 'pull -q ubuntu:24.04',
      'pull -q mirror-a.test/library/ubuntu:24.04', 'pull -q mirror-b.test/library/ubuntu:24.04',
    ])
    expect(d.lines().some((l) => l.startsWith('run'))).toBe(false)
  })

  // 2026-12-11, Release run 48864341759: Docker Hub answered 500, then timed out, on every
  // try of ubuntu:20.04 and fedora:latest.
  it('Docker Hub failing every try, an official image comes from a mirror under its own name, and the row runs', () => {
    const d = fakeDocker(99, { image: 'fedora:latest', goodMirror: 'mirror-b.test/library' })
    const r = d.run()
    expect(r.stdout, r.stderr).toContain('PASS fedora:latest')
    expect(r.status).toBe(0)
    expect(r.stderr).toContain('pulled fedora:latest from mirror-b.test/library')
    expect(d.lines()).toContain('tag mirror-b.test/library/fedora:latest fedora:latest')
    const run = d.lines().find((l) => l.startsWith('run'))!
    expect(run.split(' ')).toContain('fedora:latest')
  })

  it('an image with an owner in its name is asked only of the mirror of every repository', () => {
    const d = fakeDocker(99, { image: 'opensuse/leap:15.2', goodMirror: 'mirror-c.test' })
    const r = d.run()
    expect(r.stdout, r.stderr).toContain('PASS opensuse/leap:15.2')
    expect(d.lines().filter((l) => l.startsWith('pull')).slice(3)).toEqual(['pull -q mirror-c.test/opensuse/leap:15.2'])
    expect(d.lines()).toContain('tag mirror-c.test/opensuse/leap:15.2 opensuse/leap:15.2')
  })

  it('a pinned digest is never asked of a mirror, whose copy could not carry its name', () => {
    const d = fakeDocker(99, { image: 'ubuntu@sha256:0123', goodMirror: 'mirror-a.test/library' })
    const r = d.run()
    expect(r.status).toBe(1)
    expect(d.lines().filter((l) => l.startsWith('pull')).length).toBe(3)
  })
})
