/**
 * Every artifact a CI run uploads is public: anyone signed in to GitHub can
 * download it, and the leak audit (leak-audit.yml) scans each run's logs and
 * artifacts after it ends. A new artifact is a new thing to leak, so ci.yml may
 * upload only the ones named here, each small and of known content. 2026-10-31:
 * the iOS job's 130 MB result bundle (build logs, the runner's environment)
 * failed the audit on its first run.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { parse as parseYaml } from 'yaml'

const ROOT = path.resolve(__dirname, '../..')
type Step = { uses?: string; with?: { name?: string } }
const jobsOf = (file: string) => (parseYaml(fs.readFileSync(path.join(ROOT, '.github/workflows', file), 'utf8')) as { jobs: Record<string, { steps: Step[] }> }).jobs
/** CI's jobs, and the iOS app's, a run of its own on main. */
const doc = { jobs: { ...jobsOf('ci.yml'), ...jobsOf('ios-app.yml') } }

/** Artifact name (matrix part as written) -> what it holds. */
const VETTED: Record<string, string> = {
  'known-failures-e2e-${{ matrix.shard }}': 'the e2e shard\'s failing test names',
  'onboarding-start-log-${{ matrix.os }}': 'the fresh-machine server log',
  'remote-host-logs': 'the remote host leg\'s daemon and server logs',
  'rehearsal-logs-${{ matrix.os }}': 'the release rehearsal logs',
  'field-logs-${{ matrix.os }}-${{ matrix.leg }}': 'the field update logs of one leg',
  'live-logs-${{ matrix.os }}': 'the live update logs (isolated homes, a mock claude, test tasks only)',
  'archive-logs-${{ matrix.target }}': 'the archive build logs',
  'browser-report-${{ matrix.shard }}': 'the Playwright JSON report the browser baseline reads',
  'browser-spec-times': 'seconds per browser spec file, from those reports (scripts/browser-legs.mjs record)',
  // Never the result bundle: ios-native/tests/ui-failure-evidence.py copies out only PNG/JPEG
  // and screened plain text of the failed tests, 25 MB at most (tests/scripts/ci-ios.test.ts).
  'ios-ui-failure-evidence-${{ matrix.shard }}-attempt-${{ github.run_attempt }}': 'a failed iOS UI test\'s screenshots, element tree and step log, screened',
}

/**
 * ios-fleet.yml (an iOS fleet run on a GitHub macOS runner) uploads one artifact: what
 * ios-native/tests/fleet/screen-out.py copied out of the run's out/, screened (the summary, the
 * attached images and text, the screen recording of the test data), for 3 days at most. Never
 * the run's out/ itself, nor the result bundle.
 */
describe('the artifact ios-fleet.yml uploads', () => {
  type FleetStep = Step & { run?: string; if?: string; with?: { name?: string; path?: string; 'retention-days'?: number } }
  const fleet = parseYaml(fs.readFileSync(path.join(ROOT, '.github/workflows/ios-fleet.yml'), 'utf8')) as { jobs: Record<string, { steps: FleetStep[] }> }
  const steps = Object.values(fleet.jobs).flatMap((j) => j.steps ?? [])
  const uploads = steps.filter((s) => s.uses?.startsWith('actions/upload-artifact'))

  it('is the screened copy alone, kept 3 days at most, whatever the run did', () => {
    expect(uploads).toHaveLength(1)
    const up = uploads[0]!
    expect(up.with?.name).toBe('ios-fleet-out')
    expect(up.with?.path).toBe('${{ runner.temp }}/ios-fleet-out')
    expect(Number(up.with?.['retention-days'])).toBeLessThanOrEqual(3)
    expect(up.if).toBe('always()')
    // The step before it writes that directory, and only screen-out.py writes it.
    const screen = steps[steps.indexOf(up) - 1]!
    expect(screen.run).toMatch(/screen-out\.py "\$RUNNER_TEMP\/fleet\/out" "\$RUNNER_TEMP\/fleet-result\.json" "\$RUNNER_TEMP\/ios-fleet-out"$/)
    expect(screen.if).toBe('always()')
    expect(steps.filter((s) => (s.run ?? '').includes('ios-fleet-out'))).toEqual([screen])
  })
})

/**
 * ios-share-video.yml (the iOS share proof video, on a GitHub macOS runner) uploads one artifact:
 * the proof/ folder its record step fills with the screen recording and the share harness's record
 * of the shares it took (test data, no token), for 3 days at most. Never a build log or result bundle.
 */
describe('the artifact ios-share-video.yml uploads', () => {
  type ShareStep = Step & { run?: string; if?: string; with?: { name?: string; path?: string; 'retention-days'?: number } }
  const share = parseYaml(fs.readFileSync(path.join(ROOT, '.github/workflows/ios-share-video.yml'), 'utf8')) as { jobs: Record<string, { steps: ShareStep[] }> }
  const steps = Object.values(share.jobs).flatMap((j) => j.steps ?? [])
  const uploads = steps.filter((s) => s.uses?.startsWith('actions/upload-artifact'))

  it('is the recording and the harness record alone, kept 3 days at most', () => {
    expect(uploads).toHaveLength(1)
    const up = uploads[0]!
    expect(up.with?.path).toBe('${{ runner.temp }}/proof')
    expect(Number(up.with?.['retention-days'])).toBeLessThanOrEqual(3)
    // Only the record step writes proof/, and only the video and the harness's jsonl go in it.
    const writers = steps.filter((s) => (s.run ?? '').includes('/proof'))
    expect(writers).toHaveLength(1)
    const into = [...writers[0]!.run!.matchAll(/(?:"\$RUNNER_TEMP\/proof\/([^"]+)"|"\$RUNNER_TEMP\/proof\/")/g)].map((m) => m[1] ?? '(copy)')
    expect(into.sort()).toEqual(['(copy)', 'share.mp4'])
    expect(writers[0]!.run).toContain('cp "$OUT/share-server.jsonl" "$RUNNER_TEMP/proof/"')
  })
})

describe('the artifacts ci.yml uploads', () => {
  it('are only the vetted ones', () => {
    const uploaded = Object.entries(doc.jobs).flatMap(([job, j]) =>
      (j.steps ?? []).filter((s) => s.uses?.startsWith('actions/upload-artifact')).map((s) => `${job}: ${s.with?.name ?? '(no name)'}`))
    const unvetted = uploaded.filter((u) => !(u.split(': ')[1]! in VETTED))
    expect(unvetted, 'a new artifact is public: vet what it holds and add it here').toEqual([])
    expect(Object.keys(VETTED).filter((name) => !uploaded.some((u) => u.endsWith(`: ${name}`))), 'no longer uploaded: take it off').toEqual([])
  })
})

/**
 * Playwright empties its output directory when it starts, so steps that share one keep only the last
 * step's traces: 2026-12-22 (run 51084553621) replica-away-notes failed and its trace was gone.
 */
describe('nightly-extra-tests.yml keeps every failed step\'s traces', () => {
  it('each Playwright step of a job with several writes to its own directory of what is uploaded', () => {
    const nightly = parseYaml(fs.readFileSync(path.join(ROOT, '.github/workflows/nightly-extra-tests.yml'), 'utf8')) as { jobs: Record<string, { steps: Array<Step & { run?: string }> }> }
    let checked = 0
    for (const [name, job] of Object.entries(nightly.jobs)) {
      const runs = job.steps.flatMap((s) => (s.run ?? '').split('\n')).filter((l) => /\bplaywright test\b/.test(l))
      if (runs.length < 2) continue
      checked++
      const outs = runs.map((l) => l.match(/ --output=(\S+)/)?.[1] ?? `none: ${l.trim()}`)
      for (const o of outs) expect(o, name).toMatch(/^test-results\/[\w-]+$/)
      expect(new Set(outs).size, `${name}: two steps share a directory`).toBe(outs.length)
    }
    expect(checked).toBeGreaterThan(0)
  })
})
