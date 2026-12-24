#!/usr/bin/env bun
/**
 * Builds the Walnut browser extension (packages/browser-extension) for Chrome, Firefox and Safari:
 *
 *   dist/extension/chrome/     load this with "Load unpacked"
 *   dist/extension/firefox/    load its manifest.json in about:debugging
 *   dist/extension/safari/     what the Walnut Mac app carries as its Safari extension
 *                              (desktop/build-safari-extension.sh); no zip: Safari takes
 *                              an extension only inside a signed app
 *   dist/web/static/downloads/walnut-extension-{chrome,firefox}.zip
 *                              what Settings → Passwords and /connect-extension offer
 *   dist/web/static/downloads/walnut-extension.json
 *                              { version, build }: the build those zips hold
 *
 * One source, three manifests: Chrome runs the background as a service worker, Firefox and
 * Safari as an event page (background.scripts) and Firefox needs a gecko id. Safari gets only
 * the permissions and keys it supports (SAFARI_LACKS: Xcode's converter lists the rest as
 * unsupported); the code checks for each of those APIs before it uses one. Every script is one classic file
 * (content scripts cannot be modules), so nothing is split or loaded at run time.
 *
 * Usage: bun scripts/build-extension.mjs [--out <dir>] [--no-zip]
 */
import { mkdirSync, rmSync, readFileSync, writeFileSync, readdirSync, statSync, copyFileSync } from 'node:fs'
import { join, dirname, relative, resolve, isAbsolute, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { deflateRawSync } from 'node:zlib'
import { createHash } from 'node:crypto'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const SRC = join(ROOT, 'packages/browser-extension/src')
const args = process.argv.slice(2)
const outIdx = args.indexOf('--out')
const OUT = outIdx >= 0 ? args[outIdx + 1] : join(ROOT, 'dist/extension')
const ZIP_DIR = join(ROOT, 'dist/web/static/downloads')
const zip = !args.includes('--no-zip')

const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
// A browser takes 1 to 4 dot-separated numbers only.
const version = String(pkg.version).split(/[-+]/)[0].split('.').slice(0, 4).map((n) => String(Number(n) || 0)).join('.')

// passkey-page and passkey-bridge are not in the manifest: the background registers them only while
// "Save and use passkeys" is on (bg-passkey.ts). passkey is the window that asks the person.
const ENTRIES = ['background', 'content', 'page-open-early', 'popup', 'menu', 'savebar', 'sidepanel', 'grant', 'passkey-page', 'passkey-bridge', 'passkey']
/**
 * Each page: its body class, its html class, and the script it runs (its own name's by default).
 * popup-ask.html is the toolbar popup on Ask: the side panel's page in its popup form (sidepanel.ts),
 * which shows the vault popup (popup.html) instead for a Walnut older than that.
 */
const PAGES = {
  popup: { body: 'popup' },
  menu: { body: 'menu', html: 'frame' },
  savebar: { body: 'bar', html: 'frame' },
  sidepanel: { body: 'sidepanel', html: 'panel' },
  'popup-ask': { body: 'sidepanel askpop', html: 'panel askpop', script: 'sidepanel' },
  // "Show it live" from a task's Browser view (grant-open.ts, grant.ts): the debugger asked for in
  // its one click, for a copy that lacks the permission.
  grant: { body: 'grant' },
  // A site's passkey request: Walnut's own window that asks the person (passkey.ts).
  passkey: { body: 'passkey' },
}
const SITES = ['http://*/*', 'https://*/*']
/** What Safari has no API for (Xcode 27's safari-web-extension-converter lists them): left out of its manifest. */
/**
 * What Firefox's install prompt says the extension sends out of the browser (its built-in data
 * consent, required of every new add-on on addons.mozilla.org). Mozilla counts anything handled
 * outside the add-on or the local browser, so the person's own Walnut counts too, and each kind
 * here is the core of a feature, so required: logins it fills and saves (authenticationInfo), cards
 * (financialAndPaymentInfo) and addresses (personallyIdentifyingInfo), the tabs agents work in
 * (browsingActivity), the page a question or an agent reads (websiteContent) and what an agent does
 * there (websiteActivity). Nothing goes anywhere but the Walnut the person connected.
 */
export const FIREFOX_DATA_SENT = {
  required: ['authenticationInfo', 'financialAndPaymentInfo', 'personallyIdentifyingInfo', 'browsingActivity', 'websiteContent', 'websiteActivity'],
}

export const SAFARI_LACKS = ['downloads', 'clipboardRead', 'idle']
/**
 * The agent window's own tab (agent-groups.ts): in front while every task's group is folded, so
 * the window says what it is. No script.
 */
const KEEP_WINDOW_PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Walnut keeps agents running</title>
<style>body{font:15px/1.5 -apple-system,system-ui,sans-serif;margin:48px;max-width:560px;color:#3b2f25;background:#faf7f2}h1{font-size:20px;margin:0 0 12px}@media (prefers-color-scheme:dark){body{color:#eadfd2;background:#1d1a17}}</style>
</head>
<body>
<h1>Walnut keeps agents running</h1>
<p>Chrome stops its extensions when the last window of this profile closes, and Walnut's agents then lose this browser. So while agents are on and only one other window is open, Walnut keeps this window in the Dock.</p>
<p>It goes away by itself as soon as you open another window. You can close it: agents then stop when the last window closes, until you open Chrome again.</p>
</body>
</html>
`

const AGENT_WINDOW_PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Walnut agent window</title>
<style>body{font:15px/1.5 -apple-system,system-ui,sans-serif;margin:48px;max-width:560px;color:#3b2f25;background:#faf7f2}h1{font-size:20px;margin:0 0 12px}@media (prefers-color-scheme:dark){body{color:#eadfd2;background:#1d1a17}}</style>
</head>
<body>
<h1>Walnut agent window</h1>
<p>Walnut's agents open their pages in this window. Each task's tabs sit in one tab group named walnut-&lt;task name&gt;, folded while no agent uses them.</p>
<p>It stays behind your own windows: Walnut never brings it forward. Watch a task's tabs in the task's Browser view in Walnut, or take one over from there.</p>
<p>Keep your own pages in your own windows. If you open one here, this window becomes yours: Walnut leaves it, closes this page, and moves its agents' tabs to a new window of its own.</p>
</body>
</html>
`

/**
 * `build`: the hash of what the extension runs (its scripts, pages and styles). The manifest
 * carries it in `version_name`, and walnut-extension.json beside the zips names it, so a copy
 * Walnut set up in a folder (Settings, Set up in Chrome) knows when Walnut holds a newer one
 * and reloads itself (background.ts selfUpdate): the version number alone stays the same
 * across many deploys.
 */
export function manifestFor(browser, build) {
  const m = {
    manifest_version: 3,
    name: 'Walnut',
    short_name: 'Walnut',
    version,
    ...(build ? { version_name: `${version} build ${build}` } : {}),
    description: 'Your own Walnut in the browser: a quick question about this page, agents that work here, and passwords from your vault.',
    icons: { 16: 'icons/16.png', 32: 'icons/32.png', 48: 'icons/48.png', 128: 'icons/128.png' },
    action: { default_title: 'Walnut', default_popup: 'popup-ask.html', default_icon: { 16: 'icons/16.png', 32: 'icons/32.png' } },
    background: browser === 'chrome' ? { service_worker: 'background.js' } : browser === 'safari' ? { scripts: ['background.js'], persistent: false } : { scripts: ['background.js'] },
    content_scripts: [
      { matches: SITES, js: ['content.js'], all_frames: true, run_at: 'document_idle' },
      // Before a page's own scripts: its window.open hands over to Walnut once the tab is an
      // agent's (page-open-early.ts), so a copy the page keeps from its first moment goes there too.
      ...(browser === 'chrome' ? [{ matches: SITES, js: ['page-open-early.js'], all_frames: true, match_origin_as_fallback: true, run_at: 'document_start', world: 'MAIN' }] : []),
    ],
    // alarms: agents in this browser (agent.ts) come back after the background was stopped.
    // contextMenus: "Quick question about ..." on a selection or a page, which opens the side panel.
    // downloads: an agent sees the downloads it started (agent-downloads.ts).
    // clipboardRead/Write: a copied password or code is cleared after 30 s only if it is still
    // there (bg-clipboard.ts); offscreen: Chrome writes the clipboard from an offscreen page.
    // idle: Passwords lock when the computer locks or goes idle (bg-autolock.ts).
    // tabGroups: each task's agent tabs sit in one group named walnut-<task name> (agent-groups.ts).
    // debugger (Chrome; Firefox gives extensions none): agents' real mouse and keys (agent-trusted.ts)
    // and pictures of an agent's tab Chrome does not draw (agent-live.ts), each with its switch in
    // Settings. Required, so a copy Walnut set up holds it after its next reload: Chrome grants an
    // unpacked extension's new permissions on reload with no prompt (trusted-switch.ts).
    permissions: ['storage', 'alarms', 'contextMenus', 'scripting', 'downloads', 'clipboardRead', 'clipboardWrite', 'idle',
      ...(browser === 'chrome' ? ['sidePanel', 'offscreen', 'tabGroups', 'debugger'] : [])].filter((p) => browser !== 'safari' || !SAFARI_LACKS.includes(p)),
    // Every web page (the same warning as http and https alone): a screenshot of an agent's
    // tab (captureVisibleTab) needs all URLs, so it is asked once, at install.
    host_permissions: ['<all_urls>'],
    // The in-page menu and save bar are this extension's pages framed into a site.
    web_accessible_resources: [{ resources: ['menu.html', 'savebar.html'], matches: SITES }],
    commands: {
      'fill-login': { suggested_key: { default: 'Ctrl+Shift+L', mac: 'Command+Shift+L' }, description: 'Fill the login for this page' },
    },
  }
  // Walnut beside the page (sidepanel.ts): Chrome's side panel, Firefox's sidebar. Safari has
  // neither: its toolbar popup is the same page (popup-ask.html).
  if (browser === 'chrome') m.side_panel = { default_path: 'sidepanel.html' }
  else if (browser === 'firefox') m.sidebar_action = { default_panel: 'sidepanel.html', default_title: 'Walnut', default_icon: { 16: 'icons/16.png', 32: 'icons/32.png' }, open_at_install: false }
  if (browser === 'firefox') {
    m.browser_specific_settings = { gecko: { id: 'extension@openwalnut.dev', strict_min_version: '140.0', data_collection_permissions: FIREFOX_DATA_SENT } }
  }
  // Safari 16.4: the first with storage.session, which holds the extension's vault session (an older
  // Safari skips the extension rather than run it without).
  if (browser === 'safari') m.browser_specific_settings = { safari: { strict_min_version: '16.4' } }
  return m
}

function page(name) {
  const { body: bodyClass, html: htmlClass, script = name } = PAGES[name]
  return `<!doctype html>
<html lang="en"${htmlClass ? ` class="${htmlClass}"` : ''}>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<title>Walnut</title>
<link rel="stylesheet" href="ui.css">
</head>
<body class="${bodyClass}">
<div id="root"></div>
<script src="${script}.js"></script>
</body>
</html>
`
}

// ── a zip, deflated, no dependency ──

const CRC = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0 }
  return t
})()
function crc32(buf) {
  let c = 0xffffffff
  for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function files(dir, base = dir) {
  return readdirSync(dir).sort().flatMap((n) => {
    const p = join(dir, n)
    return statSync(p).isDirectory() ? files(p, base) : [relative(base, p).split('\\').join('/')]
  })
}

export function writeZip(dir, to) {
  const local = []
  const central = []
  let offset = 0
  // A fixed time, so the same build makes the same zip.
  const dosTime = 0
  const dosDate = (2026 - 1980) << 9 | 1 << 5 | 1
  for (const name of files(dir)) {
    const data = readFileSync(join(dir, name))
    const packed = deflateRawSync(data, { level: 9 })
    const nameBuf = Buffer.from(name, 'utf8')
    const crc = crc32(data)
    const head = Buffer.alloc(30)
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(0x0800, 6); head.writeUInt16LE(8, 8)
    head.writeUInt16LE(dosTime, 10); head.writeUInt16LE(dosDate, 12); head.writeUInt32LE(crc, 14)
    head.writeUInt32LE(packed.length, 18); head.writeUInt32LE(data.length, 22); head.writeUInt16LE(nameBuf.length, 26); head.writeUInt16LE(0, 28)
    local.push(head, nameBuf, packed)
    const cen = Buffer.alloc(46)
    cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE(20, 4); cen.writeUInt16LE(20, 6); cen.writeUInt16LE(0x0800, 8); cen.writeUInt16LE(8, 10)
    cen.writeUInt16LE(dosTime, 12); cen.writeUInt16LE(dosDate, 14); cen.writeUInt32LE(crc, 16); cen.writeUInt32LE(packed.length, 20)
    cen.writeUInt32LE(data.length, 24); cen.writeUInt16LE(nameBuf.length, 28); cen.writeUInt32LE(0, 30); cen.writeUInt32LE(0, 34)
    cen.writeUInt32LE(0o100644 << 16 >>> 0, 38); cen.writeUInt32LE(offset, 42)
    central.push(cen, nameBuf)
    offset += head.length + nameBuf.length + packed.length
  }
  const cenSize = central.reduce((s, b) => s + b.length, 0)
  const end = Buffer.alloc(22)
  const count = central.length / 2
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(count, 8); end.writeUInt16LE(count, 10)
  end.writeUInt32LE(cenSize, 12); end.writeUInt32LE(offset, 16)
  mkdirSync(dirname(to), { recursive: true })
  writeFileSync(to, Buffer.concat([...local, ...central, end]))
}

// ── build ──

/**
 * The bundler heads each module with a comment naming its file, relative to the directory the
 * build ran in: a path of this machine. 2026-12-23: a deploy that keeps its dependencies in a
 * folder named after their lock wrote that folder's path into three scripts, so a change to a
 * dependency patch gave the extension a new build id, and every browser reloaded an extension
 * whose code had not changed. Here each such comment names the file from the repository's root,
 * and a dependency from its `node_modules/`, wherever either is on disk: the same code gives
 * the same scripts and the same build id on every machine.
 */
export function stableModulePaths(js, inputs, cwd = process.cwd(), root = ROOT) {
  const posix = (p) => p.split(sep).join('/')
  const stable = (file) => {
    const abs = resolve(cwd, file)
    const rel = relative(root, abs)
    // In the repository (its own node_modules too): from its root.
    if (rel && !rel.startsWith('..') && !isAbsolute(rel)) return posix(rel)
    const at = posix(abs)
    const dep = at.lastIndexOf('/node_modules/')
    // A dependency kept elsewhere: from its node_modules. Anything else: its name alone, never where it is.
    return dep >= 0 ? at.slice(dep + 1) : at.slice(at.lastIndexOf('/') + 1)
  }
  // Only the lines that are exactly the bundler's own (`inputs`: the files it says it bundled, as it names them).
  const names = new Map(inputs.map((file) => [file, stable(file)]))
  return js.replace(/^([ \t]*\/\/ )(.+)$/gm, (line, head, file) => (names.has(file) ? head + names.get(file) : line))
}

async function icons(dir) {
  const sharp = (await import('sharp')).default
  mkdirSync(join(dir, 'icons'), { recursive: true })
  const src = join(ROOT, 'web/public/walnut-icon.png')
  for (const size of [16, 32, 48, 128]) {
    await sharp(src).resize(size, size, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toFile(join(dir, 'icons', `${size}.png`))
  }
}

async function main() {
  const tmp = join(OUT, '.js')
  rmSync(OUT, { recursive: true, force: true })
  // Each entry on its own: one classic script per file, nothing shared at run time.
  const bundled = new Set()
  for (const entry of ENTRIES) {
    const r = await Bun.build({
      entrypoints: [join(SRC, `${entry}.ts`)],
      outdir: tmp,
      target: 'browser',
      format: 'iife',
      // Readable as built: a store reviewer (and the person) can read what it runs.
      minify: false,
      sourcemap: 'none',
      define: { 'process.env.NODE_ENV': '"production"' },
      // The files it bundled, as its comments name them (stableModulePaths).
      metafile: true,
    })
    if (!r.success) {
      for (const log of r.logs) console.error(log)
      throw new Error(`build-extension: ${entry} failed`)
    }
    for (const file of Object.keys(r.metafile?.inputs ?? {})) bundled.add(file)
  }
  // content.js may be put into a page twice (at load by the browser, and by page-reach.ts into a
  // tab older than the extension): a second run where a live copy already runs does nothing.
  const contentJs = join(tmp, 'content.js')
  writeFileSync(contentJs, `if (!(globalThis.__walnutContentLive && globalThis.__walnutContentLive())) {\n${readFileSync(contentJs, 'utf8')}\n}\n`)
  // No path of this machine in what ships, before the build id is taken from it.
  for (const entry of ENTRIES) writeFileSync(join(tmp, `${entry}.js`), stableModulePaths(readFileSync(join(tmp, `${entry}.js`), 'utf8'), [...bundled]))
  const h = createHash('sha256')
  for (const entry of ENTRIES) h.update(readFileSync(join(tmp, `${entry}.js`)))
  h.update(readFileSync(join(SRC, 'ui.css')))
  for (const name of Object.keys(PAGES)) h.update(page(name))
  h.update(AGENT_WINDOW_PAGE)
  h.update(KEEP_WINDOW_PAGE)
  const build = h.digest('hex').slice(0, 12)
  for (const browser of ['chrome', 'firefox', 'safari']) {
    const dir = join(OUT, browser)
    mkdirSync(dir, { recursive: true })
    for (const entry of ENTRIES) copyFileSync(join(tmp, `${entry}.js`), join(dir, `${entry}.js`))
    copyFileSync(join(SRC, 'ui.css'), join(dir, 'ui.css'))
    for (const name of Object.keys(PAGES)) writeFileSync(join(dir, `${name}.html`), page(name))
    writeFileSync(join(dir, 'agent-window.html'), AGENT_WINDOW_PAGE)
    writeFileSync(join(dir, 'keep-window.html'), KEEP_WINDOW_PAGE)
    writeFileSync(join(dir, 'manifest.json'), `${JSON.stringify(manifestFor(browser, build), null, 2)}\n`)
    await icons(dir)
    if (zip && browser !== 'safari') writeZip(dir, join(ZIP_DIR, `walnut-extension-${browser}.zip`))
  }
  if (zip) writeFileSync(join(ZIP_DIR, 'walnut-extension.json'), `${JSON.stringify({ version, build }, null, 2)}\n`)
  rmSync(tmp, { recursive: true, force: true })
  console.log(`build-extension: ${version} → ${relative(ROOT, OUT)}/{chrome,firefox,safari}${zip ? ` and ${relative(ROOT, ZIP_DIR)}` : ''}`)
}

if (import.meta.main) await main()
