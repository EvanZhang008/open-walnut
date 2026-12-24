/**
 * The Electron app's two extensions (Shortcuts and Spotlight actions, Safari) are built on a Mac by
 * desktop/electron/finish-mac.sh from files package-mac.mjs puts beside it. This checks, without a
 * Mac, what a wrong edit would break in silence: only the app that takes the installed one's place
 * gets them, under today's ids and type names, which the user's quick keys and shortcuts name.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { quotedStrings } from '../helpers/source-literals.js'

const DESKTOP = path.resolve(import.meta.dirname, '../../desktop')
const read = (f: string) => fs.readFileSync(path.join(DESKTOP, f), 'utf8')

describe('the extensions of the Electron app', () => {
  const finish = read('electron/finish-mac.sh')
  const pack = read('electron/package-mac.mjs')
  const build = read('electron/native/build-intents-extension.sh')
  const intents = read('WalnutIntents.swift')

  it('are built only for the app that takes the installed one\'s place, and before the app is signed', () => {
    const block = /^if \[ "\$\(plutil -extract replacesInstalledApp raw -o - "\$HERE\/flavor\.json"\)" = true \]; then\n([\s\S]*?)^fi$/m.exec(finish)
    expect(block?.[1]).toContain('build-intents-extension.sh')
    expect(block?.[1]).toContain('build-safari-extension.sh')
    expect(finish.replace(block![0], '')).not.toMatch(/-extension\.sh/)
    expect(block!.index).toBeLessThan(finish.lastIndexOf('codesign "${OPTIONS[@]}"'))
  })

  it('leave the Safari one out of a test copy: Safari shows a dialog that blocks it when a copy goes', () => {
    const at = finish.indexOf('build-safari-extension.sh"')
    const asked = finish.lastIndexOf('if { [ "$TEST_COPY" != true ] && [ "${WALNUT_NO_SAFARI_EXTENSION:-}" != 1 ]; } || [ "${WALNUT_TEST_SAFARI_EXTENSION:-}" = 1 ]; then', at)
    expect(asked).toBeGreaterThan(0)
    expect(finish.slice(asked, at)).not.toMatch(/^ *fi$/m)
    expect(finish).toContain('TEST_COPY="$(plutil -extract WalnutTestCopy raw')
    expect(pack).toContain('WalnutTestCopy: !!testId')
  })

  it('have what they are built from beside finish-mac.sh', () => {
    const listed = /for \(const f of (\[[^\]]*'WalnutIntents\.swift'[^\]]*\])\)/.exec(pack)?.[1]
    expect(listed).toBeTruthy()
    const files = quotedStrings(listed!)
    for (const f of files) expect(fs.existsSync(path.join(DESKTOP, f)), f).toBe(true)
    for (const [, f] of `${finish}\n${build}`.matchAll(/\$(?:HERE\/desktop|DESKTOP)\/([\w.-]+)/g)) {
      if (f !== 'safari-pages') expect(files, f).toContain(f)
    }
  })

  it('carry today\'s app\'s ids, so quick keys, shortcuts and the Safari switch stay', () => {
    const today = /<key>CFBundleIdentifier<\/key>\s*<string>([^<]+)</.exec(read('build.sh'))?.[1]
    expect(today).toBe('com.local.walnut-desktop')
    const ids = (text: string) => /[rR]eplaces\w+ \? '(\w+\.[^']+)' : '([^']+)'/.exec(text)?.slice(1)
    expect(ids(pack)).toEqual([today, 'dev.openwalnut.walnut-preview'])
    expect(ids(read('electron/src/flavor.ts').replaceAll('REPLACES_INSTALLED_APP ?', 'replacesInstalledApp ?'))).toEqual(ids(pack))
    expect(read('build-safari-extension.sh')).toContain('<string>$APP_ID.safari-extension</string>')
    expect([...intents.matchAll(/^struct (\w+): (?:AppIntent|AppEntity|EntityStringQuery|AppShortcutsProvider)\b/gm)].map((m) => m[1]))
      .toEqual(['AskWalnutIntent', 'TellMainIntent', 'WalnutTaskEntity', 'WalnutTaskQuery', 'OpenWalnutTaskIntent', 'WalnutShortcuts'])
  })

  it('give both programs the same host calls', () => {
    const calls = (text: string) => [...text.slice(text.indexOf('enum WalnutIntentsHost')).matchAll(/^ {4}(?:@MainActor )?static func (\w+\([^)]*\))/gm)].map((m) => m[1])
    const app = /#if !WALNUT_INTENTS_EXTENSION\n([\s\S]*?)#endif/.exec(intents)?.[1] ?? ''
    expect(calls(app)).toEqual(['port()', 'serverRefused()', 'open(_ link: URL)'])
    expect(calls(read('electron/native/IntentsExtension.swift'))).toEqual(calls(app))
    // The one file the sandbox lets the extension read is the one it asks for.
    const allowed = /read-only<\/key>\s*<array>\s*<string>([^<]+)<\/string>\s*<\/array>/.exec(read('electron/native/intents-extension.entitlements'))?.[1]
    expect(allowed).toBeTruthy()
    expect(read('electron/native/IntentsExtension.swift')).toContain(`"${allowed}"`)
  })
})
