/**
 * scripts/build-extension.mjs: the two manifests (what each browser needs, and no permission
 * beyond what the extension uses), and the zip it writes reads back byte for byte. Plus the
 * name a connected extension gets in Settings (browser-pair.ts extensionDeviceName).
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { inflateRawSync } from 'node:zlib'
// @ts-expect-error a plain .mjs script with no types
import { manifestFor, writeZip, SAFARI_LACKS } from '../../scripts/build-extension.mjs'
import { extensionDeviceName } from '../../src/web/routes/browser-pair'

describe('extension manifests', () => {
  it('Chrome runs a service worker, Firefox an event page with its gecko id', () => {
    const c = manifestFor('chrome')
    const f = manifestFor('firefox')
    expect(c.manifest_version).toBe(3)
    expect(c.background).toEqual({ service_worker: 'background.js' })
    expect(c.browser_specific_settings).toBeUndefined()
    expect(f.background).toEqual({ scripts: ['background.js'] })
    expect(f.browser_specific_settings.gecko.id).toMatch(/@/)
    expect(f.browser_specific_settings.gecko.strict_min_version).toBe('140.0') // the built-in data consent (140); host permissions granted at install (128)
    // What Firefox's install prompt lists as sent out of the browser (to the person's own Walnut).
    expect(f.browser_specific_settings.gecko.data_collection_permissions.required).toEqual(expect.arrayContaining(['authenticationInfo', 'websiteContent', 'browsingActivity']))
    expect(f.browser_specific_settings.gecko.data_collection_permissions.required).not.toContain('none')
    expect(c.version).toMatch(/^\d+(\.\d+){0,3}$/)
  })

  it('asks for storage, alarms, the context menu, downloads, the clipboard, idle and web pages, the debugger as required in Chrome, and exposes only the two framed pages', () => {
    for (const b of ['chrome', 'firefox']) {
      const m = manifestFor(b)
      expect(m.permissions).toEqual(['storage', 'alarms', 'contextMenus', 'scripting', 'downloads', 'clipboardRead', 'clipboardWrite', 'idle', ...(b === 'chrome' ? ['sidePanel', 'offscreen', 'tabGroups', 'debugger'] : [])])
      // 2026-11-09: required in Chrome, so a copy Walnut set up (unpacked) holds it after its next
      // reload with no prompt; Firefox gives extensions no debugger. Nothing is optional any more.
      expect(m.permissions.includes('debugger')).toBe(b === 'chrome')
      expect(m.optional_permissions).toBeUndefined()
      expect(m.host_permissions).toEqual(['<all_urls>'])
      expect(m.web_accessible_resources).toEqual([{ resources: ['menu.html', 'savebar.html'], matches: ['http://*/*', 'https://*/*'] }])
      expect(m.content_scripts[0].all_frames).toBe(true)
    }
  })
})

/**
 * What Safari supports, checked against Xcode 27's safari-web-extension-converter (2026-12-16: it
 * listed clipboardRead, downloads, idle and sidebar_action as unsupported and nothing else). A
 * permission or key new to the Safari manifest fails here until someone checks Safari has it.
 */
const SAFARI_PERMISSIONS = ['storage', 'alarms', 'contextMenus', 'scripting', 'clipboardWrite']
const SAFARI_KEYS = ['manifest_version', 'name', 'short_name', 'version', 'version_name', 'description', 'icons', 'action', 'background',
  'content_scripts', 'permissions', 'host_permissions', 'web_accessible_resources', 'commands', 'browser_specific_settings']

describe('the Safari manifest (the Mac app carries it, desktop/build-safari-extension.sh)', () => {
  it('runs an event page and asks only for what Safari has', () => {
    const s = manifestFor('safari', 'abc')
    expect(s.background).toEqual({ scripts: ['background.js'], persistent: false })
    expect(s.browser_specific_settings).toEqual({ safari: { strict_min_version: '16.4' } })
    for (const p of s.permissions) expect(SAFARI_PERMISSIONS, `Safari permission ${p}`).toContain(p)
    for (const k of Object.keys(s)) expect(SAFARI_KEYS, `Safari manifest key ${k}`).toContain(k)
    for (const p of SAFARI_LACKS) expect(s.permissions).not.toContain(p)
    expect(s.sidebar_action).toBeUndefined()
    expect(s.side_panel).toBeUndefined()
  })

  it('fills the same pages as Chrome and Firefox: content scripts, the framed pages and the toolbar popup', () => {
    const s = manifestFor('safari', 'abc')
    const f = manifestFor('firefox', 'abc')
    expect(s.content_scripts).toEqual(f.content_scripts)
    expect(s.web_accessible_resources).toEqual(f.web_accessible_resources)
    expect(s.host_permissions).toEqual(['<all_urls>'])
    expect(s.action.default_popup).toBe('popup-ask.html')
    expect(s.commands).toEqual(f.commands)
  })

  it('both Mac app builds put it in before the app\'s last signature, as a sandboxed Safari web extension', () => {
    const read = (f: string) => fs.readFileSync(path.resolve(__dirname, '../../', f), 'utf8')
    for (const f of ['desktop/build.sh', 'desktop/build-release.sh']) {
      const text = read(f)
      const at = text.indexOf('build-safari-extension.sh')
      expect(at, f).toBeGreaterThan(0)
      // The app is signed again after it (the last codesign of the bundle comes later).
      expect(text.lastIndexOf('codesign --force'), f).toBeGreaterThan(at)
    }
    const sh = read('desktop/build-safari-extension.sh')
    expect(sh).toContain('<string>com.apple.Safari.web-extension</string>')
    expect(sh).toContain('<string>$APP_ID.safari-extension</string>')
    expect(sh).toContain('WalnutSafariExtension.SafariWebExtensionHandler')
    expect(sh).toContain('-module-name WalnutSafariExtension')
    // Built from the checkout every time (a copy left in dist/ by an older build would ship stale
    // pages), with node_modules installed first in a release checkout, which has none.
    expect(sh).not.toMatch(/if \[ ! -f "\$EXT_SRC\/manifest\.json" \]/)
    expect(sh).toContain('install --frozen-lockfile')
    // The timestamp only where the release asks for it: a local build signs offline.
    expect(read('desktop/build-release.sh')).toMatch(/WALNUT_SIGN_TIMESTAMP=1 [^\n]*build-safari-extension\.sh/)
    expect(read('desktop/build.sh')).not.toMatch(/WALNUT_SIGN_TIMESTAMP=1 [^\n]*build-safari-extension\.sh/)
    expect(read('desktop/safari-extension/safari-extension.entitlements')).toMatch(/com\.apple\.security\.app-sandbox<\/key>\s*<true\/>/)
  })
})

describe('the side panel', () => {
  it('is Chrome\'s side panel and Firefox\'s sidebar, the same page, never framed into a site', () => {
    const c = manifestFor('chrome')
    const f = manifestFor('firefox')
    expect(c.side_panel).toEqual({ default_path: 'sidepanel.html' })
    expect(c.sidebar_action).toBeUndefined()
    expect(f.sidebar_action.default_panel).toBe('sidepanel.html')
    expect(f.sidebar_action.open_at_install).toBe(false)
    expect(f.side_panel).toBeUndefined()
    for (const m of [c, f]) expect(m.web_accessible_resources[0].resources).not.toContain('sidepanel.html')
  })
})

describe('the toolbar popup', () => {
  it('opens on Ask (popup-ask.html runs the side panel page); popup.html stays the vault popup it falls back to', () => {
    for (const b of ['chrome', 'firefox']) expect(manifestFor(b).action.default_popup).toBe('popup-ask.html')
    const src = fs.readFileSync(path.resolve(__dirname, '../../scripts/build-extension.mjs'), 'utf8')
    expect(src).toMatch(/'popup-ask': \{ body: 'sidepanel askpop', html: 'panel askpop', script: 'sidepanel' \}/)
    expect(src).toMatch(/\bpopup: \{/)
  })
})

describe('writeZip', () => {
  it('writes a zip whose entries read back as the files', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zip-src-'))
    fs.mkdirSync(path.join(dir, 'icons'))
    fs.writeFileSync(path.join(dir, 'manifest.json'), '{"a":1}\n')
    fs.writeFileSync(path.join(dir, 'icons', '16.png'), Buffer.from([0, 1, 2, 3, 255]))
    const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'zip-out-')), 'x.zip')
    writeZip(dir, out)
    const buf = fs.readFileSync(out)
    const got: Record<string, Buffer> = {}
    let off = 0
    while (buf.readUInt32LE(off) === 0x04034b50) {
      const size = buf.readUInt32LE(off + 18)
      const nameLen = buf.readUInt16LE(off + 26)
      const name = buf.subarray(off + 30, off + 30 + nameLen).toString('utf8')
      const data = buf.subarray(off + 30 + nameLen, off + 30 + nameLen + size)
      got[name] = inflateRawSync(data)
      off += 30 + nameLen + size
    }
    expect(Object.keys(got).sort()).toEqual(['icons/16.png', 'manifest.json'])
    expect(got['manifest.json'].toString()).toBe('{"a":1}\n')
    expect([...got['icons/16.png']]).toEqual([0, 1, 2, 3, 255])
    // The end record counts both entries.
    expect(buf.readUInt16LE(buf.length - 22 + 10)).toBe(2)
  })
})

describe('extensionDeviceName', () => {
  it('names the browser and the computer', () => {
    expect(extensionDeviceName('Mac Chrome')).toBe('Walnut extension (Chrome on Mac)')
    expect(extensionDeviceName('Windows Firefox')).toBe('Walnut extension (Firefox on Windows)')
    expect(extensionDeviceName('Android phone Chrome')).toBe('Walnut extension (Chrome on Android phone)')
    expect(extensionDeviceName('Browser')).toBe('Walnut extension')
  })
})
