/**
 * Ratchet: every script that builds or tests the iOS app runs xcodebuild through
 * ios-native/tests/xcodebuild-bounded.sh.
 *
 * On 2026-12-16/17 every simulator test run on a shared 14-core Mac took its 1-minute load from
 * about 16 to between 70 and 280. A run's build used half the cores, one script ran without
 * -parallel-testing-enabled NO (which clones the simulator for each test class), and each script
 * set its own niceness or none. The wrapper holds all of them to one bound: nice 10, utility QoS,
 * at most 4 compile jobs, one simulator; a CI runner nobody sits at passes XCB_BOUNDED_FULL=1.
 *
 * This test reads every committed shell script, joins continued lines, drops comments and quoted
 * prose (a message naming xcodebuild runs nothing), and fails on a command that runs xcodebuild
 * with a build or test action (build, build-for-testing, analyze, archive, test,
 * test-without-building) anywhere but in the wrapper. `xcodebuild -version` and other queries are
 * fine. A new script is covered without being listed.
 */
import { describe, expect, it } from 'vitest'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '../..')
const WRAPPER = 'ios-native/tests/xcodebuild-bounded.sh'
const files = execFileSync('git', ['ls-files', '*.sh', '*.bash', '*.zsh'], { cwd: ROOT, encoding: 'utf8' })
  .split('\n').filter((f) => f && f !== WRAPPER && !f.includes('node_modules/'))

const ACTION = /(^|\s)(build|build-for-testing|analyze|archive|test|test-without-building)(\s|$)/
// xcodebuild in command position: at the start, after a separator or a prefix such as nice,
// taskpolicy, env, exec, run_heavy or a "${PREFIX[@]}" array.
const XCODEBUILD = /(^|[;&|({]\s*|\s)(\/usr\/bin\/)?xcodebuild(\s|$)/

/** The line with every quoted string that holds a space emptied, quotes paired left to right. */
function dropQuotedProse(line: string): string {
  let out = ''
  for (let i = 0; i < line.length; i++) {
    const q = line[i]
    if ((q === '"' || q === "'") && line[i - 1] !== '\\') {
      let j = i + 1
      while (j < line.length && !(line[j] === q && (q === "'" || line[j - 1] !== '\\'))) j++
      const body = line.slice(i + 1, j)
      out += /\s/.test(body) ? q + q : q + body + q
      i = j
    } else out += q
  }
  return out
}

/** The logical lines of a script: continued lines joined, comments and quoted prose dropped. */
export function logicalLines(text: string): Array<{ line: number; code: string }> {
  const out: Array<{ line: number; code: string }> = []
  let buf = ''
  let start = 0
  text.split('\n').forEach((raw, i) => {
    const l = /^\s*#/.test(raw) ? '' : raw
    if (!buf) start = i + 1
    if (/\\$/.test(l)) { buf += l.slice(0, -1) + ' '; return }
    buf += l
    const code = dropQuotedProse(buf)
    if (code.trim()) out.push({ line: start, code })
    buf = ''
  })
  return out
}

/** True when this logical line runs xcodebuild to build or test without the wrapper. */
export function bareXcodebuild(code: string): boolean {
  if (!XCODEBUILD.test(code)) return false
  const after = code.slice(code.search(XCODEBUILD))
  return ACTION.test(after)
}

describe('xcodebuild builds and tests go through the bounded wrapper', () => {
  it('the matcher catches every way of running it, and leaves queries and messages alone', () => {
    for (const s of [
      'xcodebuild test -project Walnut.xcodeproj -scheme Walnut \\\n  -destination "platform=iOS Simulator,id=$UDID"',
      'nice -n 10 /usr/sbin/taskpolicy -c utility xcodebuild test-without-building -xctestrun "$X"',
      '  unit) "${POLITE[@]}" xcodebuild test "${XCB[@]}" & ;;',
      'run_heavy xcodebuild build-for-testing \\\n  -project "$PROJ" -scheme Walnut',
      'xcodebuild -project Walnut.xcodeproj -scheme Walnut -configuration Debug \\\n  -derivedDataPath "$DD" build > "$OUT/build.log" 2>&1',
      '(cd ios-native && xcodegen generate && /usr/bin/xcodebuild test -scheme Walnut)',
    ]) expect(logicalLines(s).some((l) => bareXcodebuild(l.code)), s).toBe(true)
    for (const s of [
      'XCODE=$(/usr/bin/xcodebuild -version 2>/dev/null | awk \'NR == 1 {print $2}\')',
      'say "xcodebuild rc=$rc"',
      'refuse 1 "xcodebuild never listed the simulator $UDID" failed',
      '# xcodebuild test -scheme Walnut runs the unit tests',
      'run_heavy bash "$XCBB" test-without-building \\\n  -xctestrun "$XCTESTRUN"',
      '  unit) "${XCBB[@]}" test "${XCB[@]}" & ;;',
    ]) expect(logicalLines(s).some((l) => bareXcodebuild(l.code)), s).toBe(false)
  })

  it('found the files it judges', () => {
    expect(files).toContain('ios-native/tests/fleet/remote-run.sh')
    expect(files).toContain('ios-native/tests/ui/run-ui-tests.sh')
  })

  it('no committed script runs xcodebuild to build or test without it', () => {
    const found: string[] = []
    for (const f of files) {
      const text = fs.readFileSync(path.join(ROOT, f), 'utf8')
      if (!text.includes('xcodebuild')) continue
      for (const l of logicalLines(text)) {
        if (bareXcodebuild(l.code)) found.push(`${f}:${l.line} runs xcodebuild bare: run bash ${WRAPPER} with the same arguments`)
      }
    }
    expect(found).toEqual([])
  })

  it('the wrapper bounds jobs and parallel testing, and keeps queries and CI runners as asked', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xcb-bounded-'))
    const fake = path.join(dir, 'xcodebuild')
    fs.writeFileSync(fake, '#!/bin/bash\nprintf "%s|" "$@"\n', { mode: 0o755 })
    const run = (args: string[], env: Record<string, string> = {}) =>
      spawnSync('bash', [path.join(ROOT, WRAPPER), ...args], { encoding: 'utf8', env: { ...process.env, GITHUB_ACTIONS: '', XCB_BOUNDED_FULL: '', XCB_BOUNDED_REAL: fake, ...env } }).stdout
    try {
      expect(run(['-version'])).toBe('-version|')
      expect(run(['test', '-scheme', 'W', '-jobs', '14', '-parallel-testing-enabled', 'YES']))
        .toBe('test|-scheme|W|-jobs|4|-parallel-testing-enabled|NO|-maximum-concurrent-test-simulator-destinations|1|')
      expect(run(['build-for-testing', '-scheme', 'W'])).toBe('build-for-testing|-scheme|W|-jobs|4|')
      expect(run(['test', '-jobs', '14'], { XCB_BOUNDED_FULL: '1' }))
        .toBe('test|-jobs|14|-parallel-testing-enabled|NO|-maximum-concurrent-test-simulator-destinations|1|')
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
