/**
 * The two Mac apps of a release, the Swift one and the one on Electron: desktop/build-release.sh and
 * build.sh run for real, with stand-ins for macOS's
 * own tools and for the packaging (which was run on its own; it downloads Electron). What today's
 * published updater checks is in the app package-mac.mjs makes and in the signing seen here.
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { upgradesCarriedRuntime } from '../../scripts/desktop-smoke.mjs'
import { cask } from '../../scripts/homebrew/cask.mjs'
import { guardedPath } from '../setup/exec-guard.js'

const ROOT = path.resolve(import.meta.dirname, '../..')
const dirs: string[] = []
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }) })
const temp = (): string => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'electron-release-')); dirs.push(d); return d }

/** desktop/ with the real build scripts, and every program they start writing itself down in `calls`. */
const build = (script: string, env: Record<string, string> = {}) => builds(script, env)[0]!
/** The same, once per `env`, one after the other in one checkout. */
function builds(script: string, ...envs: Array<Record<string, string>>) {
  const dir = temp()
  const file = (name: string, text: string): void => { fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true }); fs.writeFileSync(path.join(dir, name), text, { mode: 0o755 }) }
  const calls = path.join(dir, 'calls')
  for (const f of ['build-release.sh', 'build.sh', 'electron/make-app.sh']) { fs.mkdirSync(path.dirname(path.join(dir, 'desktop', f)), { recursive: true }); fs.copyFileSync(path.join(ROOT, 'desktop', f), path.join(dir, 'desktop', f)) }
  file('package.json', '{\n  "version": "0.0.0"\n}\n')
  // The Swift build stops at its first own step, unless a test wants all of it.
  file('desktop/app-intents.sh', 'echo "the Swift app is built" >> "$CALLS"; [ -n "$WHOLE" ] || exit 9; WALNUT_MODULE=m; app_intents_swift_flags() { :; }; app_intents_metadata() { mkdir -p "$1/Contents/Resources/Metadata.appintents"; }')
  for (const f of ['scripts/install.sh', 'desktop/apply-update.sh']) file(f, '')
  file('desktop/notarize.sh', '')
  file('desktop/make-dmg.sh', 'make_dmg() { echo "dmg $(basename "$3")" >> "$CALLS"; : > "$3"; }')
  file('desktop/build-demo.sh', 'echo "build-demo.sh $WALNUT_SIGN_IDENTITY" >> "$CALLS"; mkdir -p "${2:-$1}"')
  file('desktop/build-safari-extension.sh', 'if [ "$1" = --pages ]; then echo "pages made" >> "$CALLS"; mkdir -p "$2"; else echo "build-safari-extension.sh $WALNUT_SIGN_IDENTITY$([ ! -d "$WALNUT_SAFARI_EXTENSION_DIR" ] || echo " from the pages made")" >> "$CALLS"; fi')
  file('walnut-0.6.99-darwin-x64.gz', '')
  file('finish.sh', 'echo "finish $WALNUT_SIGN_IDENTITY keychain=$WALNUT_SIGN_KEYCHAIN timestamp=$WALNUT_SIGN_TIMESTAMP" >> "$CALLS"')
  const tool = (name: string, text: string): void => file(`bin/${name}`, `#!/bin/sh\n${text}\n`)
  // Bun: the packaging makes an app and names its finish step; the carry step says what it carried.
  tool('bun', `case "$*" in
    *package-mac.mjs*) echo "package $2 $WALNUT_APP_VERSION feed=$WALNUT_APP_UPDATE_FEED" >> "$CALLS"
      d="dist/Walnut-darwin-$2"; mkdir -p "$d/Walnut.app/Contents" "$d/finish"; cp ../../finish.sh "$d/finish/finish-mac.sh" ;;
    *check-mac-edition*) shift; echo "check $*" >> "$CALLS"; [ -z "$WRONG_EDITION" ] ;;
    *desktop-carry-release*) echo "carry" >> "$CALLS"; echo "x64 0.6.99" ;;
    *) echo "bun $*" >> "$CALLS" ;;
  esac`)
  tool('swiftc', 'while [ $# -gt 0 ]; do [ "$1" != -o ] || : > "$2"; shift; done')
  tool('lipo', 'while [ $# -gt 0 ]; do [ "$1" != -output ] || : > "$2"; shift; done')
  tool('sed', '[ "$1" != -i ] || { shift 2; exec /usr/bin/sed -i "$@"; }; exec /usr/bin/sed "$@"')
  tool('codesign', 'echo "codesign $*" >> "$CALLS"')
  tool('uname', 'echo arm64')
  tool('ditto', 'cp -R "$1" "$2"')
  tool('swift', ':')
  tool('security', 'printf "%s\\n" "$IDENTITIES"')
  tool('spctl', 'case "$(tail -1 "$CALLS")" in *Revoked*) echo CSSMERR_TP_CERT_REVOKED ;; esac')
  return envs.map((env) => {
    fs.rmSync(calls, { force: true })
    const run = spawnSync('bash', [path.join(dir, 'desktop', script)], { encoding: 'utf8', env: { HOME: dir, WALNUT_INSTALLED_APP: path.join(dir, 'none.app'), PATH: guardedPath([path.join(dir, 'bin')], '/usr/bin:/bin'), CALLS: calls, ...env }, cwd: dir })
    const said = fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').trim().split('\n').map((l) => l.replaceAll(`${dir}/desktop/`, '')) : []
    return { status: run.status, err: run.stderr, said, left: fs.readdirSync(path.join(dir, 'desktop')).filter((f) => /^\.unsigned|\.dmg$|^Walnut\.app$/.test(f)).sort() }
  })
}
const INSTALLED = ['bun install --frozen-lockfile', 'bun ./build.mjs']
const FEED = 'https://github.com/EvanZhang008/open-walnut/releases'

describe('the release build of the app on Electron', () => {
  it('packages the carried architecture, signs what is inside first, and makes the DMG the updater asks for', () => {
    const { status, err, said } = build('build-release.sh', {
      WALNUT_APP_EDITION: 'chromium', WALNUT_APP_VERSION: '0.6.99', WALNUT_SIGN_IDENTITY: 'Developer ID Application: Someone', WALNUT_SIGN_KEYCHAIN: 'k', WALNUT_REQUIRE_DEVELOPER_ID: '1',
      WALNUT_APP_RUNTIME: 'walnut-0.6.99-darwin-x64.gz', WALNUT_APP_RUNTIME_SUMS: 'SHA256SUMS',
    })
    expect(err).toBe('')
    expect(status).toBe(0)
    const app = 'codesign --force --options runtime --timestamp --entitlements electron/launcher.entitlements --keychain k --sign Developer ID Application: Someone Walnut.app'
    expect(said.filter((l) => !l.includes('--verify'))).toEqual([
      ...INSTALLED,
      `package x64 0.6.99 feed=${FEED}`, 'check --app Walnut.app --edition chromium --version 0.6.99',
      'finish Developer ID Application: Someone keychain=k timestamp=1', app,
      'carry', app,
      'build-demo.sh Developer ID Application: Someone', 'build-demo.sh Developer ID Application: Someone', 'build-safari-extension.sh Developer ID Application: Someone', app,
      'dmg Walnut-Chromium-x64.dmg', 'check --dmg Walnut-Chromium-x64.dmg --version 0.6.99', 'codesign --force --timestamp --keychain k --sign Developer ID Application: Someone Walnut-Chromium-x64.dmg',
    ])
  })

  it('without an identity signs all of it ad hoc', () => {
    const { status, said } = build('build-release.sh', { WALNUT_APP_EDITION: 'chromium', WALNUT_APP_VERSION: '0.6.99' })
    expect(status).toBe(0)
    expect(said.filter((l) => !l.startsWith('check')).slice(0, 5)).toEqual([...INSTALLED, `package arm64 0.6.99 feed=${FEED}`, 'finish - keychain= timestamp=1', 'codesign --force --sign - Walnut.app'])
  })

  it('a local build has no feed, and its Demo is in before the app is signed', () => {
    const { status, said } = build('build.sh', { WALNUT_APP_REPLACES: '1' })
    expect(status).toBe(0)
    const made = [...INSTALLED, 'package arm64 1.0 feed=', 'build-demo.sh -']
    const signings = (lines: string[]): string[] => lines.filter((l) => !l.startsWith('codesign -dvvv'))
    expect(signings(said)).toEqual([...made, 'finish - keychain= timestamp='])
    // With no app installed here: the first certificate macOS takes, as for the Swift app.
    const IDENTITIES = '  1) AA "Developer ID Application: Revoked"\n  2) BB "Apple Development: Someone"\n  3) CC "Apple Development: Another"'
    expect(signings(build('build.sh', { WALNUT_APP_REPLACES: '1', IDENTITIES }).said)).toEqual([
      ...made, 'finish Developer ID Application: Revoked keychain= timestamp=', 'finish Apple Development: Someone keychain= timestamp=',
    ])
  })

  it('one build is turned without the switch everyone gets, and a Mac that has the new app keeps it', () => {
    const made = expect.arrayContaining(['package arm64 1.0 feed='])
    expect(build('build.sh').said).toContain('the Swift app is built')
    expect(build('build.sh', { WALNUT_APP_REPLACES: '1' }).said).toEqual(made)
    const installed = temp()
    fs.mkdirSync(path.join(installed, 'Contents/Frameworks/Electron Framework.framework'), { recursive: true })
    expect(build('build.sh', { WALNUT_INSTALLED_APP: installed }).said).toEqual(made)
  })

  it('signs the Spotlight actions as a release asks: with a secure timestamp, from the release\'s keychain', () => {
    const dir = temp()
    const put = (name: string, text: string): void => { fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true }); fs.writeFileSync(path.join(dir, name), text, { mode: 0o755 }) }
    // Its one tool with a fixed place is macOS's own.
    put('native/build-intents-extension.sh', fs.readFileSync(path.join(ROOT, 'desktop/electron/native/build-intents-extension.sh'), 'utf8').replaceAll('/usr/libexec/PlistBuddy', 'PlistBuddy'))
    put('desktop/app-intents.sh', 'app_intents_swift_flags() { :; }; app_intents_metadata() { mkdir -p "$1/Contents/Resources/Metadata.appintents"; }')
    for (const t of ['xcrun', 'lipo', 'swiftc', 'PlistBuddy']) put(`bin/${t}`, '#!/bin/sh\necho x\n')
    put('bin/codesign', '#!/bin/sh\necho "$*" >> "$CALLS"\n')
    const sign = (env: Record<string, string>): string => {
      const calls = path.join(temp(), 'calls')
      const run = spawnSync('bash', [path.join(dir, 'native/build-intents-extension.sh'), path.join(dir, 'Walnut.app')], { encoding: 'utf8', env: { HOME: dir, PATH: guardedPath([path.join(dir, 'bin')], '/usr/bin:/bin'), CALLS: calls, ...env } })
      expect(run.stderr).toBe('')
      return fs.readFileSync(calls, 'utf8').replaceAll(`${dir}/`, '').trim()
    }
    const what = '--entitlements native/intents-extension.entitlements'
    const appex = 'Walnut.app/Contents/Extensions/Walnut Actions.appex'
    expect(sign({ WALNUT_SIGN_IDENTITY: 'Dev', WALNUT_SIGN_KEYCHAIN: 'k', WALNUT_SIGN_TIMESTAMP: '1' })).toBe(`--force --sign Dev ${what} --options runtime --timestamp --keychain k ${appex}`)
    expect(sign({ WALNUT_SIGN_IDENTITY: 'Dev' })).toBe(`--force --sign Dev ${what} --options runtime --timestamp=none ${appex}`)
    expect(sign({})).toBe(`--force --sign - ${what} ${appex}`)
  })

  it('stops before it signs anything when the app is not the edition asked for', () => {
    const { status, said } = build('build-release.sh', { WALNUT_APP_EDITION: 'chromium', WALNUT_APP_VERSION: '0.6.99', WRONG_EDITION: '1' })
    expect(status).not.toBe(0)
    expect(said.at(-1)).toBe('check --app Walnut.app --edition chromium --version 0.6.99')
  })

  // A release puts its certificate on the Mac between the two (.github/workflows/mac-app.yml).
  it('is built in two halves too: all that is installed and packaged comes in the first, which signs nothing', () => {
    const whole = { WALNUT_APP_VERSION: '0.6.99', WHOLE: '1' }
    const signing = { WALNUT_SIGN_IDENTITY: 'Dev', WALNUT_SIGN_KEYCHAIN: 'k', WALNUT_REQUIRE_DEVELOPER_ID: '1' }
    const [unsigned, signed] = [{ ...whole, WALNUT_APP_HALF: 'unsigned' }, { ...whole, ...signing, WALNUT_APP_HALF: 'signed' }]
    const chromium = { WALNUT_APP_EDITION: 'chromium' }
    // Both editions on one Mac, as a trial of the release makes them.
    const [s1, c1, s2, c2] = builds('build-release.sh', unsigned, { ...unsigned, ...chromium }, signed, { ...signed, ...chromium })
    for (const half of [s1, c1, s2, c2]) expect(half).toMatchObject({ status: 0, err: '' })
    expect(s1!.said).toEqual(['the Swift app is built', expect.stringMatching(/^bun build-words-back\.mjs /), 'pages made', 'check --app Walnut.app --edition swift --version 0.6.99'])
    expect(c1!.said).toEqual([...INSTALLED, `package arm64 0.6.99 feed=${FEED}`, 'check --app Walnut.app --edition chromium --version 0.6.99'])
    expect(c1!.left).toEqual(['.unsigned-chromium', '.unsigned-swift'])
    for (const { said } of [s2!, c2!]) expect(said.filter((l) => /^(bun|package|pages made|the Swift app is built)/.test(l))).toEqual([])
    expect(s2!.said).toContain('build-safari-extension.sh Dev from the pages made')
    expect(c2!.said.slice(0, 2)).toEqual(['check --app Walnut.app --edition chromium --version 0.6.99', 'finish Dev keychain=k timestamp=1'])
    expect(c2!.left).toEqual(['Walnut-Chromium.dmg', 'Walnut.app', 'Walnut.dmg'])
    // One command does the same, in the same order.
    for (const [edition, first, second] of [[{}, s1!, s2!], [chromium, c1!, c2!]] as const) {
      expect(build('build-release.sh', { ...whole, ...signing, ...edition }).said).toEqual([...first.said, ...second.said.slice(1)])
    }
  })

  it('a second half with no first one, or an unknown half, makes nothing', () => {
    expect(build('build-release.sh', { WALNUT_APP_HALF: 'signed' })).toMatchObject({ status: 1, said: [], err: expect.stringContaining('WALNUT_APP_HALF=unsigned first') })
    expect(build('build-release.sh', { WALNUT_APP_HALF: 'sign' })).toMatchObject({ status: 1, said: [] })
  })

  it('knows two editions, and the switch for one\'s own Mac never decides a release', () => {
    expect(build('build-release.sh', { WALNUT_APP_EDITION: 'electron' })).toMatchObject({ status: 1, said: [] })
    for (const edition of ['', 'swift']) expect(build('build-release.sh', { WALNUT_APP_EDITION: edition, WALNUT_APP_REPLACES: '1' }).said).toEqual(['the Swift app is built'])
  })

  it.each(['build-release.sh', 'build.sh'])('%s builds the Swift app unless it is asked for the other', (script) => {
    expect(build(script).said.filter((l) => !l.startsWith('codesign -dvvv'))).toEqual(['the Swift app is built'])
  })
})

it('the first-launch check finds what the app on Electron does in the archive beside its program', () => {
  const contents = path.join(temp(), 'Contents')
  const binary = path.join(contents, 'MacOS/Walnut')
  for (const d of ['MacOS', 'Resources']) fs.mkdirSync(path.join(contents, d), { recursive: true })
  fs.writeFileSync(binary, 'launcher')
  expect(upgradesCarriedRuntime(binary)).toBe(false)
  fs.writeFileSync(path.join(contents, 'Resources/app.asar'), "log('runtime_upgrade_started')")
  expect(upgradesCarriedRuntime(binary)).toBe(true)
})

it('the cask asks for the macOS the app does', () => {
  const sha256 = { arm64: 'a'.repeat(64), x64: 'b'.repeat(64) }
  expect(cask({ version: '0.7.0', sha256, minMacos: '13.0' })).toContain('depends_on macos: :ventura')
  expect(() => cask({ version: '0.7.0', sha256, minMacos: '99.0' })).toThrow('no Homebrew name for macOS 99.0')
})
