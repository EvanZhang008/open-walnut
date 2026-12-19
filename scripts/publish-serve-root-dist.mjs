#!/usr/bin/env bun
// Publish the build that now serves production into the checkout's own dist/.
//
//   bun scripts/publish-serve-root-dist.mjs <from-dist> <to-dist>   (node works too)
//
// The `walnut` CLI on this machine is bin/open-walnut.js, which imports the
// checkout's dist/cli-fast.js and runs the op registry IN PROCESS: every op's
// description, input schema and outcome text comes from that bundle, not from
// the server it talks to. scripts/deploy-committed.sh builds in a clean clone
// and never writes there, so after it the CLI kept whatever the last
// working-tree build was (2026-10-05: sessions read a trigger_create
// description, and missed its new outcome, two deploys after both shipped).
// dev-prod.sh runs this after a successful deploy from a clone.
//
// Same shape as a build: files are written over, files the new build lacks are
// left alone (tsup runs with `clean: false`), except under the two directories
// a build empties first: web/static (vite's emptyOutDir; it would otherwise grow
// by one bundle per deploy) and data (`rm -rf dist/data` in the build script). Every file lands by rename, never half-written, and the two CLI
// entries land last, so a CLI started meanwhile runs either the old entry or
// the new one with its files already in place. An entry's bytecode
// (cli-fast.js.jsc, scripts/build-cli-fast.mjs) goes with it: the old one is
// removed before the entries land and the new one placed after them. bun would
// refuse a .jsc made from other source anyway; this keeps a reader from ever
// meeting one. Before anything is written the new cli-fast.js is run
// (scripts/cli-fast-probe.mjs). The build ran the same probe on the same files
// seconds before, so a failure here is most likely the machine (a load spike
// past its timeout): it runs once more, and one that fails twice is not
// published, the CLI here keeping its build; dev-prod.sh then ends the deploy's
// output saying so. Copies are clonefile where the
// filesystem has it (metadata only, nothing for an on-access scanner to read).
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { probeCliFast } from './cli-fast-probe.mjs'

export const ENTRIES = ['cli.js', 'cli-fast.js']
/** Bytecode bun loads beside an entry; never left beside an entry it was not built with. */
export const ENTRY_BYTECODE = ['cli-fast.js.jsc']
export const MIRRORED = ['web/static', 'data']
/** Top-level dirs of a build that are not part of what the CLI runs: build-binary.mjs's staging (tens of MB). */
export const NOT_PUBLISHED = ['binary-stage']

function walk(root, rel = '', out = []) {
  for (const ent of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
    if (!rel && NOT_PUBLISHED.includes(ent.name)) continue
    const r = rel ? `${rel}/${ent.name}` : ent.name
    if (ent.isDirectory()) { out.push({ rel: r, kind: 'dir' }); walk(root, r, out) }
    else if (ent.isSymbolicLink()) out.push({ rel: r, kind: 'link' })
    else if (ent.isFile()) out.push({ rel: r, kind: 'file' })
  }
  return out
}

function lstatOrNull(p) {
  try { return fs.lstatSync(p) } catch { return null }
}

/** Write one file or link at `dst` by rename, replacing whatever is there. */
function place(src, dst, kind, tmpTag) {
  const tmp = `${dst}.${tmpTag}`
  try {
    if (kind === 'link') fs.symlinkSync(fs.readlinkSync(src), tmp)
    else {
      fs.copyFileSync(src, tmp, fs.constants.COPYFILE_FICLONE)
      fs.chmodSync(tmp, fs.statSync(src).mode & 0o7777)
    }
    const cur = lstatOrNull(dst)
    if (cur?.isDirectory()) fs.rmSync(dst, { recursive: true, force: true })
    fs.renameSync(tmp, dst)
  } catch (err) {
    fs.rmSync(tmp, { force: true })
    throw err
  }
}

/**
 * Copy `from` over `to` (see the header). Returns what it did, in order, and the
 * first probe's failure when the second passed. `probe: null` skips the run (tests).
 */
export function publishDist(from, to, { tmpTag = `publish-${process.pid}.tmp`, probe = probeCliFast } = {}) {
  const src = path.resolve(from)
  const dst = path.resolve(to)
  if (src === dst) throw new Error(`refusing to publish ${src} onto itself`)
  for (const entry of ENTRIES) {
    const st = lstatOrNull(path.join(src, entry))
    if (!st?.isFile() || st.size === 0) throw new Error(`${path.join(src, entry)} is missing or empty: not a finished build`)
  }
  if (!fs.existsSync(path.join(path.dirname(dst), 'package.json'))) {
    throw new Error(`${path.dirname(dst)} is not a checkout (no package.json)`)
  }
  const said = (err) => (err instanceof Error ? err.message : String(err))
  let probeRetried = null
  if (probe) {
    try {
      probe(path.join(src, 'cli-fast.js'))
    } catch (first) {
      try {
        probe(path.join(src, 'cli-fast.js'))
        probeRetried = said(first)
      } catch (err) {
        throw new Error(`the new CLI does not run (probed twice), so it is not published: ${said(err)}`)
      }
    }
  }

  const items = walk(src)
  const isEntry = (rel) => ENTRIES.includes(rel)
  const isBytecode = (rel) => ENTRY_BYTECODE.includes(rel)
  const order = []
  fs.mkdirSync(dst, { recursive: true })
  for (const it of items.filter((i) => i.kind === 'dir')) {
    const d = path.join(dst, it.rel)
    const cur = lstatOrNull(d)
    if (cur && !cur.isDirectory()) fs.rmSync(d, { force: true })
    fs.mkdirSync(d, { recursive: true })
  }
  const leaves = items.filter((i) => i.kind !== 'dir')
  const put = (it) => {
    place(path.join(src, it.rel), path.join(dst, it.rel), it.kind, tmpTag)
    order.push(it.rel)
  }
  for (const it of leaves.filter((i) => !isEntry(i.rel) && !isBytecode(i.rel))) put(it)
  // Also when the build has none (an older build going back): the entries it
  // belonged to are about to be replaced.
  for (const rel of ENTRY_BYTECODE) fs.rmSync(path.join(dst, rel), { recursive: true, force: true })
  for (const it of leaves.filter((i) => isEntry(i.rel))) put(it)
  for (const it of leaves.filter((i) => isBytecode(i.rel))) put(it)

  // The directories a build empties first mirror the new build exactly.
  const pruned = []
  const keep = new Set(items.map((i) => i.rel))
  for (const dir of MIRRORED) {
    if (!fs.existsSync(path.join(src, dir)) || !lstatOrNull(path.join(dst, dir))?.isDirectory()) continue
    // Deepest first; a stale directory goes with everything under it.
    for (const it of walk(dst, dir).filter((i) => !keep.has(i.rel)).sort((a, b) => b.rel.length - a.rel.length)) {
      fs.rmSync(path.join(dst, it.rel), { recursive: true, force: true })
      pruned.push(it.rel)
    }
  }
  // A bundle the build wrote without a map (tsup.config.ts, WALNUT_TSUP_SOURCEMAP=0) takes the
  // map an older build left beside it along: that map describes other source.
  for (const it of leaves.filter((i) => i.kind === 'file' && i.rel.endsWith('.js') && !keep.has(`${i.rel}.map`))) {
    const stale = `${it.rel}.map`
    if (!lstatOrNull(path.join(dst, stale))?.isFile()) continue
    fs.rmSync(path.join(dst, stale), { force: true })
    pruned.push(stale)
  }
  return { order, pruned, probeRetried }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [from, to] = process.argv.slice(2)
  if (!from || !to) {
    process.stderr.write('usage: publish-serve-root-dist.mjs <from-dist> <to-dist>\n')
    process.exit(2)
  }
  try {
    const t0 = Date.now()
    const { order, pruned, probeRetried } = publishDist(from, to)
    if (probeRetried) process.stderr.write(`publish-serve-root-dist: the new CLI's first probe failed, the second passed: ${probeRetried}\n`)
    process.stdout.write(`Published the serving build to ${path.resolve(to)}: ${order.length} files, ${pruned.length} stale files removed, ${Date.now() - t0}ms.\n`)
  } catch (err) {
    process.stderr.write(`publish-serve-root-dist: ${err instanceof Error ? err.message : String(err)}\n`)
    process.exit(1)
  }
}
