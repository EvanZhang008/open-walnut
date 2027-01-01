/**
 * A fleet unit run on a GitHub runner (remote-run.sh --runner) leaves the wall-clock perf gates to
 * the Macs, as CI's own iOS job does, from the one list both read: IOS_CI_SKIP_UNIT in
 * .github/workflows/ios-app.yml (2026-12-23: every full unit run on macos-26 failed 4 to 12 of them at
 * 1.4 to 2.2x their budget, a different set each time, while CI skipped the same ones).
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { parse as parseYaml } from 'yaml'

const ROOT = path.resolve(__dirname, '../..')
const REMOTE = path.join(ROOT, 'ios-native/tests/fleet/remote-run.sh')
const CI = path.join(ROOT, '.github/workflows/ios-app.yml')
const src = fs.readFileSync(REMOTE, 'utf8')
/** The part of remote-run.sh that picks a runner's skips, run on its own. */
const block = src.slice(src.indexOf('RUNNER_SKIP=()\n'), src.indexOf('case $MODE in\n', src.indexOf('RUNNER_SKIP=()\n')))
const ciList = (parseYaml(fs.readFileSync(CI, 'utf8')) as { jobs: Record<string, { env?: Record<string, string> }> })
  .jobs.ios!.env!.IOS_CI_SKIP_UNIT!.split(/\s+/).filter(Boolean)
/** The fleet's own scripts, a newer commit than the sources: a list of their own. */
const TOOLS_ONLY = '-skip-testing:WalnutTests/ToolsOnlyPerfTests'
const toolsCi = `jobs:\n  ios:\n    env:\n      IOS_CI_SKIP_UNIT: >-\n        ${TOOLS_ONLY}\n      IOS_CI_SKIP_UI: >-\n        -skip-testing:WalnutUITests/X\n`

let dir = ''
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-runner-skip-')) })
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }) })

/** The skips for a run: the sources in src/ (their ios-app.yml real, the list still in ci.yml, without the list, or none), the script in tools/. */
function skipsFor(o: { runner?: boolean; mode?: string; args?: string[]; sourcesCi?: 'real' | 'in-ci-yml' | 'no-list' | 'none' }) {
  const tools = path.join(dir, 'tools'), sources = path.join(dir, 'src')
  fs.mkdirSync(path.join(tools, '.github/workflows'), { recursive: true })
  fs.writeFileSync(path.join(tools, '.github/workflows/ios-app.yml'), toolsCi)
  fs.mkdirSync(path.join(sources, '.github/workflows'), { recursive: true })
  if ((o.sourcesCi ?? 'real') === 'real') fs.copyFileSync(CI, path.join(sources, '.github/workflows/ios-app.yml'))
  if (o.sourcesCi === 'in-ci-yml') fs.copyFileSync(CI, path.join(sources, '.github/workflows/ci.yml'))
  if (o.sourcesCi === 'no-list') fs.writeFileSync(path.join(sources, '.github/workflows/ci.yml'), 'jobs: {}\n')
  fs.mkdirSync(path.join(tools, 'ios-native/tests/fleet'), { recursive: true })
  fs.mkdirSync(path.join(sources, 'ios-native'), { recursive: true })
  const script = path.join(tools, 'ios-native/tests/fleet/skips.sh')
  // As remote-run.sh has it by then: its own checkout's sim-device.sh, found before it went into the sources.
  fs.writeFileSync(script, `set -uo pipefail\nRUNNER=$1; MODE=$2; shift 2\nSIM_LIB=${tools}/scripts/lib/sim-device.sh\n${block}printf 'SKIP %s\\n' \${RUNNER_SKIP[@]+"\${RUNNER_SKIP[@]}"}\n`)
  const r = spawnSync('bash', [script, o.runner === false ? '0' : '1', o.mode ?? 'unit', ...(o.args ?? [])], { cwd: path.join(sources, 'ios-native'), encoding: 'utf8' })
  expect(r.status, r.stderr).toBe(0)
  return r.stdout.split('\n').filter((l) => l.startsWith('SKIP ') && l.length > 5).map((l) => l.slice(5))
}

describe('remote-run.sh --runner and the perf gates', () => {
  it('a full unit run on a runner skips exactly what CI skips, from the sources\' own workflow', () => {
    expect(ciList.length).toBeGreaterThan(0)
    expect(skipsFor({})).toEqual(ciList)
    // A commit from before 2026-12-24 keeps the list in its ci.yml.
    expect(skipsFor({ sourcesCi: 'in-ci-yml' })).toEqual(ciList)
  })

  it('takes the list beside the script when the sources have no workflow, or one without the list', () => {
    expect(skipsFor({ sourcesCi: 'none' })).toEqual([TOOLS_ONLY])
    expect(skipsFor({ sourcesCi: 'no-list' })).toEqual([TOOLS_ONLY])
  })

  it('a run that names its tests, a Mac run and a ui run skip nothing', () => {
    expect(skipsFor({ args: ['-only-testing:WalnutTests/MarkdownPerfTests'] })).toEqual([])
    // However many it names (a pipe into grep -q once lost them past the pipe's buffer).
    expect(skipsFor({ args: Array.from({ length: 800 }, (_, i) => `-only-testing:WalnutTests/Some${'Long'.repeat(20)}Tests/test${i}`) })).toEqual([])
    expect(skipsFor({ args: ['-parallel-testing-enabled', 'NO'] })).toEqual(ciList)
    expect(skipsFor({ runner: false })).toEqual([])
    expect(skipsFor({ mode: 'ui' })).toEqual([])
  })

  it('a ui run on a runner that names its tests may pair over that runner\'s simulator, and no other run may', () => {
    const line = src.split('\n').find((l) => l.includes('WALNUT_UITEST_MAY_ERASE_APP_DATA=1'))!
    const may = (key: string) => spawnSync('bash', ['-c', `IFS=: read -r RUNNER MODE NAMED <<< '${key}'\n${line}\necho "\${WALNUT_UITEST_MAY_ERASE_APP_DATA:-no}"`], { encoding: 'utf8', env: { PATH: process.env.PATH } }).stdout.trim()
    expect(['1:ui:1', '0:ui:1', '1:ui:0', '1:unit:1'].map(may)).toEqual(['1', 'no', 'no', 'no'])
  })

  it('+small-phone makes the smallest phone the runtime has, and any other run the newest plain one', () => {
    const from = src.indexOf("python3 -c '", src.indexOf('read -r RUNTIME DEVTYPE')) + "python3 -c '".length
    const code = src.slice(from, src.indexOf("')", from))
    const type = (name: string) => ({ name, productFamily: 'iPhone', identifier: name.replaceAll(' ', '-') })
    const pick = (small: string, names: string[]) => {
      const list = { runtimes: [{ platform: 'iOS', isAvailable: true, version: '27.2', identifier: 'iOS-27-2', supportedDeviceTypes: names.map(type) }] }
      return spawnSync('python3', ['-c', code], { env: { ...process.env, SMALL: small }, input: JSON.stringify(list), encoding: 'utf8' }).stdout.trim().split(' ')[1]
    }
    const all = ['iPhone 17', 'iPhone 18 Pro', 'iPhone 13 mini', 'iPhone SE (3rd generation)', 'iPhone 17e']
    expect(pick('0', all)).toBe('iPhone-18-Pro')
    expect(pick('1', all)).toBe('iPhone-SE-(3rd-generation)')
    expect(pick('1', ['iPhone 17', 'iPhone 17e', 'iPhone 18 Pro'])).toBe('iPhone-17e')
    expect(pick('1', ['iPhone 17'])).toBe('iPhone-17')
  })

  it('the unit run passes them to xcodebuild before the caller\'s arguments', () => {
    expect(src).toContain('-only-testing:WalnutTests ${RUNNER_SKIP[@]+"${RUNNER_SKIP[@]}"} "$@" & ;;')
    // SIM_LIB is this script's own checkout, resolved before the run goes into the sources.
    expect(src.indexOf('SIM_LIB="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)/scripts/lib/sim-device.sh"')).toBeGreaterThan(0)
    expect(src.indexOf('SIM_LIB="$(cd')).toBeLessThan(src.indexOf('cd "$RUN_DIR/src/ios-native"'))
  })
})
