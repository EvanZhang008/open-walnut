#!/usr/bin/env bun
/**
 * Whether a finished Mac app is the edition its name says. Electron under the old name would reach every
 * published app as an update: on macOS 12 it does not open, and those apps cannot go back.
 *
 *   bun scripts/check-mac-edition.mjs --app <Walnut.app> --edition <swift|chromium> --version <x.y.z>
 *   bun scripts/check-mac-edition.mjs --dmg <Walnut-<arch>.dmg | Walnut-Chromium-<arch>.dmg> --version <x.y.z>
 *
 * desktop/build-release.sh runs the first before it signs and the second on the file it made; a workflow
 * runs the second again on what it is about to attach. A DMG is judged by its own name, the edition and
 * the architecture in it: no option can call it something else.
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { isMain } from './lib/is-main.mjs'
import { BUNDLE_ID, EDITIONS, editionOfDmg } from './mac-editions.mjs'

/** The plain values of an Info.plist: strings and booleans. */
export function plistValues(xml) {
  const out = {}
  // Only the outer <dict>: a nested one (an app's links, its privacy keys) is cut first.
  const body = xml.replace(/<!--[\s\S]*?-->/g, '').replace(/^[\s\S]*?<dict>/, '').replace(/<(array|dict)>[\s\S]*?<\/\1>/g, '')
  for (const m of body.matchAll(/<key>([^<]*)<\/key>\s*(?:<string>([^<]*)<\/string>|<(true|false)\s*\/>)/g)) out[m[1]] = m[3] ? m[3] === 'true' : m[2]
  return out
}

function infoOf(app) {
  const file = path.join(app, 'Contents', 'Info.plist')
  const raw = fs.readFileSync(file)
  return plistValues(raw.subarray(0, 6).toString('latin1') === 'bplist'
    ? execFileSync('/usr/bin/plutil', ['-convert', 'xml1', '-o', '-', file], { encoding: 'utf8' }) : raw.toString('utf8'))
}

const CPUS = { 0x0100000c: 'arm64', 0x01000007: 'x64' }
/** What a program is built for, by its Mach-O header: one architecture, or a universal file's list. */
export function machArches(file) {
  const head = Buffer.alloc(4096)
  const fd = fs.openSync(file, 'r')
  try { fs.readSync(fd, head, 0, head.length, 0) } finally { fs.closeSync(fd) }
  if (head.readUInt32LE(0) === 0xfeedfacf) return [CPUS[head.readUInt32LE(4)] ?? 'unknown']
  if (head.readUInt32BE(0) !== 0xcafebabe) return []
  return Array.from({ length: Math.min(head.readUInt32BE(4), 8) }, (_, i) => CPUS[head.readUInt32BE(8 + i * 20)] ?? 'unknown')
}

/** The Walnut the app carries for one kind of Mac (scripts/desktop-carry-release.mjs), as architectures. */
function carriedArches(app, version) {
  try {
    return fs.readdirSync(path.join(app, 'Contents', 'Resources', 'release', `v${version}`))
      .flatMap((name) => /^walnut-.+-darwin-(arm64|x64)(?:\.gz)?$/.exec(name)?.[1] ?? [])
  } catch { return [] }
}

/** Everything that is wrong with the app; none: []. `arch`: the Macs its DMG is named for. */
export function editionProblems(app, { edition, version, arch = null, bundleId = BUNDLE_ID }) {
  const want = EDITIONS[edition]
  if (!want) return [`no edition is called ${edition}`]
  const problems = []
  const info = infoOf(app)
  const is = (key, value) => { if (info[key] !== value) problems.push(`${key} is ${info[key] ?? 'missing'}, not ${value ?? 'absent'}`) }
  is('WalnutEdition', want.plist)
  is('CFBundleIdentifier', bundleId)
  is('CFBundleShortVersionString', version)
  is('LSMinimumSystemVersion', want.minMacos)
  is('WalnutSaysItStarted', true)
  const has = (...at) => fs.existsSync(path.join(app, 'Contents', ...at))
  const electron = has('Frameworks', 'Electron Framework.framework') || has('Resources', 'app.asar')
  if (electron !== (edition === 'chromium')) problems.push(electron ? 'it holds Electron' : 'it holds no Electron')
  if (!has('Resources', 'apply-update.sh')) problems.push('it cannot update itself: no Contents/Resources/apply-update.sh')
  // Without it the words typed in the Chromium edition stay behind when a person goes back.
  if (edition === 'swift' && !(has('Resources', 'words-back.js') && fs.statSync(path.join(app, 'Contents', 'Resources', 'words-back.js')).size > 0)) problems.push('it takes in no unsent words: no Contents/Resources/words-back.js')
  if (arch) {
    const carried = carriedArches(app, version)
    if (carried.join() !== arch) problems.push(`the Walnut it carries is for ${carried.join(' and ') || 'no Mac'}, not ${arch}`)
    // Swift's own program is one universal file; Electron is there for one kind of Mac only.
    const program = electron ? path.join('Frameworks', 'Electron Framework.framework', 'Electron Framework') : path.join('MacOS', 'Walnut')
    const built = has(program) ? machArches(path.join(app, 'Contents', program)) : []
    if (!built.includes(arch)) problems.push(`${program} is built for ${built.join(' and ') || 'nothing'}, not ${arch}`)
  }
  return problems
}

function mounted(dmg, look) {
  const at = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-edition-'))
  execFileSync('/usr/bin/hdiutil', ['attach', '-nobrowse', '-readonly', '-noautoopen', '-mountpoint', at, dmg], { stdio: 'ignore' })
  try { return look(path.join(at, 'Walnut.app')) } finally {
    execFileSync('/usr/bin/hdiutil', ['detach', '-force', at], { stdio: 'ignore' })
    fs.rmdirSync(at)
  }
}

if (isMain(import.meta.url)) {
  const args = process.argv.slice(2)
  const val = (flag) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : undefined }
  const [app, dmg, version] = [val('--app'), val('--dmg'), val('--version')]
  const named = dmg && editionOfDmg(path.basename(dmg))
  const edition = named ? named.edition : val('--edition')
  if (!!app === !!dmg || !version || !edition || (dmg && val('--edition'))) {
    console.error(dmg && !named ? `not the name of a Mac app's DMG: ${path.basename(dmg)}` : 'usage: check-mac-edition.mjs (--app <Walnut.app> --edition <swift|chromium> | --dmg <file>) --version <x.y.z>')
    process.exit(2)
  }
  const look = (at) => editionProblems(at, { edition, version, arch: named?.arch })
  const problems = app ? look(app) : mounted(dmg, look)
  for (const p of problems) console.error(`${path.basename(app ?? dmg)} is not the ${edition} edition: ${p}`)
  if (problems.length) process.exit(1)
  console.log(`${path.basename(app ?? dmg)}: the ${edition} edition, ${version}`)
}
