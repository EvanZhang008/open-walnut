#!/usr/bin/env bun
/**
 * Public leak scan: looks for private words and shapes in anything Walnut publishes
 * (npm tarballs, release assets, the site, Actions logs, a source tree).
 * See scripts/leak-scan/README.md.
 *
 *   bun scripts/leak-scan/leak-scan.mjs (--rules <file> | --rules-env <VAR>)
 *       [--redact | --count-only] [--exclude <name>]... [--skip-deps] [--skip-ok] [--min-files <n>] <path>...
 *
 * A path is a file or a directory; .tgz/.tar.gz/.tar/.zip/.gz files are opened and their
 * contents scanned (nested up to 3 levels), and a .dmg is mounted read-only on macOS or
 * unpacked with 7-Zip elsewhere (`7zz`, or `7z`; the same files, byte for byte).
 * Binary files are scanned through their printable runs, as `strings` shows them. Every
 * file and directory name is scanned too. --skip-deps leaves out the dependencies a package
 * carries (a node_modules directory beside a package.json): a release's runtime holds the
 * package with its whole dependency tree, whose docs and examples name real companies,
 * sample accounts and test keys that are not Walnut's.
 *
 * Output: without a flag, each hit with the text around it. --redact: the rule and the
 * place only, never the text, with any hit inside a printed path masked (a public log of
 * our own artifacts). --count-only: only how many hits there were (a public log of text
 * someone else wrote, where a place would tell them which of their words is on the list).
 *
 * Exit: 0 nothing found, 1 hits, 2 an error (no or bad rules, an input that could not be
 * read, fewer files than --min-files (default 1), or a file that could not be opened
 * unless --skip-ok).
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { RUN_BREAK, binaryHits, decodeRules, loadRules, printableRuns, runOffset, scanText } from './core.mjs'

const CHUNK = 32 * 1024 * 1024
const OVERLAP = 4096
/**
 * An image inside a text file as base64 (a Playwright report holds its screenshots so). Its letters
 * are pixels: a word found in them is chance (2026-12-26: 32 hits in 28 of about 6,000 CI browser
 * reports, every one inside a screenshot), and no text in the picture could be read there anyway.
 */
const EMBEDDED_IMAGE = /(?<![A-Za-z0-9+/])(?:iVBORw0KGgo|\/9j\/|UklGR)[A-Za-z0-9+/]{1000,}={0,2}/g
/** The text with each embedded image blanked (no phrase spans it), every other character at the offset it had. */
export const withoutImages = (text) => text.replace(EMBEDDED_IMAGE, (m) => RUN_BREAK.repeat(m.length))
const MAX_DEPTH = 3
// a temp dir carries its scan's pid, so a later run can tell a killed scan's leftovers
const TMP_PREFIX = 'leak-scan-'

function parseArgs(argv) {
  const o = { rules: null, rulesEnv: null, mode: 'plain', skipOk: false, skipDeps: false, minFiles: 1, exclude: [], paths: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--rules') o.rules = argv[++i]
    else if (a === '--rules-env') o.rulesEnv = argv[++i]
    else if (a === '--redact') o.mode = 'redact'
    else if (a === '--count-only') o.mode = 'count'
    else if (a === '--skip-ok') o.skipOk = true
    else if (a === '--skip-deps') o.skipDeps = true
    else if (a === '--exclude') o.exclude.push(argv[++i])
    else if (a === '--min-files') {
      o.minFiles = Number(argv[++i])
      if (!Number.isInteger(o.minFiles) || o.minFiles < 0) throw new Error('--min-files takes a whole number')
    } else if (a.startsWith('--')) throw new Error(`unknown option ${a}`)
    else o.paths.push(a)
  }
  return o
}

/** Rules JSON from a file or an env var (raw JSON or base64 of it). */
export function readRules({ rules, rulesEnv }, env = process.env) {
  let raw
  if (rules) raw = decodeRules(fs.readFileSync(rules, 'utf8'))
  else if (rulesEnv) {
    raw = env[rulesEnv]
    if (!raw || !raw.trim()) throw new Error(`no rules: ${rulesEnv} is empty or unset`)
    raw = decodeRules(raw)
  } else throw new Error('no rules: pass --rules <file> or --rules-env <VAR>')
  let json
  try { json = JSON.parse(raw) } catch { throw new Error('the rules are not valid JSON') }
  return loadRules(json)
}

function archiveKind(p) {
  const n = p.toLowerCase()
  if (n.endsWith('.tgz') || n.endsWith('.tar.gz')) return 'tgz'
  if (n.endsWith('.tar')) return 'tar'
  if (n.endsWith('.zip')) return 'zip'
  if (n.endsWith('.gz')) return 'gz'
  if (n.endsWith('.dmg')) return 'dmg'
  return null
}

/** The 7-Zip command on PATH (`7zz`, the current one, before p7zip's `7z`), or null. */
export function sevenZip(pathEnv = process.env.PATH ?? '') {
  for (const name of ['7zz', '7z']) {
    for (const d of pathEnv.split(path.delimiter)) {
      if (!d) continue
      try { fs.accessSync(path.join(d, name), fs.constants.X_OK); return name } catch {}
    }
  }
  return null
}

function quietExec(cmd, args) {
  execFileSync(cmd, args, { stdio: ['ignore', 'ignore', 'pipe'], maxBuffer: 16 * 1024 * 1024 })
}

const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

/**
 * Detaches a scanned .dmg, trying again while macOS still holds the volume (2026-11-03:
 * one `hdiutil detach -force` on a CI Mac failed once after a complete scan, and the
 * release's scan read as skipped). Returns the last error, or null once it is detached.
 */
export function detachDmg(mnt, { exec = quietExec, sleep = sleepSync, waits = [1000, 2000, 4000, 8000] } = {}) {
  let last = null
  for (let i = 0; i <= waits.length; i++) {
    try { exec('hdiutil', ['detach', mnt, '-force']); return null } catch (e) { last = e }
    if (i < waits.length) sleep(waits[i])
  }
  return last
}

/**
 * Scans one file unless a file with the same bytes was scanned already: the platform
 * archives of a release, and the archive inside the Mac app, carry the same dependency
 * tree, so most of a release is one tree several times. Returns false for such a copy.
 */
function scanFile(rules, file, shown, report, seen) {
  const size = fs.statSync(file).size
  if (size === 0) return true
  const fd = fs.openSync(file, 'r')
  try {
    // a file of one chunk is read once, for its hash and its scan
    const whole = size <= CHUNK ? Buffer.alloc(size) : null
    const sha = createHash('sha1')
    if (whole) { fs.readSync(fd, whole, 0, size, 0); sha.update(whole) }
    else {
      const b = Buffer.alloc(CHUNK)
      for (let pos = 0, n; pos < size; pos += n) { n = fs.readSync(fd, b, 0, CHUNK, pos); if (!n) break; sha.update(b.subarray(0, n)) }
    }
    const digest = `${size}:${sha.digest('hex')}`
    if (seen.has(digest)) return false
    seen.add(digest)
    let head = whole
    if (!head) { head = Buffer.alloc(8192); fs.readSync(fd, head, 0, 8192, 0) }
    const binary = head.subarray(0, 8192).includes(0)
    for (let pos = 0; pos < size; pos += CHUNK) {
      const len = Math.min(size - pos, CHUNK + OVERLAP)
      let buf = whole
      if (!buf) { buf = Buffer.alloc(len); fs.readSync(fd, buf, 0, len, pos) }
      // a hit starting in the overlap belongs to the next chunk
      const keepBelow = pos + CHUNK >= size ? Infinity : pos + CHUNK
      let text
      let hits
      if (binary) {
        const runs = printableRuns(buf)
        text = runs.text
        hits = binaryHits(rules, runs).map((h) => ({ ...h, at: pos + runOffset(runs, h.offset) }))
      } else {
        text = withoutImages(buf.toString('latin1'))
        hits = scanText(rules, text).map((h) => ({ ...h, at: pos + h.offset }))
      }
      for (const h of hits) if (h.at < keepBelow) report(shown, h, text)
    }
  } finally {
    fs.closeSync(fd)
  }
  return true
}

export function scanPaths(rules, inputs, { exclude = [], skipDeps = false, onHit, onSkip, onWarn, detach = detachDmg, platform = process.platform, unpacker = sevenZip } = {}) {
  const stats = { files: 0, bytes: 0, copies: 0, deps: 0, hits: 0, skipped: 0, labels: new Map() }
  const seen = new Set()
  const report = (shown, h, text) => {
    stats.hits++
    stats.labels.set(h.label, (stats.labels.get(h.label) ?? 0) + 1)
    const snippet = h.offset < 0 ? text : text.slice(Math.max(0, h.offset - 40), h.offset + h.length + 40)
    onHit?.({ file: shown, label: h.label, offset: h.at, inName: h.offset < 0, snippet })
  }
  const skip = (shown, why) => { stats.skipped++; onSkip?.({ file: shown, why }) }
  const scanName = (shown, name) => {
    for (const h of scanText(rules, name)) report(shown, { ...h, offset: -1, at: -1 }, name)
  }

  const walk = (real, shown, name, depth) => {
    const st = fs.lstatSync(real)
    if (st.isSymbolicLink()) return
    if (name) scanName(shown, name)
    if (st.isDirectory()) {
      const children = fs.readdirSync(real).sort()
      for (const child of children) {
        if (exclude.includes(child)) continue
        // the dependencies a package carries: their own authors' words, published by them
        if (skipDeps && child === 'node_modules' && children.includes('package.json')) { stats.deps++; continue }
        walk(path.join(real, child), `${shown}/${child}`, child, depth)
      }
      return
    }
    if (!st.isFile()) return skip(shown, 'not a regular file')
    const kind = archiveKind(real)
    if (!kind) {
      stats.files++
      if (scanFile(rules, real, shown, report, seen)) stats.bytes += st.size
      else stats.copies++
      return
    }
    if (depth >= MAX_DEPTH) return skip(shown, 'archive nested too deep')
    stats.files++
    stats.bytes += st.size
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `${TMP_PREFIX}${process.pid}-`))
    let stuck = false
    try {
      if (kind === 'dmg' && platform !== 'darwin') {
        // Off macOS a .dmg is unpacked, not mounted, so the scan needs no macOS runner (2026-11-16:
        // the release audit failed three times in a day for want of one).
        const unpack = unpacker()
        if (!unpack) return skip(shown, 'a .dmg opens on macOS, or with 7-Zip (7zz or 7z), and neither is here')
        quietExec(unpack, ['x', '-y', '-bso0', '-bsp0', `-o${dir}`, real])
        walk(dir, `${shown}!`, null, depth + 1)
      } else if (kind === 'dmg') {
        const mnt = path.join(dir, 'mnt')
        fs.mkdirSync(mnt)
        quietExec('hdiutil', ['attach', '-readonly', '-nobrowse', '-noautoopen', '-mountpoint', mnt, real])
        // A volume that will not detach after a whole scan is a warning, never a skip: its
        // files were read. It stays mounted for the next run's reapStale.
        try { walk(mnt, `${shown}!`, null, depth + 1) } finally {
          const e = detach(mnt)
          if (e) { stuck = true; onWarn?.({ file: shown, why: `left mounted at ${mnt}: ${String(e.message).split('\n')[0]}` }) }
        }
      } else {
        if (kind === 'tgz' || kind === 'tar') quietExec('tar', ['-xf', real, '-C', dir])
        else if (kind === 'zip') quietExec('unzip', ['-qq', '-o', real, '-d', dir])
        else fs.writeFileSync(path.join(dir, path.basename(real).replace(/\.gz$/i, '')), execFileSync('gzip', ['-dc', real], { maxBuffer: 1 << 30 }))
        walk(dir, `${shown}!`, null, depth + 1)
      }
    } catch (e) {
      skip(shown, `could not open: ${String(e.message).split('\n')[0]}`)
    } finally {
      if (!stuck) fs.rmSync(dir, { recursive: true, force: true })
    }
  }

  for (const p of inputs) walk(path.resolve(p), p, null, 0)
  return stats
}

const mountedAt = (mnt, dir) => { try { return fs.statSync(mnt).dev !== fs.statSync(dir).dev } catch { return false } }

/**
 * Removes what a killed scan left: its extracted archives and its mounted .dmg. The scan is
 * synchronous, so it cannot clean up on a signal; the next run does it instead, for every
 * temp dir whose scan (the pid in its name) is gone.
 */
export function reapStale(tmp = os.tmpdir(), alive = (pid) => { try { process.kill(pid, 0); return true } catch (e) { return e.code === 'EPERM' } }) {
  let names = []
  try { names = fs.readdirSync(tmp) } catch { return 0 }
  let reaped = 0
  for (const name of names) {
    const m = new RegExp(`^${TMP_PREFIX}(\\d+)-`).exec(name)
    if (!m || Number(m[1]) === process.pid || alive(Number(m[1]))) continue
    const dir = path.join(tmp, name)
    const mnt = path.join(dir, 'mnt')
    // still mounted (another device than its dir) and will not detach: removing it would
    // reach into the read-only volume, so a later run tries again
    if (mountedAt(mnt, dir) && detachDmg(mnt, { waits: [] })) continue
    fs.rmSync(dir, { recursive: true, force: true })
    reaped++
  }
  return reaped
}

/** A path with every rule hit inside it masked, for redacted output. */
export function maskPath(rules, p) {
  let out = p
  for (const h of scanText(rules, p)) out = out.slice(0, h.offset) + '*'.repeat(h.length) + out.slice(h.offset + h.length)
  return out
}

function main() {
  let opts
  let rules
  try {
    opts = parseArgs(process.argv.slice(2))
    if (!opts.paths.length) throw new Error('no paths to scan')
    rules = readRules(opts)
    for (const p of opts.paths) if (!fs.existsSync(p)) throw new Error(`no such path: ${opts.mode === 'plain' ? p : '(redacted)'}`)
  } catch (e) {
    console.error(`leak-scan: ${e.message}`)
    process.exit(2)
  }
  reapStale()
  const show = (p) => (opts.mode === 'plain' ? p : maskPath(rules, p))
  let stats
  try {
    stats = scanPaths(rules, opts.paths, {
      exclude: opts.exclude,
      skipDeps: opts.skipDeps,
      onHit: (h) => {
        if (opts.mode === 'count') return
        const where = h.inName ? `${show(h.file)} (its name)` : `${show(h.file)} @${h.offset}`
        console.log(opts.mode === 'redact' ? `leak-scan: HIT ${h.label} ${where}` : `leak-scan: HIT ${h.label} ${where} ${JSON.stringify(h.snippet)}`)
      },
      onSkip: (s) => { if (opts.mode !== 'count') console.log(`leak-scan: SKIPPED ${show(s.file)} (${s.why})`) },
      onWarn: (w) => { if (opts.mode !== 'count') console.log(`leak-scan: WARNING ${show(w.file)} (${w.why})`) },
    })
  } catch (e) {
    // A scan that stopped part way is an error (2), never a hit (1): the gate and the
    // audit say "could not check", and a hit already printed above still shows.
    console.error(`leak-scan: the scan stopped: ${opts.mode === 'plain' ? e.message : maskPath(rules, String(e.message))}`)
    process.exit(2)
  }
  const labels = opts.mode === 'count' ? '' : [...stats.labels].map(([l, n]) => `${l}=${n}`).join(' ')
  const copies = stats.copies ? ` (${stats.copies} copies of a file already scanned)` : ''
  if (stats.deps) console.log(`leak-scan: skipped the dependencies of ${stats.deps} packages (--skip-deps)`)
  console.log(`leak-scan: ${stats.files} files${copies}, ${stats.bytes} bytes, ${rules.count} rules: ${stats.hits} hits${labels ? ` (${labels})` : ''}, ${stats.skipped} skipped`)
  if (stats.hits) process.exit(1)
  if (stats.files < opts.minFiles) {
    console.log(`leak-scan: only ${stats.files} files scanned, fewer than --min-files ${opts.minFiles}`)
    process.exit(2)
  }
  process.exit(stats.skipped && !opts.skipOk ? 2 : 0)
}

if (import.meta.main ?? process.argv[1] === new URL(import.meta.url).pathname) main()
