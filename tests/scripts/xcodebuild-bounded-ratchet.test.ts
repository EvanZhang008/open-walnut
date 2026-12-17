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
 * This test reads every committed shell script (by extension, or a #! line naming a shell under
 * scripts/, ios-native/ and desktop/), joins continued lines, drops comments and quoted prose (a
 * message naming xcodebuild runs nothing; a string handed to `sh -c`, `eval` or `ssh` runs, so its
 * words count), and fails on every xcodebuild token outside the wrapper whose command asks no
 * query (-version, -list, -showsdks, -showBuildSettings ...): a build, a test, the default action
 * (build), arguments from an array, a path such as /usr/bin/xcodebuild, or a variable set to one.
 * A Python, JavaScript or TypeScript script under scripts/ or ios-native/ fails on a string literal
 * that starts with xcodebuild (or xcrun xcodebuild), the command a spawn would run. A new script
 * is covered without being listed.
 */
import { describe, expect, it } from 'vitest'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '../..')
const WRAPPER = 'ios-native/tests/xcodebuild-bounded.sh'
const SHELL_EXT = /\.(sh|bash|zsh)$/
const SCRIPT_EXT = /\.(py|js|mjs|cjs|ts|mts)$/
const SHELL_SHEBANG = /^#!\s*(\S*\/)?(env\s+)?(ba|z|da|k)?sh\b/
const tracked = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' })
  .split('\n').filter((f) => f && f !== WRAPPER && !f.includes('node_modules/'))
const inScriptDirs = (f: string) => /^(scripts|ios-native|desktop)\//.test(f)
function head(f: string): string {
  try { return fs.readFileSync(path.join(ROOT, f), 'utf8').slice(0, 200) } catch { return '' }
}
const shellFiles = tracked.filter((f) => SHELL_EXT.test(f) || (inScriptDirs(f) && !path.extname(f) && SHELL_SHEBANG.test(head(f))))
const otherScripts = tracked.filter((f) => /^(scripts|ios-native)\//.test(f) && SCRIPT_EXT.test(f))

// A query: the command only asks xcodebuild something.
const QUERY = /(^|\s)-(version|list|showsdks|showBuildSettings|showdestinations|showTestPlans|help|usage|license|checkFirstLaunchStatus|runFirstLaunch|find-executable|find-library|showComponent)(?=\s|$|["'])/
// xcodebuild as a word: at the start, after a separator, a space, a quote, = or a path's /.
const TOKEN = /(^|[\s;&|({=/"'`])xcodebuild(?![\w.-])/g
// A line that hands a string to a shell: its quoted words run.
const UNWRAP = /(^|[\s;&|(])(((ba|z|da|k)?sh(\s+-[A-Za-z]+)*\s+-[A-Za-z]*c[A-Za-z]*(\s|$))|eval\s|ssh\s)/
// In another script kind: a string literal whose command is xcodebuild.
const SPAWNED = /(["'`])(\S*\/)?(xcrun\s+)?(\S*\/)?xcodebuild(?![\w.-])/

/** The line with every quoted string that holds a space emptied (or, with keep, unquoted), quotes paired left to right. */
function dropQuotedProse(line: string, keep = false): string {
  let out = ''
  for (let i = 0; i < line.length; i++) {
    const q = line[i]
    if ((q === '"' || q === "'") && line[i - 1] !== '\\') {
      let j = i + 1
      while (j < line.length && !(line[j] === q && (q === "'" || line[j - 1] !== '\\'))) j++
      const body = line.slice(i + 1, j)
      out += keep ? ` ${body} ` : /\s/.test(body) ? q + q : q + body + q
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
    let code = dropQuotedProse(buf)
    if (UNWRAP.test(code)) code = dropQuotedProse(buf, true)
    code = code.replace(/(^|\s)#.*$/, '')
    if (code.trim()) out.push({ line: start, code })
    buf = ''
  })
  return out
}

/** True when this logical line runs xcodebuild, for anything but a query, without the wrapper. */
export function bareXcodebuild(code: string): boolean {
  for (const m of code.matchAll(TOKEN)) {
    const segment = code.slice(m.index).split(/[|;&)]/)[0]
    if (!QUERY.test(segment)) return true
  }
  return false
}

/** True when a line of a Python, JavaScript or TypeScript script spawns xcodebuild for anything but a query. */
export function spawnsXcodebuild(line: string): boolean {
  if (/^\s*(#|\/\/|\*|\/\*)/.test(line)) return false
  return SPAWNED.test(line) && !QUERY.test(line)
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
      // The shapes a review found the first matcher missed (2026-12-17).
      '/usr/bin/xcodebuild test -scheme Walnut -destination "id=$U"',
      'XB=/usr/bin/xcodebuild\n"$XB" test -scheme Walnut',
      'A=(test -scheme Walnut)\nxcodebuild "${A[@]}"',
      'xcodebuild -scheme Walnut -destination "platform=iOS Simulator,id=$U"',
      'bash -c "xcodebuild test -scheme Walnut"',
      'xcodebuild clean -derivedDataPath build',
      'ssh "$HOST" "cd ios && xcodebuild test -scheme Walnut"',
    ]) expect(logicalLines(s).some((l) => bareXcodebuild(l.code)), s).toBe(true)
    for (const s of [
      'XCODE=$(/usr/bin/xcodebuild -version 2>/dev/null | awk \'NR == 1 {print $2}\')',
      'say "xcodebuild rc=$rc"',
      'refuse 1 "xcodebuild never listed the simulator $UDID" failed',
      '# xcodebuild test -scheme Walnut runs the unit tests',
      'run_heavy bash "$XCBB" test-without-building \\\n  -xctestrun "$XCTESTRUN"',
      '  unit) "${XCBB[@]}" test "${XCB[@]}" & ;;',
      'bash tests/wait-sim-visible.sh "$UDID" || refuse 1 "xcodebuild never listed the simulator $UDID" failed',
      'xcodebuild -showBuildSettings -scheme Walnut | grep PRODUCT_BUNDLE_IDENTIFIER',
      'bash ios-native/tests/xcodebuild-bounded.sh test -scheme Walnut',
    ]) expect(logicalLines(s).some((l) => bareXcodebuild(l.code)), s).toBe(false)
  })

  it('catches a Python, JavaScript or TypeScript script that spawns it', () => {
    for (const s of [
      'subprocess.run(["xcodebuild", "test", "-scheme", "Walnut"])',
      "spawnSync('xcodebuild', ['build-for-testing', '-scheme', 'Walnut'])",
      'subprocess.run(f"xcrun xcodebuild test -scheme {scheme}", shell=True)',
      "subprocess.check_call(['/usr/bin/xcodebuild', *args])",
    ]) expect(spawnsXcodebuild(s), s).toBe(true)
    for (const s of [
      'const BUSY_RE = /\\b(xcodebuild|maestro|vitest)\\b/',
      '"""(only, skip): lists of filters from xcodebuild\'s output."""',
      "execSync('xcodebuild -version')",
      '// spawnSync("xcodebuild", ["test"]) would boot a second simulator',
    ]) expect(spawnsXcodebuild(s), s).toBe(false)
  })

  it('found the files it judges', () => {
    expect(shellFiles).toContain('ios-native/tests/fleet/remote-run.sh')
    expect(shellFiles).toContain('ios-native/tests/ui/run-ui-tests.sh')
    expect(otherScripts).toContain('scripts/lib/ios-run-audio.py')
    expect(otherScripts).toContain('ios-native/tests/ui/mid-turn-stub-server.mjs')
  })

  it('no committed script runs xcodebuild to build or test without it', () => {
    const found: string[] = []
    for (const f of shellFiles) {
      const text = fs.readFileSync(path.join(ROOT, f), 'utf8')
      if (!text.includes('xcodebuild')) continue
      for (const l of logicalLines(text)) {
        if (bareXcodebuild(l.code)) found.push(`${f}:${l.line} runs xcodebuild bare: run bash ${WRAPPER} with the same arguments`)
      }
    }
    for (const f of otherScripts) {
      const text = fs.readFileSync(path.join(ROOT, f), 'utf8')
      if (!text.includes('xcodebuild')) continue
      text.split('\n').forEach((line, i) => {
        if (spawnsXcodebuild(line)) found.push(`${f}:${i + 1} spawns xcodebuild bare: spawn bash ${WRAPPER} with the same arguments`)
      })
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
      expect(run(['-showBuildSettings', '-scheme', 'W'])).toBe('-showBuildSettings|-scheme|W|')
      // No action is build, as for xcodebuild; -derivedDataPath build names a folder; clean is bounded.
      expect(run(['-scheme', 'W', '-derivedDataPath', 'build'])).toBe('-scheme|W|-derivedDataPath|build|-jobs|4|')
      expect(run(['clean', '-scheme', 'W'])).toBe('clean|-scheme|W|-jobs|4|')
      expect(run(['-derivedDataPath', 'test', '-scheme', 'W', '-jobs', '8', 'build-for-testing']))
        .toBe('-derivedDataPath|test|-scheme|W|-jobs|4|build-for-testing|')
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
