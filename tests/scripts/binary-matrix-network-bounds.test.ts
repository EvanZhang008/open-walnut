/**
 * Every network step of the binary matrix has an end of its own. 2026-11-11, Binary matrix run
 * 43036597217: a runner whose DNS failed sat 39 minutes, silent, in scripts/binary-old-kernel.sh's
 * qemu install until the job's 40 minutes ran out. So each apt-get the matrix runs is under a
 * timeout with apt's own timeouts, and each curl has a connect timeout, a total and a stall bound.
 * This fails on a new apt-get or curl in the matrix's workflow or its scripts without them.
 * Runs 43058047203 and 43060778879 (same day): the refresh failed on DNS, and the install then got
 * 404 for packages the runner's old lists named, so a failed install refreshes and tries again.
 * Run 44270499339 (2026-11-18): the timeout ended a try mid-unpack and the retries refused at once
 * on the interrupted dpkg, so each try first finishes it.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = path.resolve(__dirname, '../..')
const FILES = ['.github/workflows/binary-matrix.yml', 'scripts/binary-matrix.sh', 'scripts/binary-old-kernel.sh']
const lines = FILES.flatMap((f) => fs.readFileSync(path.join(ROOT, f), 'utf8').split('\n').map((l, i) => ({ at: `${f}:${i + 1}`, l })))
  .filter(({ l }) => !l.trim().startsWith('#'))

describe('binary matrix network steps', () => {
  it('names the scripts the workflow runs', () => {
    const wf = fs.readFileSync(path.join(ROOT, FILES[0]), 'utf8')
    for (const f of FILES.slice(1)) expect(wf).toContain(f)
  })

  it('every curl has a connect timeout, a total and a stall bound', () => {
    const curls = lines.filter(({ l }) => /\bcurl\s+-/.test(l))
    expect(curls.length).toBeGreaterThan(0)
    const bare = curls.filter(({ l }) => !/--max-time \d+/.test(l) || (!/--speed-limit \d+ --speed-time \d+/.test(l) && !/-fsS --retry \d+ --retry-all-errors --max-time 60\b/.test(l)))
    expect(bare.map(({ at, l }) => `${at}: ${l.trim()}`)).toEqual([])
  })

  it('every apt-get runs under a timeout with apt\'s own network timeouts', () => {
    const apts = lines.filter(({ l }) => /\bapt-get\s+\$?\w/.test(l) && !/need apt-get/.test(l) && !l.trim().startsWith('||'))
    expect(apts.length).toBeGreaterThan(0)
    const bare = apts.filter(({ l }) => !/timeout \d+/.test(l) || !l.includes('$apt_opts'))
    expect(bare.map(({ at, l }) => `${at}: ${l.trim()}`)).toEqual([])
    const src = fs.readFileSync(path.join(ROOT, 'scripts/binary-old-kernel.sh'), 'utf8')
    expect(src).toMatch(/apt_opts="-o Acquire::Retries=\d -o Acquire::http::Timeout=\d+ -o Acquire::https::Timeout=\d+ -o DPkg::Lock::Timeout=\d+"/)
  })

  it('a failed qemu install refreshes the lists and tries again, a bounded number of times', () => {
    const src = fs.readFileSync(path.join(ROOT, 'scripts/binary-old-kernel.sh'), 'utf8')
    // The loop's own closing line, at its indent: a `for ...; do ... done` inside it ends earlier.
    const start = src.indexOf('    while :; do')
    expect(start).toBeGreaterThan(0)
    const loop = src.slice(start, src.indexOf('\n    done\n', start))
    expect(loop).toMatch(/apt-get \$apt_opts \$apt_src update/)
    expect(loop).toMatch(/apt-get \$apt_opts \$apt_src install [^\n]*--no-install-recommends/)
    const refresh = loop.indexOf('$apt_src update')
    expect(refresh).toBeGreaterThan(0)
    expect(refresh).toBeLessThan(loop.indexOf('install -y'))
    // A try the timeout ended can leave dpkg interrupted, and every later apt-get refuses until
    // it is finished (run 44270499339): each try starts by finishing it.
    expect(loop).toMatch(/echo 'timeout \d+'\) dpkg --configure -a/)
    expect(loop.indexOf('dpkg --configure -a')).toBeLessThan(refresh)
    expect(loop).toMatch(/\[ "\$tries" -lt (\d) \] \|\| \{[^}]*exit 1; \}/)
    expect(loop).toMatch(/sleep \d+/)
    // the whole loop stays well inside the job's limit
    const n = Number(/\[ "\$tries" -lt (\d) \]/.exec(loop)![1])
    const per = [...loop.matchAll(/timeout (\d+)/g)].reduce((a, m) => a + Number(m[1]), 0) + Number(/sleep (\d+)/.exec(loop)![1])
    expect(n * per).toBeLessThanOrEqual(25 * 60)
  })
})
