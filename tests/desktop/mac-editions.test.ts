/**
 * Two Mac apps in one release, and what keeps them apart (scripts/mac-editions.mjs). The published apps
 * update themselves from `Walnut-<arch>.dmg` without looking further, so three things must hold in every
 * file of this repository: Electron never goes under that name, no first download is pointed at the other
 * name, and no code but a person's click changes the edition. Each guard names the files that may; a new
 * one fails until it is looked at.
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { editionProblems, plistValues } from '../../scripts/check-mac-edition.mjs'
import { BUNDLE_ID, EDITIONS, editionDmgName, editionOfDmg } from '../../scripts/mac-editions.mjs'
import * as cask from '../../scripts/homebrew/cask.mjs'
import { publishedMacApps, shard } from '../../scripts/mac-app-every-version.mjs'
import { withLocalImports } from '../helpers/script-imports.js'
import { editionLegs } from '../../scripts/mac-app-legs.mjs'

const ROOT = path.resolve(import.meta.dirname, '../..')
const read = (f: string): string => fs.readFileSync(path.join(ROOT, f), 'utf8')
const dirs: string[] = []
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }) })

/** Every text file of the repository that says `words`, by git's own list. */
function saying(words: string, ...where: string[]): string[] {
  const run = spawnSync('git', ['grep', '-lIE', '--untracked', words, '--', ...where], { cwd: ROOT, encoding: 'utf8' })
  if (run.status !== 0 && run.status !== 1) throw new Error(run.stderr)
  return run.stdout.split('\n').filter(Boolean).sort()
}

/** Every line of code that says `words`, as `file: line`. A line of a comment is left out. */
function linesSaying(words: string, ...where: string[]): string[] {
  const run = spawnSync('git', ['grep', '-nIE', '--untracked', words, '--', ...where], { cwd: ROOT, encoding: 'utf8' })
  if (run.status !== 0 && run.status !== 1) throw new Error(run.stderr)
  return run.stdout.split('\n').filter(Boolean).flatMap((l) => {
    const [, file, code] = /^([^:]+):\d+:\s*(.*?)\s*$/.exec(l)!
    return /^(\/\/|\/?\*|#|<!--)/.test(code) || file.endsWith('.md') ? [] : [`${file}: ${code}`]
  })
}

/** An app folder as far as the check looks. */
function app(edition: 'swift' | 'chromium', change: Record<string, string | boolean | null> = {}, electron = edition === 'chromium'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mac-edition-'))
  dirs.push(dir)
  const at = path.join(dir, 'Walnut.app')
  const info: Record<string, string | boolean | null> = {
    CFBundleIdentifier: BUNDLE_ID, CFBundleShortVersionString: '0.7.0', LSMinimumSystemVersion: EDITIONS[edition].minMacos, WalnutSaysItStarted: true,
    WalnutEdition: edition === 'chromium' ? 'chromium' : null, ...change,
  }
  const rows = Object.entries(info).filter(([, v]) => v !== null).map(([k, v]) => `<key>${k}</key>${typeof v === 'string' ? `<string>${v}</string>` : `<${v}/>`}`)
  const nested = '<key>CFBundleURLTypes</key><array><dict><key>CFBundleShortVersionString</key><string>9</string></dict></array>'
  fs.mkdirSync(path.join(at, 'Contents/Resources'), { recursive: true })
  fs.writeFileSync(path.join(at, 'Contents/Info.plist'), `<?xml version="1.0"?>\n<plist version="1.0">\n<dict>\n${nested}\n${rows.join('\n')}\n</dict>\n</plist>\n`)
  fs.writeFileSync(path.join(at, 'Contents/Resources/apply-update.sh'), '')
  if (edition === 'swift') fs.writeFileSync(path.join(at, 'Contents/Resources/words-back.js'), 'made up')
  if (electron) fs.mkdirSync(path.join(at, 'Contents/Frameworks/Electron Framework.framework'), { recursive: true })
  return at
}
const CPU = { arm64: [0x0c, 0, 0, 1], x64: [0x07, 0, 0, 1] }
/** The same app, with a program and a carried Walnut for one kind of Mac, or a universal program. */
function built(edition: 'swift' | 'chromium', carried: 'arm64' | 'x64', program: 'arm64' | 'x64' | 'both'): string {
  const at = app(edition)
  const release = path.join(at, 'Contents/Resources/release/v0.7.0')
  fs.mkdirSync(release, { recursive: true })
  fs.writeFileSync(path.join(release, `walnut-0.7.0-darwin-${carried}`), '')
  const file = path.join(at, 'Contents', edition === 'swift' ? 'MacOS/Walnut' : 'Frameworks/Electron Framework.framework/Electron Framework')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const big = (n: number) => [0, 0, 0, n]
  const row = (arch: 'arm64' | 'x64') => [...CPU[arch].toReversed(), ...big(0), ...big(0), ...big(0), ...big(0)]
  fs.writeFileSync(file, Buffer.from(program === 'both' ? [0xca, 0xfe, 0xba, 0xbe, ...big(2), ...row('x64'), ...row('arm64')] : [0xcf, 0xfa, 0xed, 0xfe, ...CPU[program]]))
  return at
}

describe('the check of a finished app', () => {
  const problems = (at: string, edition: string) => editionProblems(at, { edition, version: '0.7.0' })

  it('takes each edition under its own name, and neither under the other\'s', () => {
    expect(problems(app('swift'), 'swift')).toEqual([])
    expect(problems(app('chromium'), 'chromium')).toEqual([])
    expect(problems(app('chromium'), 'swift')).toEqual(['WalnutEdition is chromium, not absent', 'LSMinimumSystemVersion is 15.0, not 12.0', 'it holds Electron', 'it takes in no unsent words: no Contents/Resources/words-back.js'])
    expect(problems(app('swift'), 'chromium')).toEqual(['WalnutEdition is missing, not chromium', 'LSMinimumSystemVersion is 12.0, not 15.0', 'it holds no Electron'])
  })

  it.each([
    ['Electron alone', app.bind(null, 'swift', {}, true)], ['a newer macOS alone', () => app('swift', { LSMinimumSystemVersion: '13.0' })],
    ['another id', () => app('swift', { CFBundleIdentifier: 'dev.openwalnut.walnut-preview' })], ['another version', () => app('swift', { CFBundleShortVersionString: '0.6.9' })],
    ['a Swift app that leaves the unsent words of the other one behind', () => { const at = app('swift'); fs.writeFileSync(path.join(at, 'Contents/Resources/words-back.js'), ''); return at }],
    ['one that never says it started', () => app('swift', { WalnutSaysItStarted: false })],
  ])('refuses %s', (_what, make) => { expect(problems(make(), 'swift')).toHaveLength(1) })

  it('holds what is in it against the Mac its DMG is named for', () => {
    const on = (at: string, edition: string, arch: string) => editionProblems(at, { edition, version: '0.7.0', arch })
    expect(on(built('swift', 'arm64', 'both'), 'swift', 'arm64')).toEqual([])
    expect(on(built('chromium', 'x64', 'x64'), 'chromium', 'x64')).toEqual([])
    expect(on(built('swift', 'arm64', 'both'), 'swift', 'x64')).toEqual(['the Walnut it carries is for arm64, not x64'])
    expect(on(built('chromium', 'x64', 'arm64'), 'chromium', 'x64')).toEqual(['Frameworks/Electron Framework.framework/Electron Framework is built for arm64, not x64'])
    expect(on(app('swift'), 'swift', 'x64')).toEqual(['the Walnut it carries is for no Mac, not x64', 'MacOS/Walnut is built for nothing, not x64'])
  })

  it('from a folder with a space in its name, and by a link: it still judges', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mac edition '))
    dirs.push(dir)
    for (const f of withLocalImports(['check-mac-edition.mjs'])) {
      fs.mkdirSync(path.dirname(path.join(dir, 'a b', f)), { recursive: true })
      fs.copyFileSync(path.join(ROOT, 'scripts', f), path.join(dir, 'a b', f))
    }
    fs.symlinkSync(path.join(dir, 'a b'), path.join(dir, 'link'))
    for (const at of ['a b', 'link']) {
      const run = spawnSync(process.execPath, [path.join(dir, at, 'check-mac-edition.mjs'), '--app', app('chromium'), '--edition', 'swift', '--version', '0.7.0'], { encoding: 'utf8' })
      expect([at, run.status]).toEqual([at, 1])
    }
  })

  it('as a program: judges a DMG by its own name, and exits 1 or 2 with the reason', () => {
    const run = (...args: string[]) => spawnSync(process.execPath, [path.join(ROOT, 'scripts/check-mac-edition.mjs'), ...args], { encoding: 'utf8' })
    expect(run('--app', app('swift'), '--edition', 'swift', '--version', '0.7.0')).toMatchObject({ status: 0, stdout: 'Walnut.app: the swift edition, 0.7.0\n' })
    const wrong = run('--app', app('chromium'), '--edition', 'swift', '--version', '0.7.0')
    expect(wrong.status).toBe(1)
    expect(wrong.stderr).toContain('it holds Electron')
    expect(run('--dmg', 'Walnut-arm64.dmg', '--edition', 'chromium', '--version', '0.7.0').status).toBe(2)
    expect(run('--dmg', 'Other-arm64.dmg', '--version', '0.7.0').stderr).toContain('not the name of a Mac app')
  })

  it('reads the Info.plist that build-release.sh writes', () => {
    const plist = /cat > "\$CONTENTS\/Info\.plist" << 'EOF'\n([\s\S]*?)\nEOF/.exec(read('desktop/build-release.sh'))![1]
    expect(plistValues(plist)).toMatchObject({ CFBundleIdentifier: BUNDLE_ID, LSMinimumSystemVersion: EDITIONS.swift.minMacos, WalnutSaysItStarted: true })
    expect(plistValues(plist).WalnutEdition).toBeUndefined()
  })
})

it('one table: the names, the ids and the macOS of the Swift updater, the cask and this one', () => {
  const machine = read('desktop/AppUpdateMachine.swift')
  expect(/var dmgPart: String \{ self == \.swift \? "([^"]*)" : "([^"]*)" \}/.exec(machine)?.slice(1)).toEqual([EDITIONS.swift.part, EDITIONS.chromium.part])
  expect(/var minMacos: String \{ self == \.swift \? "([^"]*)" : "([^"]*)" \}/.exec(machine)?.slice(1)).toEqual([EDITIONS.swift.minMacos, EDITIONS.chromium.minMacos])
  expect(cask.BUNDLE_ID).toBe(BUNDLE_ID)
  for (const { arch } of cask.DMG_ARCHES) {
    expect(cask.dmgName(arch)).toBe(editionDmgName('swift', arch))
    for (const edition of ['swift', 'chromium']) expect(editionOfDmg(editionDmgName(edition, arch))).toEqual({ edition, arch })
  }
})

describe('Electron never goes under the old name', () => {
  it('only these files build it in the installed app\'s place, or name an edition to build', () => {
    expect(saying('WALNUT_APP_REPLACES|WALNUT_APP_EDITION|electron_app ', ':!tests', ':!docs/plan')).toEqual([
      'desktop/README.md', 'desktop/build-release.sh', 'desktop/build.sh',
      'desktop/electron/README.md', 'desktop/electron/build.mjs', 'desktop/electron/finish-mac.sh', 'desktop/electron/make-app.sh', 'desktop/electron/package-mac.mjs', 'desktop/electron/src/flavor.ts',
      'docs/reference/releasing.md', 'scripts/test-desktop-electron.sh',
    ])
  })

  it('a DMG is made by the release build only, which names it by its edition and checks it', () => {
    // Every tool that writes one, and of hdiutil every word but the two that open and close one.
    const makes = linesSaying('hdiutil|make_dmg|create-dmg|dmgbuild|mkisofs|genisoimage|xorriso|installer-dmg|newfs_hfs', ':!tests', ':!docs')
      .filter((l) => !/hdiutil['"]?[\s,(["']+(attach|detach)\b/.test(l))
    expect(makes).toEqual([
      'desktop/build-release.sh: make_dmg "$APP_NAME" "$DMG_TEMP" "$DMG_OUT"',
      'desktop/make-dmg.sh: make_dmg() {',
      expect.stringMatching(/^desktop\/make-dmg\.sh: if hdiutil create -volname "\$volname"/),
      ...['try \\$try', 'the folder holds'].map((words) => expect.stringMatching(new RegExp(`^desktop/make-dmg\\.sh: echo "make_dmg: ${words}`))),
      expect.stringMatching(/^scripts\/desktop-update-e2e\.mjs: const makeDmg = /),
    ])
    const build = read('desktop/build-release.sh')
    expect(build).toContain('unset WALNUT_APP_REPLACES')
    expect([...build.matchAll(/DMG_OUT="([^"]*)"/g)].map((m) => m[1])).toEqual(['$SCRIPT_DIR/$DMG_NAME.dmg', '$SCRIPT_DIR/$DMG_NAME-$CARRIED_ARCH.dmg'])
    // The app before the first signature, the file before its own.
    expect(build.indexOf('check_edition --app')).toBeLessThan(build.indexOf('sign_app "$ID"'))
    expect(build.indexOf('check_edition --dmg "$DMG_OUT"')).toBeGreaterThan(build.indexOf('make_dmg "$APP_NAME"'))
    expect(build.indexOf('check_edition --dmg "$DMG_OUT"')).toBeLessThan(build.indexOf('--sign "$SIGNED_WITH" "$DMG_OUT"'))
  })
})

it('no first download is pointed at the other name: only these files say it', () => {
  // The READMEs, the site, the cask and the guides are where a person downloads for the first time.
  expect(saying('Walnut-Chromium|Chromium-(arm64|x64|\\$|<arch>)', ':!tests')).toEqual([
    'desktop/AppUpdateMachine.swift', 'desktop/README.md', 'desktop/build-release.sh', 'docs/reference/releasing.md',
    'scripts/check-mac-edition.mjs', 'scripts/desktop-update-e2e.mjs',
  ])
})

describe('only a person\'s click changes the edition', () => {
  /** The lines without what follows the call: enough to see a new one, in these files or any other. */
  const calls = linesSaying('(download|change)Edition\\b', ':!tests', ':!docs').map((l) => l.slice(0, l.search(/(download|change)Edition\b/)) + /(download|change)Edition\b/.exec(l)![0])

  it('these lines ask for it, and no other: not a check, not a timer, not an update', () => {
    expect(calls).toEqual([
      'desktop/AppUpdateBridge.swift: case "downloadEdition', 'desktop/AppUpdateBridge.swift: updater.downloadEdition',
      'desktop/AppUpdateBridge.swift: case "install", "changeEdition', 'desktop/AppUpdateBridge.swift: if op == "changeEdition',
      // Each waits for the check that runs, and then calls itself.
      ...['download', 'change'].flatMap((w) => [`desktop/AppUpdater.swift: func ${w}Edition`, `desktop/AppUpdater.swift: if afterCheck({ [weak self] in self?.${w}Edition`]),
      'desktop/electron/native/launcher/AppCore.swift: case "downloadEdition', 'desktop/electron/native/launcher/AppCore.swift: case "changeEdition',
      "desktop/electron/src/server/change.ts: return deps.run('changeEdition", "desktop/electron/src/server/change.ts: const got = await deps.run('downloadEdition",
      expect.stringContaining('desktop/electron/src/server/core.ts: export type UpdateOp = '),
      expect.stringContaining("desktop/electron/src/server/update.ts: case 'getState': "), "desktop/electron/src/server/update.ts: case 'install': case 'changeEdition",
      expect.stringContaining('scripts/test-desktop-update-windows.sh: '),
      'web/src/components/settings/MacEditionRow.tsx: return appUpdateBridge.changeEdition', "web/src/components/settings/MacEditionRow.tsx: if (other.step !== 'downloaded') { await run('download', appUpdateBridge.downloadEdition",
      'web/src/hooks/useAppUpdate.ts: downloadEdition', 'web/src/hooks/useAppUpdate.ts: changeEdition',
    ])
  })

  it('in the app on Chromium: the menu item, or a test\'s file in place of a press', () => {
    const at = 'desktop/electron/src/server/change.ts'
    expect(linesSaying('\\b(press|fromMenu)\\(|: press\\b|=> press\\b', at)).toEqual([
      `${at}: async function fromMenu(): Promise<void> {`,
      expect.stringContaining(`${at}: const press = (): void => void fromMenu()`),
      `${at}: const look = setInterval(() => { if (fs.existsSync(file)) { clearInterval(look); press() } }, 500)`,
      `${at}: enabled: !loading, click: press,`,
    ])
    expect(linesSaying('GO_BACK', 'desktop/electron/src')).toEqual(['desktop/electron/src/server/update.ts: pressFile: BACKGROUND ? process.env.WALNUT_DESKTOP_E2E_GO_BACK : undefined,'])
    expect(linesSaying('change\\.swap\\(', 'desktop/electron/src')).toHaveLength(1)
  })

  it('in the page: the one row, from its button', () => {
    const row = read('web/src/components/settings/MacEditionRow.tsx')
    expect(row).not.toMatch(/setTimeout|setInterval/)
    expect(row.match(/\b(press|restart)\(.*/g)).toEqual(['restart(work.allChecked, work.otherWindows);', 'press(); }}', 'restart(true, otherWindows); }} />}'])
    // Its one effect only knows whether the row is still on the screen.
    expect(row.match(/useEffect\(.*/g)).toEqual(['useEffect(() => { here.current = true; return () => { here.current = false; }; }, []);'])
    expect(saying('MacEditionRow', 'web/src')).toEqual(['web/src/components/settings/MacEditionRow.tsx', 'web/src/components/settings/sections/GeneralSection.tsx'])
  })

  it('in the updater: a check and an update name this app\'s own edition', () => {
    const swift = read('desktop/AppUpdater.swift')
    const part = (from: string, to: string): string => swift.slice(swift.indexOf(from), swift.indexOf(to, swift.indexOf(from)))
    expect(part('    func configure()', '    // MARK: - Check')).not.toMatch(/Edition\(/)
    expect(part('    func download(done:', '    func downloadEdition')).toContain('edition: edition)')
    expect(part('    func install(done:', '    func changeEdition')).toContain('edition: edition)')
    expect(swift.match(/other\.edition\)/g)).toHaveLength(3)
    // What starts a download or a swap, wherever it is: one line in each of the four.
    expect(swift.match(/^ +(fetch|swap)\(.*/gm)!.map((l) => l.trim().split(' {')[0])).toEqual([
      'fetch(Wanted(version: version, edition: edition))', 'fetch(Wanted(version: version, edition: other.edition))',
      'swap(wanted, stage: stage, done: done)', 'swap(wanted, stage: stage, done:',
    ])
  })
})

describe('what a release still needs, and what it is tried from', () => {
  const up = (...names: string[]) => names.map((name) => ({ name, state: 'uploaded' }))

  it('an edition that is attached is not built again', () => {
    expect(editionLegs(up('Walnut-arm64.dmg', 'Walnut-x64.dmg', 'Walnut-Chromium-x64.dmg'))).toEqual([{ arch: 'arm64', os: 'macos-26', oldest: 'macos-15', swift: false, chromium: true }])
    expect(editionLegs([{ name: 'Walnut-arm64.dmg', state: 'starter' }]).map((l) => [l.swift, l.chromium])).toEqual([[true, true], [true, true]])
    expect(editionLegs(up('Walnut-arm64.dmg'), true)).toHaveLength(2)
  })

  it('every published version with a DMG for that Mac, each in one shard', () => {
    const rel = (v: string, names = ['Walnut-arm64.dmg'], more = {}) => ({ tag_name: v, assets: names.map((name) => ({ name })), ...more })
    const releases = [rel('v0.7.0'), rel('v0.6.10'), rel('v0.6.9'), rel('v0.6.11', ['Walnut-x64.dmg']), rel('v0.6.12', undefined, { draft: true }), rel('v0.6.13-nightly.1'), rel('v0.6.20')]
    const all = publishedMacApps(releases, '0.7.0', 'arm64')
    expect(all).toEqual(['0.6.9', '0.6.10', '0.6.20'])
    expect([...shard(all, '1/2'), ...shard(all, '2/2')].sort()).toEqual([...all].sort())
    expect(shard(all, '2/2')).toEqual(['0.6.10'])
    expect(() => shard(all, '3/2')).toThrow('not a shard')
  })
})

it('a script asks whether it is the program that was started by its real file, never by a URL as text', () => {
  // `file://` + a path, or a URL's pathname, is another text once there is a space: the script then does nothing and ends with 0.
  expect(linesSaying('argv\\[1\\].*(\\.pathname|file://)|(\\.pathname|file://).*argv\\[1\\]', '*.mjs', '*.cjs', '*.js', '*.ts', '*.tsx', ':!tests/desktop/mac-editions.test.ts')
    // Bun answers `import.meta.main` itself, so what follows `??` there is never asked.
    .filter((l) => !l.includes('import.meta.main ??'))).toEqual([])
})
