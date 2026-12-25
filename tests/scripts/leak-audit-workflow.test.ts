/**
 * .github/workflows/leak-audit.yml scans what Walnut publishes outside git
 * (scripts/leak-scan/README.md). Pins what a later edit could silently undo: a workflow
 * whose logs nobody scans (a new one, or a renamed one the trigger list still names by
 * its old name), a scan that prints the matched text into a public log, a scan without
 * the secret rules, and a site deploy that uploads without scanning.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { guardedPath } from '../setup/exec-guard-core.js'
import { spawnSync } from 'node:child_process'
import { parse as parseYaml } from 'yaml'

const REPO = path.join(import.meta.dirname, '..', '..')
const DIR = path.join(REPO, '.github', 'workflows')

interface Step { uses?: string; run?: string; if?: string; name?: string; env?: Record<string, string> }
interface Job { if?: string; 'runs-on'?: string; steps?: Step[] }
interface Workflow { name?: string; on?: Record<string, unknown>; jobs: Record<string, Job> }
const read = (file: string) => parseYaml(fs.readFileSync(path.join(DIR, file), 'utf8')) as Workflow
const audit = read('leak-audit.yml')

describe('leak-audit.yml', () => {
  it('scans the logs of every other workflow, by its current name', () => {
    const names = fs.readdirSync(DIR).filter((f) => f.endsWith('.yml') && f !== 'leak-audit.yml').map((f) => read(f).name)
    const listed = (audit.on!.workflow_run as { workflows: string[] }).workflows
    expect([...listed].sort()).toEqual([...names].sort())
  })

  it('runs on finished runs, releases, a daily schedule and by hand', () => {
    expect(Object.keys(audit.on!).sort()).toEqual(['release', 'schedule', 'workflow_dispatch', 'workflow_run'])
  })

  const steps = Object.entries(audit.jobs).flatMap(([job, j]) => (j.steps ?? []).map((s) => ({ job, ...s } as Step & { job: string; env?: Record<string, string>; 'continue-on-error'?: unknown })))
  const scanSteps = steps.filter((s) => (s.run ?? '').includes('leak-scan.mjs'))

  it('every scan reads the secret rules and redacts its output; text anyone writes gets a bare count', () => {
    const lines = scanSteps.flatMap((s) => (s.run ?? '').split('\n').filter((l) => l.includes('leak-scan.mjs')).map((l) => ({ job: s.job, l })))
    expect(lines.length).toBeGreaterThanOrEqual(6)
    for (const { job, l } of lines) {
      expect(l).toContain('--rules-env LEAK_SCAN_RULES')
      expect(l).toMatch(/--redact|--count-only/)
      if (job === 'run-logs' || l.includes('talk')) expect(l).toContain('--count-only')
      expect(l).not.toMatch(/\|\|\s*true/)
    }
    for (const s of scanSteps) expect(s['continue-on-error'], s.name).toBeUndefined()
  })

  it('hands the secret only to the scan steps', () => {
    expect(JSON.stringify((audit as unknown as { env?: unknown }).env ?? {})).not.toContain('LEAK_SCAN_RULES')
    for (const j of Object.values(audit.jobs)) expect(JSON.stringify((j as { env?: unknown }).env ?? {})).not.toContain('secrets.')
    for (const s of steps) {
      const usesSecret = JSON.stringify(s.env ?? {}).includes('secrets.LEAK_SCAN_RULES')
      const scans = (s.run ?? '').includes('leak-scan.mjs') || (s.run ?? '').includes('LEAK_SCAN_RULES')
      expect(usesSecret, s.name).toBe(scans)
    }
  })

  it('scans release assets after the release workflows, since their GITHUB_TOKEN publish starts no release event', () => {
    const cond = audit.jobs['release-assets']!.if ?? ''
    const names = fs.readdirSync(DIR).filter((f) => f.endsWith('.yml')).map((f) => read(f).name)
    for (const n of ['Release', 'Release archives', 'Mac app', 'Components', 'Speech runtime', 'Host network connector']) {
      expect(cond).toContain(`"${n}"`)
      expect(names).toContain(n)
    }
    expect(cond).toContain("github.event_name == 'schedule'")
    // Walnut's own dist in the runtime is scanned; only the packages it carries are left out
    const scan = audit.jobs['release-assets']!.steps!.find((s) => (s.run ?? '').includes('leak-scan.mjs'))!
    expect(scan.run).toContain('--skip-deps')
  })

  // 2026-11-16 (Leak audit runs 43888612916, 43913188949 and a third): the job ran on macOS only to
  // mount the Mac app's .dmg, and no macOS runner took it. It runs on Linux and unpacks the .dmg.
  it('scans release assets on Linux, with 7-Zip for the .dmg and GNU date for the window', () => {
    const job = audit.jobs['release-assets']!
    expect(job['runs-on']).toBe('ubuntu-latest')
    const runs = job.steps!.map((s) => s.run ?? '').join('\n')
    expect(runs).toContain('7zip')
    expect(runs).not.toMatch(/date [^\n]*-v-/)
    expect(runs).toContain("date -u -d '26 hours ago'")
  })

  // 2026-11-12 (Leak audit runs 43240007914 and three more): a fork's pull request runs
  // that started no job have no logs, GitHub answered 404, and the audit failed on them.
  describe('a watched run that started no job', () => {
    const fetch = audit.jobs['run-logs']!.steps!.find((s) => (s.run ?? '').includes('/logs"'))! as Step & { id?: string }
    const scan = audit.jobs['run-logs']!.steps!.find((s) => (s.run ?? '').includes('leak-scan.mjs'))!
    const runFetch = (jobs: number, extra: Record<string, string> = {}, ended = 'action_required') => {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'leak-fetch-'))
      const bin = path.join(tmp, 'bin'); fs.mkdirSync(bin)
      const calls = path.join(tmp, 'calls')
      // gh answers the job count and lists no artifact; curl records its URL and writes the file
      fs.writeFileSync(path.join(bin, 'gh'), `#!/bin/sh\necho "gh $*" >> "${calls}"\ncase "$*" in *"/jobs?"*) echo ${jobs} ;; *.conclusion) echo ${ended} ;; esac\n`, { mode: 0o755 })
      fs.writeFileSync(path.join(bin, 'curl'), `#!/bin/sh\necho "curl $*" >> "${calls}"\nwhile [ $# -gt 0 ]; do [ "$1" = -o ] && : > "$2"; shift; done\n`, { mode: 0o755 })
      fs.writeFileSync(path.join(bin, 'ls'), '#!/bin/sh\n', { mode: 0o755 })
      const out = path.join(tmp, 'output'); fs.writeFileSync(out, '')
      const r = spawnSync('bash', ['-e', '-c', fetch.run!], {
        cwd: REPO, encoding: 'utf8',
        env: { PATH: guardedPath([bin], '/usr/bin:/bin'), RUNNER_TEMP: tmp, GITHUB_OUTPUT: out, REPO: 'o/r', RUN_ID: '42', GH_TOKEN: 't', GH_RETRY_TRIES: '1', JOBS_WAIT_S: '0', ...extra },
      })
      const res = { status: r.status, stderr: r.stderr, output: fs.readFileSync(out, 'utf8'), calls: fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8') : '' }
      fs.rmSync(tmp, { recursive: true, force: true })
      return res
    }

    it('asks for no logs and skips the scan', () => {
      const r = runFetch(0)
      expect(r.status, r.stderr).toBe(0)
      expect(r.calls).not.toContain('curl')
      expect(r.output).toContain('nothing=true')
      expect(fetch.id).toBe('fetch')
      expect(scan.if).toBe("steps.fetch.outputs.nothing != 'true'")
    })

    it('any other run with no job listed is asked for again, and only one cancelled may have had none', () => {
      // The last is what gh prints for a 500 followed by the retry's answer.
      for (const ended of ['success', 'failure', 'null', '\'{"message":"x"}success\'']) {
        const r = runFetch(0, {}, ended)
        expect(r.status, ended).toBe(1)
        expect(r.output, ended).not.toContain('nothing')
        expect(r.calls.match(/\/jobs\?/g), ended).toHaveLength(6)
      }
      const cancelled = runFetch(0, {}, 'cancelled')
      expect(cancelled.output).toContain('nothing=true')
      expect(cancelled.calls.match(/\/jobs\?/g)).toHaveLength(6)
    })

    it('a run with jobs still downloads its logs and is scanned', () => {
      const r = runFetch(3)
      expect(r.status, r.stderr).toBe(0)
      expect(r.calls).toContain('/actions/runs/42/jobs?filter=all&per_page=1')
      expect(r.calls).toContain('/actions/runs/42/logs')
      expect(r.output).not.toContain('nothing')
    })

    // scripts/ci-start.mjs dispatches the audit of one attempt of a run it started, and may run a
    // leg of that run again right after: the audit reads that attempt, never the one going.
    it('a dispatched audit reads its attempt\'s own jobs and logs', () => {
      const r = runFetch(3, { RUN_ATTEMPT: '2' })
      expect(r.status, r.stderr).toBe(0)
      expect(r.calls).toContain('/actions/runs/42/attempts/2/jobs?per_page=1')
      expect(r.calls).toContain('/actions/runs/42/attempts/2/logs')
    })

    it('refuses a run id or attempt that is not a number, before any request', () => {
      for (const extra of [{ RUN_ID: '42; echo x' }, { RUN_ATTEMPT: '1 x' }]) {
        const r = runFetch(3, extra)
        expect(r.status, JSON.stringify(extra)).toBe(1)
        expect(r.calls).toBe('')
      }
    })
  })

  it('runs only in the upstream repository, where the secret exists', () => {
    for (const [name, job] of Object.entries(audit.jobs)) expect(job.if, name).toContain("github.repository == 'EvanZhang008/open-walnut'")
  })
})

describe('site-deploy.sh', () => {
  const script = fs.readFileSync(path.join(REPO, 'scripts', 'site-deploy.sh'), 'utf8')

  it('scans the archived site before the upload, and the upload is the scanned copy', () => {
    const scan = script.indexOf('leak-scan.mjs')
    const deploy = script.indexOf('pages deploy')
    expect(scan).toBeGreaterThan(-1)
    expect(deploy).toBeGreaterThan(scan)
    expect(script).toMatch(/git archive "\$sha" site \| tar -x -C "\$work"/)
    expect(script).toMatch(/cd "\$work" && npx -y wrangler@4 pages deploy site/)
  })

  it('refuses without rules, before it needs any credential', () => {
    const r = spawnSync('bash', [path.join(REPO, 'scripts', 'site-deploy.sh')], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH ?? '', HOME: '/nonexistent', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', WALNUT_LEAK_RULES: '' },
    })
    expect(r.status).toBe(1)
    expect(r.stderr).toMatch(/no leak-scan rules/)
  })
})
