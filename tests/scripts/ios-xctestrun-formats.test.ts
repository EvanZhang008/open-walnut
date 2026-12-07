/**
 * A script that edits a `.xctestrun` reads both of its formats.
 *
 * 2026-12-07: the iOS share proof video's first run on a GitHub macOS runner (ios-share-video.yml)
 * built fine, then stopped at "no UI test target" in run-share-ui.sh: that Xcode wrote the
 * `.xctestrun` in its first format (one top-level dict per test target), while the script read only
 * the second (TestConfigurations > TestTargets). run-ui-tests.sh already read both.
 *
 * The class: every script that finds test targets in a `.xctestrun`. Each one that reads the second
 * format reads the first too (a new one fails here), and run-share-ui.sh's opt-in reaches the UI
 * target in either.
 */
import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../..')
const tracked = execFileSync('git', ['ls-files', 'ios-native', 'scripts', '.github'], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter(Boolean)
const readers = tracked.filter((f) => /\.(sh|py|mjs|ts|ya?ml)$/.test(f) && fs.readFileSync(path.join(ROOT, f), 'utf8').includes('TestConfigurations'))

/** A plist dict of a test target, by its blueprint name. */
const target = (name: string) => `<dict><key>BlueprintName</key><string>${name}</string><key>EnvironmentVariables</key><dict/></dict>`
const plist = (body: string) => `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict>${body}</dict></plist>\n`
const V1 = plist(`<key>WalnutTests</key>${target('WalnutTests')}<key>WalnutUITests</key>${target('WalnutUITests')}<key>__xctestrun_metadata__</key><dict><key>FormatVersion</key><integer>1</integer></dict>`)
const V2 = plist(`<key>TestConfigurations</key><array><dict><key>TestTargets</key><array>${target('WalnutTests')}${target('WalnutUITests')}</array></dict></array><key>__xctestrun_metadata__</key><dict><key>FormatVersion</key><integer>2</integer></dict>`)

/** run-share-ui.sh's own Python that writes the opt-in copy, as the script runs it. */
function shareOptIn(xctestrun: string): string {
  const src = fs.readFileSync(path.join(ROOT, 'ios-native/tests/ui/run-share-ui.sh'), 'utf8')
  const py = /<<'PY' \|\|[^\n]*\n([\s\S]*?)\nPY\n/.exec(src)?.[1]
  expect(py, 'run-share-ui.sh writes the opt-in with a quoted PY heredoc').toBeTruthy()
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xctestrun-'))
  try {
    fs.writeFileSync(path.join(dir, 'in.xctestrun'), xctestrun)
    fs.writeFileSync(path.join(dir, 'optin.py'), py!)
    execFileSync('python3', ['-I', path.join(dir, 'optin.py'), path.join(dir, 'in.xctestrun'), path.join(dir, 'out.xctestrun')])
    return fs.readFileSync(path.join(dir, 'out.xctestrun'), 'utf8')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

describe('a .xctestrun is read in both of its formats', () => {
  it('every script that reads the second format reads the first too', () => {
    expect(readers).toEqual(expect.arrayContaining(['ios-native/tests/ui/run-share-ui.sh', 'ios-native/tests/ui/run-ui-tests.sh']))
    const v2Only = readers.filter((f) => !/doc\.items\(\)/.test(fs.readFileSync(path.join(ROOT, f), 'utf8')))
    expect(v2Only, 'also read the top-level target dicts of a FormatVersion 1 file').toEqual([])
  })

  it.each([['first', V1], ['second', V2]])('run-share-ui.sh opts the UI target in, in the %s format, and only it', (_format, xctestrun) => {
    const out = shareOptIn(xctestrun)
    expect(out.match(/WALNUT_UITEST_ALLOW_SPRINGBOARD_LAUNCH/g)).toHaveLength(2) // EnvironmentVariables and TestingEnvironmentVariables
    const ui = out.indexOf('WalnutUITests')
    const unit = out.indexOf('<string>WalnutTests</string>')
    expect(ui).toBeGreaterThan(-1)
    expect(unit).toBeGreaterThan(-1)
    // The unit target's dict comes first in both fixtures and carries no opt-in.
    expect(out.slice(unit, ui)).not.toContain('WALNUT_UITEST_ALLOW_SPRINGBOARD_LAUNCH')
  })
})
