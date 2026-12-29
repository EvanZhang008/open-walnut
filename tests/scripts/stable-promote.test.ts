/**
 * scripts/stable-promote.mjs: which soaked nightly the hourly check promotes, about twice a day, as
 * which version, with which notes, and how main's CHANGELOG is rolled afterwards.
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { MIN_GAP_HOURS, SOAK_HOURS, allowedScripts, bumpFor, generatedNotes, holdReason, planRelease, promoteInFlight, rollReleased, soakedNightly } from '../../scripts/stable-promote.mjs'
import { RELEASE_BODY_LIMIT, fitReleaseBody, releaseNotes } from '../../scripts/release-notes.mjs'
import { managerArgv } from '../../src/core/self-update/install-kind.js'

const HOUR = 3_600_000
const NOW = new Date('2026-10-06T16:47:00Z')
const ago = (hours: number) => new Date(NOW.getTime() - hours * HOUR).toISOString()

/** A registry document: [version, gitHead or null, hours since publish]. */
function packument(latest: string | null, versions: Array<[string, string | null, number]>) {
  return {
    'dist-tags': latest ? { latest } : {},
    versions: Object.fromEntries(versions.map(([v, head]) => [v, head ? { gitHead: head } : {}])),
    time: Object.fromEntries(versions.map(([v, , h]) => [v, ago(h)])),
  }
}

const REGISTRY = packument('0.6.0', [
  ['0.6.0', 'stable0', 200],
  ['0.6.1-nightly.20261003.7', 'old', 85],
  ['0.6.1-nightly.20261004.8', 'cand', 59],
  ['0.6.1-nightly.20261004.9', null, 50],
  ['0.6.1-nightly.20261005.10', 'fresh', 11],
])

const CHANGELOG_AT_CANDIDATE = '# Changelog\n\n## [Unreleased]\n\n### Fixed\n\n- A published build no longer calls itself dirty.\n\n## [0.6.0] - 2026-10-01\n\n- Old.\n'
const EMPTY_UNRELEASED = '# Changelog\n\n## [Unreleased]\n\n## [0.6.0] - 2026-10-01\n\n- Old.\n'

function deps(over: Partial<Parameters<typeof planRelease>[0]> = {}) {
  return {
    packument: REGISTRY,
    now: NOW,
    lastStableSha: 'stable0',
    isAncestor: () => true,
    commitsSince: () => ['fix(release): published builds are no longer stamped dirty', 'docs: a note'],
    changelogAt: () => EMPTY_UNRELEASED,
    ciVerdict: () => 'green',
    ...over,
  }
}

describe('soakedNightly', () => {
  it('is the newest nightly out at least the soak time that names its commit', () => {
    // 20261004.9 is newer and soaked but has no gitHead; 20261005.10 is too fresh.
    expect(soakedNightly(REGISTRY, NOW)).toEqual({ version: '0.6.1-nightly.20261004.8', sha: 'cand', publishedAt: ago(59) })
    expect(soakedNightly(REGISTRY, NOW, 10)?.sha).toBe('fresh')
    expect(soakedNightly(REGISTRY, NOW, 100)).toBeNull()
    // The default soak is 12 hours (2026-12-02; a day until then).
    expect(SOAK_HOURS).toBe(12)
    expect(soakedNightly(packument('0.6.0', [['0.6.1-nightly.20261005.11', 'half', 12.5]]), NOW)?.sha).toBe('half')
    expect(soakedNightly(packument('0.6.0', [['0.6.1-nightly.20261005.12', 'young', 11.5]]), NOW)).toBeNull()
    // A stable release is never a candidate, however old.
    expect(soakedNightly(packument('0.6.0', [['0.6.0', 'stable0', 500]]), NOW)).toBeNull()
  })
})

describe('bumpFor', () => {
  it('before 1.0, a breaking change is the next minor and any feat, fix or perf the next patch', () => {
    expect(bumpFor(['docs: x', 'feat(tasks): y', 'fix: z'], '0.6.0')).toBe('patch')
    expect(bumpFor(['feat: a'], '0.6.0')).toBe('patch')
    expect(bumpFor(['fix(sessions): y', 'test: z'], '0.6.0')).toBe('patch')
    expect(bumpFor(['perf: faster'], '0.6.0')).toBe('patch')
    expect(bumpFor(['feat!: breaking'], '0.6.0')).toBe('minor')
    expect(bumpFor(['refactor(api)!: drop v0 routes'], '0.6.0')).toBe('minor')
    expect(bumpFor([{ subject: 'feat: x', body: 'Why.\n\nBREAKING CHANGE: the old flag is gone' }], '0.6.0')).toBe('minor')
    expect(bumpFor([{ subject: 'chore: x', body: 'BREAKING-CHANGE: y' }], '0.6.0')).toBe('minor')
    // "breaking" in prose is not a footer.
    expect(bumpFor([{ subject: 'fix: x', body: 'not a BREAKING CHANGE: really' }], '0.6.0')).toBe('patch')
  })

  it('from 1.0, breaking is major, feat minor, fix or perf patch', () => {
    expect(bumpFor(['feat!: x'], '1.2.3')).toBe('major')
    expect(bumpFor(['feat: x', 'fix: y'], '1.2.3')).toBe('minor')
    expect(bumpFor(['fix: y'], '1.2.3')).toBe('patch')
  })

  it('commits a user never sees release nothing', () => {
    expect(bumpFor(['docs: x', 'test(a): b', 'chore: c', 'ci: d', 'release: 0.6.0', 'Merge branch x'], '0.6.0')).toBeNull()
    expect(bumpFor([], '0.6.0')).toBeNull()
  })
})

describe('generatedNotes', () => {
  it('lists feat subjects as Added and fix/perf as Fixed, without type or scope', () => {
    expect(generatedNotes(['feat(tasks): the Leader pill counts open subtasks', 'fix: a crash', 'docs: no', 'perf(search): faster'])).toBe(
      '### Added\n\n- The Leader pill counts open subtasks\n\n### Fixed\n\n- A crash\n- Faster',
    )
    expect(generatedNotes(['fix: only', 'fix: `npm ci` keeps the lockfile'])).toBe('### Fixed\n\n- Only\n- `npm ci` keeps the lockfile')
    expect(generatedNotes(['docs: none'])).toBe('')
  })
})

describe('planRelease', () => {
  it('never ships a commit again under the next version after a stable was cut from it', () => {
    const written = EMPTY_UNRELEASED.replace('## [Unreleased]\n', '## [Unreleased]\n\n### Fixed\n\n- A fault.\n')
    const again = planRelease(deps({ commitsSince: () => [], changelogAt: () => written }))
    expect(again).toMatchObject({ publish: false, reason: expect.stringContaining('holds nothing') })
  })

  it('releases nothing before STABLE_HOLD_UNTIL and promotes as usual from that moment on', () => {
    const ciVerdict = vi.fn(() => 'green')
    const before = new Date(NOW.getTime() + 60_000).toISOString()
    const held = planRelease(deps({ holdUntil: before, ciVerdict }))
    expect(held).toEqual({ publish: false, reason: `automatic stable releases are held until ${before} (STABLE_HOLD_UNTIL)` })
    expect(ciVerdict).not.toHaveBeenCalled()
    expect(planRelease(deps({ holdUntil: NOW.toISOString() })).publish).toBe(true)
    expect(planRelease(deps({ holdUntil: null })).publish).toBe(true)
  })

  it('a hold that is not a time holds, and says why', () => {
    expect(holdReason('next friday', NOW)).toMatch(/^STABLE_HOLD_UNTIL is "next friday", not a time/)
    expect(planRelease(deps({ holdUntil: 'next friday' })).publish).toBe(false)
    expect(holdReason('', NOW)).toBeNull()
  })

  it('promotes the soaked nightly as a patch for fixes, with notes from the commits when nobody wrote any', () => {
    const ciVerdict = vi.fn(() => 'green')
    const commitsSince = vi.fn(() => ['fix(release): published builds are no longer stamped dirty', 'docs: a note'])
    const plan = planRelease(deps({ ciVerdict, commitsSince }))
    expect(plan).toEqual({
      publish: true, sha: 'cand', version: '0.6.1', bump: 'patch', from: '0.6.0', nightly: '0.6.1-nightly.20261004.8',
      notes: '### Fixed\n\n- Published builds are no longer stamped dirty', written: false,
    })
    expect(commitsSince).toHaveBeenCalledWith('stable0', 'cand')
    expect(ciVerdict).toHaveBeenCalledWith('cand')
  })

  it('a feat is the next patch before 1.0, and a written Unreleased section is the notes', () => {
    const plan = planRelease(deps({ commitsSince: () => ['feat: a thing', 'fix: b'], changelogAt: () => CHANGELOG_AT_CANDIDATE }))
    expect(plan).toMatchObject({ publish: true, version: '0.6.1', bump: 'patch', written: true, notes: '### Fixed\n\n- A published build no longer calls itself dirty.' })
  })

  it('a breaking change is the next minor before 1.0', () => {
    const plan = planRelease(deps({ commitsSince: () => [{ subject: 'feat(config)!: rename the data dir', body: '' }] }))
    expect(plan).toMatchObject({ publish: true, version: '0.7.0', bump: 'minor', notes: '### Added\n\n- Rename the data dir' })
  })

  it('a written entry alone is enough for a patch', () => {
    const plan = planRelease(deps({ commitsSince: () => ['docs: x', 'test: y'], changelogAt: () => CHANGELOG_AT_CANDIDATE }))
    expect(plan).toMatchObject({ publish: true, version: '0.6.1', bump: 'patch', written: true })
  })

  it('reads the changelog at the candidate, not at main', () => {
    const changelogAt = vi.fn(() => EMPTY_UNRELEASED)
    planRelease(deps({ changelogAt }))
    expect(changelogAt).toHaveBeenCalledWith('cand')
  })

  it('skips, saying why, whenever there is nothing safe or new to release', () => {
    const ciVerdict = vi.fn(() => 'green')
    const skip = (over: Partial<Parameters<typeof planRelease>[0]>) => {
      const plan = planRelease(deps({ ciVerdict, ...over }))
      expect(plan.publish).toBe(false)
      return (plan as { reason: string }).reason
    }
    expect(skip({ packument: { ...REGISTRY, 'dist-tags': {} } })).toContain('no latest release')
    expect(skip({ soakHours: 100 })).toContain('no nightly has been out 100h')
    expect(skip({ lastStableSha: null })).toContain('cannot find the commit of 0.6.0')
    expect(skip({ lastStableSha: 'cand' })).toContain('is the code 0.6.0 already ships')
    expect(skip({ isAncestor: () => false })).toContain('does not descend from 0.6.0')
    expect(skip({ commitsSince: () => ['docs: x', 'test: y'] })).toContain('nothing a user would notice since 0.6.0 (2 commits)')
    // CI is asked last, and only when there is something to release.
    expect(ciVerdict).not.toHaveBeenCalled()
    expect(skip({ ciVerdict: () => 'red' })).toBe('CI on cand is red')
    expect(skip({ ciVerdict: () => 'none' })).toBe('CI on cand is none')
  })

  it('about two stables a day: the hourly check waits 11h after the last one, a run by hand does not', () => {
    expect(MIN_GAP_HOURS).toBe(11)
    const fresh = packument('0.6.0', [['0.6.0', 'stable0', 10], ['0.6.1-nightly.20261004.8', 'cand', 59]])
    const plan = planRelease(deps({ packument: fresh }))
    expect(plan).toMatchObject({ publish: false, reason: '0.6.0 came out 10h ago; the next stable waits 11h' })
    expect(planRelease(deps({ packument: fresh, minGapHours: 0 }))).toMatchObject({ publish: true, sha: 'cand' })
    const halfDayOld = packument('0.6.0', [['0.6.0', 'stable0', 11.5], ['0.6.1-nightly.20261004.8', 'cand', 59]])
    expect(planRelease(deps({ packument: halfDayOld }))).toMatchObject({ publish: true, sha: 'cand' })
  })
})

const MAIN_CHANGELOG = `# Changelog

Intro.

## [Unreleased]

### Added

- Written after the candidate: stays.

### Fixed

- A published build no longer calls itself dirty.
  It used to say +dirty.
- Also after the candidate.

### Changed

- Shipped change.

## [0.6.0] - 2026-10-01

- Old.
`

describe('rollReleased', () => {
  const notes = '### Fixed\n\n- A published build no longer calls itself dirty.\n  It used to say +dirty.\n\n### Changed\n\n- Shipped change.\n'

  it('moves exactly the released entries under the version and keeps the ones written since', () => {
    const out = rollReleased(MAIN_CHANGELOG, notes, '0.6.1', '2026-10-06')
    expect(out).toBe(`# Changelog

Intro.

## [Unreleased]

### Added

- Written after the candidate: stays.

### Fixed

- Also after the candidate.

## [0.6.1] - 2026-10-06

### Fixed

- A published build no longer calls itself dirty.
  It used to say +dirty.

### Changed

- Shipped change.

## [0.6.0] - 2026-10-01

- Old.
`)
    expect(releaseNotes(out, '0.6.1')).toBe(notes.trim())
    expect(releaseNotes(out, '0.6.0')).toBe('- Old.')
  })

  it('leaves an empty Unreleased when everything shipped', () => {
    const out = rollReleased('# Changelog\n\n## [Unreleased]\n\n### Fixed\n\n- One.\n\n## [0.6.0] - x\n\n- Old.\n', '### Fixed\n\n- One.', '0.6.1', '2026-10-06')
    expect(out).toBe('# Changelog\n\n## [Unreleased]\n\n## [0.6.1] - 2026-10-06\n\n### Fixed\n\n- One.\n\n## [0.6.0] - x\n\n- Old.\n')
  })

  it('notes made from commit subjects leave Unreleased as it was', () => {
    const out = rollReleased(MAIN_CHANGELOG, '### Fixed\n\n- a crash', '0.6.1', '2026-10-06')
    expect(out).toContain('## [Unreleased]\n\n### Added\n\n- Written after the candidate: stays.')
    expect(out).toContain('- Shipped change.\n\n## [0.6.1] - 2026-10-06\n\n### Fixed\n\n- a crash\n\n## [0.6.0]')
  })

  it('works when Unreleased is the last section', () => {
    expect(rollReleased('# Changelog\n\n## [Unreleased]\n\n- Only.\n', '- Only.', '0.1.0', '2026-10-06')).toBe('# Changelog\n\n## [Unreleased]\n\n## [0.1.0] - 2026-10-06\n\n- Only.\n')
  })

  it('an entry keeps its blank-separated paragraphs, and a subsection with text stays', () => {
    const text = '# C\n\n## [Unreleased]\n\n### Fixed\n\n- Shipped.\n\n  Second paragraph.\n\n- Kept.\n\n### Notes\n\nPlain text.\n\n## [0.6.0] - x\n'
    const out = rollReleased(text, '### Fixed\n\n- Shipped.\n\n  Second paragraph.', '0.6.1', '2026-10-06')
    expect(out).toBe('# C\n\n## [Unreleased]\n\n### Fixed\n\n- Kept.\n\n### Notes\n\nPlain text.\n\n## [0.6.1] - 2026-10-06\n\n### Fixed\n\n- Shipped.\n\n  Second paragraph.\n\n## [0.6.0] - x\n')
  })

  it('refuses a version that already has a section, and a file without Unreleased', () => {
    expect(() => rollReleased(MAIN_CHANGELOG, notes, '0.6.0', '2026-10-06')).toThrow('already has a 0.6.0 section')
    expect(() => rollReleased('# Changelog\n\n## [0.6.0] - x\n', notes, '0.6.1', '2026-10-06')).toThrow('no "## [Unreleased]"')
  })

  it('rolls the repository CHANGELOG', () => {
    const text = fs.readFileSync(path.resolve(__dirname, '../../CHANGELOG.md'), 'utf8')
    const written = releaseNotes(text, 'Unreleased')
    const out = rollReleased(text, written ?? '### Fixed\n\n- x', '99.0.0', '2026-10-06')
    expect(out).toMatch(/^## \[Unreleased\]\s*$/m)
    expect(releaseNotes(out, '99.0.0')).toBe((written ?? '### Fixed\n\n- x').trim())
    if (written) expect(releaseNotes(out, 'Unreleased')).toBeNull()
  })
})

describe('allow-scripts', () => {
  it('is the list the updater passes to npm (the smoke install allows what a person\'s update allows)', () => {
    expect(allowedScripts({ name: 'x', allowScripts: { a: true, b: false } })).toEqual(['x', 'a'])
    const out = execFileSync(process.execPath, [path.resolve(__dirname, '../../scripts/stable-promote.mjs'), 'allow-scripts'], { encoding: 'utf8' })
    const flag = managerArgv('npm', 'open-walnut@latest').args.find((a) => a.startsWith('--allow-scripts='))
    expect(flag).toBeDefined()
    expect(out.trim().split(',').sort()).toEqual(flag!.slice('--allow-scripts='.length).split(',').sort())
  })
})

describe('a promotion already on its way', () => {
  // 2026-11-18: run 44352216275 planned 0.6.35 while 44349409517 was building and
  // rehearsing it, ran the whole matrix again and failed on a runner GitHub never gave it.
  const run = (id: number, status: string) => ({ id, status, html_url: `https://github.example/runs/${id}` })
  const job = (name: string, status: string, conclusion: string | null = null) => ({ name, status, conclusion })
  const jobs: Record<number, ReturnType<typeof job>[]> = {
    100: [job('Pick the nightly to promote', 'completed', 'success'), job('Build 0.6.35 from 0.6.35-nightly.20261117.1509', 'in_progress')],
    101: [job('Pick the nightly to promote', 'completed', 'success'), job('Build 0.6.35 from 0.6.35-nightly.20261117.1509', 'completed', 'success')],
    // A plan that found nothing: its build is skipped, its name never filled in.
    102: [job('Pick the nightly to promote', 'completed', 'success'), job('Build ${{ needs.promote-plan.outputs.version }} from ${{ needs.promote-plan.outputs.nightly }}', 'completed', 'skipped')],
    103: [job('Build 0.6.35 from 0.6.35-nightly.20261117.1509', 'completed', 'failure')],
    104: [job('Pick the nightly to promote', 'in_progress')],
    // Built, but a leg already failed: it can never publish, though it still runs.
    105: [job('Build 0.6.35 from 0.6.35-nightly.20261117.1509', 'completed', 'success'), job('The files of 0.6.35 on every system / macos-15 (walnut-darwin-arm64)', 'completed', 'cancelled'), job('The files of 0.6.35 on every system / macos-26-intel (walnut-darwin-x64)', 'in_progress')],
    106: [job('Build 0.6.35 from 0.6.35-nightly.20261117.1509', 'completed', 'success'), job('0.6.35-nightly.20261117.1509 installs and starts (macos-26)', 'completed', 'failure')],
    // A leg of the nightly's own files failing says nothing about the promotion.
    107: [job('Build 0.6.35 from 0.6.35-nightly.20261117.1509', 'in_progress'), job("The nightly's files on every system / macos-15 (walnut-darwin-arm64)", 'completed', 'failure')],
  }
  const jobsOf = (id: number) => jobs[id] ?? []

  it('names an older run that is building or has built the stable and has not finished', () => {
    expect(promoteInFlight([run(100, 'in_progress')], jobsOf, 200)).toBe('https://github.example/runs/100')
    expect(promoteInFlight([run(101, 'in_progress')], jobsOf, 200)).toBe('https://github.example/runs/101')
  })

  it('ignores a run that planned nothing, failed its build, is still planning, has finished, or is newer', () => {
    expect(promoteInFlight([run(102, 'in_progress'), run(103, 'in_progress'), run(104, 'in_progress')], jobsOf, 200)).toBeNull()
    expect(promoteInFlight([run(105, 'in_progress'), run(106, 'in_progress')], jobsOf, 200)).toBeNull()
    expect(promoteInFlight([run(107, 'in_progress')], jobsOf, 200)).toBe('https://github.example/runs/107')
    expect(promoteInFlight([run(101, 'completed')], jobsOf, 200)).toBeNull()
    // Two runs never wait for each other: only the older one counts.
    expect(promoteInFlight([run(101, 'in_progress')], jobsOf, 50)).toBeNull()
    expect(promoteInFlight([run(200, 'in_progress')], jobsOf, 200)).toBeNull()
  })

  it('the plan stands down for it, and asks only when it would publish', () => {
    const inFlight = vi.fn(() => 'https://github.example/runs/100')
    const plan = planRelease(deps({ inFlight }))
    expect(plan).toEqual({ publish: false, reason: 'an older Release run is promoting already: https://github.example/runs/100' })
    const held = vi.fn(() => 'x')
    expect(planRelease(deps({ ciVerdict: () => 'red', inFlight: held })).publish).toBe(false)
    expect(held).not.toHaveBeenCalled()
    expect(planRelease(deps({ inFlight: () => null })).publish).toBe(true)
  })

  it('matches the name release.yml gives promote-build', () => {
    const yml = fs.readFileSync(path.resolve(import.meta.dirname, '../../.github/workflows/release.yml'), 'utf8')
    const name = /\n  promote-build:\n    name: (.+)\n/.exec(yml)?.[1]
    expect(name).toBe('Build ${{ needs.promote-plan.outputs.version }} from ${{ needs.promote-plan.outputs.nightly }}')
    const filled = name!.replace('${{ needs.promote-plan.outputs.version }}', '0.6.35').replace('${{ needs.promote-plan.outputs.nightly }}', '0.6.35-nightly.20261117.1509')
    expect(promoteInFlight([run(1, 'in_progress')], () => [job(filled, 'in_progress')], 2)).not.toBeNull()
    // And the names of the legs `promote` needs.
    for (const [key, filledName] of [['promote-files', 'The files of 0.6.35 on every system / macos-15 (walnut-darwin-arm64)'], ['promote-smoke', '0.6.35-nightly.20261117.1509 installs and starts (macos-26)']]) {
      expect(yml, key).toContain(`\n  ${key}:\n`)
      expect(promoteInFlight([run(1, 'in_progress')], () => [job(filled, 'completed', 'success'), job(filledName, 'completed', 'failure')], 2), key).toBeNull()
    }
    expect(/\n  promote-files:\n    name: (.+)\n/.exec(yml)?.[1]).toBe('The files of ${{ needs.promote-plan.outputs.version }} on every system')
    expect(/\n  promote-smoke:\n    name: (.+)\n/.exec(yml)?.[1]).toBe('${{ needs.promote-plan.outputs.nightly }} installs and starts (${{ matrix.os }})')
  })
})

/**
 * GitHub refuses a release body over 125,000 characters. 0.6.51's notes (a week of commit subjects,
 * 128,369 characters) were refused after npm had published it, so the tag got no Release, files,
 * formula or Mac app until someone finished it by hand.
 */
describe('a GitHub Release body always fits', () => {
  const entry = (i: number) => `fix(area${i}): a fix whose subject is long enough to look like the real ones in this repository, number ${i}`
  // Both writers end the file with a newline, and GitHub counts it.
  const FITS = RELEASE_BODY_LIMIT - 1

  it('notes that fit stay as they are, up to one under the limit', () => {
    expect(fitReleaseBody('### Fixed\n\n- A')).toBe('### Fixed\n\n- A')
    const exact = 'x'.repeat(FITS)
    expect(fitReleaseBody(exact)).toBe(exact)
    expect(fitReleaseBody(`${exact}x`).length).toBeLessThanOrEqual(FITS)
  })

  it('longer notes keep whole lines and name how many entries were left out', () => {
    const lines = ['### Added', '', ...Array.from({ length: 300 }, (_, i) => `- Added ${i}`), '', '### Fixed', '', ...Array.from({ length: 3000 }, (_, i) => `- ${entry(i)}`)]
    const text = lines.join('\n')
    expect(text.length).toBeGreaterThan(RELEASE_BODY_LIMIT)
    const out = fitReleaseBody(text)
    expect(out.length).toBeLessThanOrEqual(FITS)
    const body = out.split('\n\n_...and ')[0]!
    expect(text.startsWith(body)).toBe(true)
    const shown = body.split('\n').filter((l) => l.startsWith('- ')).length
    const total = lines.filter((l) => l.startsWith('- ')).length
    expect(out).toContain(`_...and ${total - shown} more entries not listed here`)
  })

  it('a cut never ends on a heading whose entries were all left out', () => {
    const text = ['### Added', '', '- A', '', '### Fixed', '', `- ${'y'.repeat(500)}`].join('\n')
    expect(fitReleaseBody(text, 230)).toBe('### Added\n\n- A\n\n_...and 1 more entry not listed here; the commits between this version\'s tag and the previous one hold them all._')
    expect(fitReleaseBody(`- ${'z'.repeat(500)}`, 230)).toMatch(/^_\.\.\.and 1 more entry/)
  })

  it('the promoted notes fit however many commits the soak held', () => {
    const commitsSince = () => Array.from({ length: 5000 }, (_, i) => entry(i))
    const plan = planRelease(deps({ commitsSince }))
    expect(plan.publish).toBe(true)
    expect(`${plan.notes}\n`.length).toBeLessThanOrEqual(RELEASE_BODY_LIMIT)
    expect(plan.notes.startsWith('### Fixed\n\n- A fix whose subject')).toBe(true)
  })

  it('written notes too long for GitHub publish nothing and fail the plan, so the run goes red', () => {
    const long = Array.from({ length: 2000 }, (_, i) => `- ${entry(i)}`).join('\n')
    const plan = planRelease(deps({ changelogAt: () => `# Changelog\n\n## [Unreleased]\n\n### Fixed\n\n${long}\n\n## [0.6.0] - 2026-10-01\n\n- Old.\n` }))
    expect(plan).toMatchObject({ publish: false, error: true })
    expect(plan.reason).toMatch(/^the CHANGELOG's Unreleased section is \d+ characters, over the 124999 a GitHub Release's notes may hold/)
  })

  it('release-notes.mjs prints notes that fit, newline included', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'release-notes-'))
    try {
      fs.mkdirSync(path.join(dir, 'scripts'))
      fs.copyFileSync(path.resolve(__dirname, '../../scripts/release-notes.mjs'), path.join(dir, 'scripts/release-notes.mjs'))
      const long = Array.from({ length: 2000 }, (_, i) => `- ${entry(i)}`).join('\n')
      fs.writeFileSync(path.join(dir, 'CHANGELOG.md'), `# Changelog\n\n## [9.9.9] - 2026-10-01\n\n${long}\n`)
      const out = execFileSync(process.execPath, [path.join(dir, 'scripts/release-notes.mjs'), '9.9.9'], { encoding: 'utf8' })
      expect(out.length).toBeLessThanOrEqual(RELEASE_BODY_LIMIT)
      expect(out).toContain('more entries not listed here')
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('every GitHub Release body a workflow or script sends comes from a writer that fits it', () => {
    const root = path.resolve(__dirname, '../..')
    const sources = [
      ...fs.readdirSync(path.join(root, '.github/workflows')).filter((f) => /\.ya?ml$/.test(f)).map((f) => `.github/workflows/${f}`),
      ...(fs.readdirSync(path.join(root, 'scripts'), { recursive: true }) as string[])
        .filter((f) => /\.(sh|mjs|ts)$/.test(f) && !/(^|\/)node_modules\//.test(f)).map((f) => `scripts/${f}`),
    ]
    let files = 0
    for (const name of sources) {
      const text = fs.readFileSync(path.join(root, name), 'utf8')
      // A release body sent any other way than gh's notes flags is not checked here: refuse it.
      expect(text, `${name}: a release body through the API or body_path`).not.toMatch(/releases[^\n]*-[fF]\s+body=|body_path:/)
      const lines = text.split('\n')
      lines.forEach((line, n) => {
        // gh release create/edit lines and their continuation lines.
        if (!/gh release (create|edit)\b/.test(line)) return
        let cmd = line
        for (let k = n; lines[k]?.trimEnd().endsWith('\\') && k + 1 < lines.length; k++) cmd += `\n${lines[k + 1]}`
        for (const m of cmd.matchAll(/(?:--notes-file[= ]|-F\s+)("?)([^"\s]+)\1/g)) {
          files++
          const file = m[2]!.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
          const writer = new RegExp(`release-notes\\.mjs[^\\n]*>\\s*"?${file}"?\\s*$|stable-promote\\.mjs plan --notes\\s+"?${file}"?`, 'm')
          expect(writer.test(text), `${name}: the Release notes ${m[2]} are not written by release-notes.mjs or stable-promote.mjs plan --notes`).toBe(true)
        }
        for (const m of cmd.matchAll(/(?:--notes[= ]|-n\s+)"([^"$]*)"/g)) expect(m[1]!.length, `${name}: a literal --notes`).toBeLessThan(RELEASE_BODY_LIMIT)
      })
    }
    expect(files).toBeGreaterThanOrEqual(2)
  })
})
