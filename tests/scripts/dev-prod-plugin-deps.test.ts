/**
 * The plugin dependencies a deploy stages (scripts/dev-prod.sh, "Shared plugin dependencies"): one
 * pool per install serves every stage, and a stage's node_modules is a dir of links into it, with its
 * workspace packages linked to its own packages/. Each deploy used to write the whole install three
 * times (the stage, the service launcher's version, the LKG), about 160,000 new files, and on the Mac
 * each burst raised fseventsd's memory a step that never came back (2026-12-05).
 */
import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { resolvePluginSourceTree } from '../../src/core/plugins/plugin-source-tree.js'

const script = fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'scripts', 'dev-prod.sh'), 'utf-8')
const fn = (name: string): string => {
  const m = new RegExp(`^${name}\\(\\) \\{\\n[\\s\\S]*?^\\}\\n`, 'm').exec(script)
  expect(m, `function ${name} in dev-prod.sh`).not.toBeNull()
  return m![0]
}
const FNS = () => [
  'spare_from_temp_cleaner', 'plugin_deps_whole', 'clone_copy', 'clone_dir', 'clone_deps', 'plugin_deps_key', 'plugin_deps_tree', 'plugin_deps_place', 'pool_plugin_deps', 'plugin_deps_keep',
  'keep_plugin_deps', 'sweep_plugin_deps', 'stage_plugin_source', 'carry_plugin_source', 'dir_has_live_process',
  'stage_has_live_process', 'unborrow_lkg_deps',
].map(fn).concat(/^PLUGIN_SOURCE_DIRS=.*$/m.exec(script)![0]).join('\n')

const dirs: string[] = []
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }) })
const tmp = () => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'devprod-deps-'))); dirs.push(d); return d }

function bash(body: string) {
  const r = spawnSync('bash', ['-c', `set -euo pipefail\n${body}`], { encoding: 'utf-8' })
  return { status: r.status, stdout: r.stdout, stderr: r.stderr }
}
function fakePackage(nm: string, name: string, mark = name): void {
  fs.mkdirSync(path.join(nm, name), { recursive: true })
  fs.writeFileSync(path.join(nm, name, 'package.json'), JSON.stringify({ name, type: 'module', main: 'index.js' }))
  fs.writeFileSync(path.join(nm, name, 'index.js'), `export const mark = '${mark}'\n`)
}
function runBundle(sourceRoot: string, code: string) {
  fs.mkdirSync(path.join(sourceRoot, '.plugin-cache'), { recursive: true })
  const bundle = path.join(sourceRoot, '.plugin-cache', `p-${Math.random().toString(36).slice(2)}.mjs`)
  fs.writeFileSync(bundle, code)
  const run = spawnSync(process.execPath, [bundle], { encoding: 'utf-8' })
  return { stdout: run.stdout.trim(), stderr: run.stderr }
}
const CODE = "import { mark } from 'chalkish'\nimport { mark as s } from '@scope/scoped'\nimport { api } from '@open-walnut/plugin-api'\nconsole.log(mark, s, api)\n"
/** Regular files under a dir, links not followed. */
const filesIn = (d: string): number => fs.readdirSync(d, { withFileTypes: true })
  .reduce((n, e) => n + (e.isSymbolicLink() ? 0 : e.isDirectory() ? filesIn(path.join(d, e.name)) : 1), 0)

/** A committed deploy's build clone: each package links into the deploy's mirror, the workspace package into its own packages/. */
function world() {
  const root = tmp()
  const repo = path.join(root, 'clone')
  const mirror = path.join(root, 'deploy-deps', 'abc', 'node_modules')
  fs.mkdirSync(path.join(repo, 'src', 'integrations'), { recursive: true })
  fs.mkdirSync(path.join(repo, 'packages', 'plugin-api'), { recursive: true })
  fs.writeFileSync(path.join(repo, 'packages', 'plugin-api', 'index.js'), "export const api = 'committed'\n")
  fs.writeFileSync(path.join(repo, 'packages', 'plugin-api', 'package.json'), JSON.stringify({ name: '@open-walnut/plugin-api', type: 'module', main: 'index.js' }))
  fs.writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ name: 'x', type: 'module' }))
  fakePackage(mirror, 'chalkish')
  fakePackage(path.join(mirror, '@scope'), 'scoped')
  fs.mkdirSync(path.join(mirror, '.bin'))
  fs.symlinkSync('../chalkish/index.js', path.join(mirror, '.bin', 'chalkish'))
  fs.mkdirSync(path.join(repo, 'node_modules', '@open-walnut'), { recursive: true })
  for (const e of ['chalkish', '@scope', '.bin']) fs.symlinkSync(path.join(mirror, e), path.join(repo, 'node_modules', e))
  fs.symlinkSync(path.join(repo, 'packages', 'plugin-api'), path.join(repo, 'node_modules', '@open-walnut', 'plugin-api'))
  // The temp dir is spelled through a link, as TMPDIR's /var/folders is /private/var/folders on the Mac.
  const temp = path.join(root, 'T')
  fs.mkdirSync(path.join(root, 'private-T'))
  fs.symlinkSync(path.join(root, 'private-T'), temp)
  const lkg = path.join(root, 'state', 'open-walnut-lkg')
  fs.mkdirSync(path.dirname(lkg), { recursive: true })
  const vars = [`REPO_ROOT='${repo}'`, `SERVE_ROOT='${root}/serve'`, `STAGE_ROOT='${temp}'`, `LKG_DIR='${lkg}'`, 'SVC_DIR=',
    `PLUGIN_DEPS_TMP='${temp}/open-walnut-plugin-deps'`, `PLUGIN_DEPS_KEEP='${root}/state/open-walnut-plugin-deps'`].join('\n')
  const stage = (name: string, extra = '') => {
    const dir = path.join(temp, `open-walnut-stage.${name}`)
    fs.mkdirSync(dir)
    const r = bash([FNS(), vars, extra, `stage_plugin_source '${dir}'`].join('\n'))
    expect(r.status, r.stderr).toBe(0)
    return dir
  }
  const poolRoot = path.join(root, 'private-T', 'open-walnut-plugin-deps')
  const pools = () => { try { return fs.readdirSync(poolRoot).filter((n) => /^[0-9a-f]{16}\.\d{8}$/.test(n)) } catch { return [] } }
  return { root, repo, mirror, temp, lkg, vars, stage, pools, poolRoot }
}

describe('shared plugin dependencies', () => {
  it('two stages of one install share one pool; each holds only links, and its workspace package is its own', () => {
    const w = world()
    const a = w.stage('1.1')
    const b = w.stage('2.2')
    expect(w.pools()).toHaveLength(1)
    const pool = path.join(w.poolRoot, w.pools()[0]!)
    for (const s of [a, b]) {
      const ps = path.join(s, 'plugin-source')
      expect(fs.readFileSync(path.join(ps, '.walnut-plugin-deps'), 'utf-8').trim()).toBe(pool)
      expect(filesIn(path.join(ps, 'node_modules'))).toBe(0)
      expect(fs.realpathSync(path.join(ps, 'node_modules', 'chalkish'))).toBe(path.join(pool, 'node_modules', 'chalkish'))
      // One copy of a workspace package: the stage's packages/ that src/ imports by path.
      expect(fs.realpathSync(path.join(ps, 'node_modules', '@open-walnut', 'plugin-api'))).toBe(fs.realpathSync(path.join(ps, 'packages', 'plugin-api')))
    }
    // The checkout's install, the deploy's mirror and the build clone all go: the stage still loads its plugins.
    for (const d of [path.join(w.root, 'deploy-deps'), w.repo]) fs.rmSync(d, { recursive: true, force: true })
    const copy = path.join(b, 'plugin-source')
    const runtime = path.join(b, 'runtime', '0.0.0-abc')
    fs.mkdirSync(runtime, { recursive: true })
    fs.writeFileSync(path.join(b, '.walnut-plugin-source'), `${copy}\n`)
    expect(resolvePluginSourceTree(runtime, null)).toEqual({ srcIntegrationsDir: path.join(copy, 'src', 'integrations'), nodeModulesRoot: copy })
    expect(runBundle(copy, CODE)).toEqual({ stdout: 'chalkish scoped committed', stderr: '' })
  })

  it('a changed install, or a new workspace package, gets a pool of its own', () => {
    const w = world()
    w.stage('1.1')
    // An install that rewrote a package (a new version: its package.json is written again).
    const later = new Date(Date.now() + 5_000)
    fs.utimesSync(path.join(w.mirror, 'chalkish', 'package.json'), later, later)
    w.stage('2.2')
    expect(w.pools()).toHaveLength(2)
    // An install that upgraded a nested package in place: only the nested dir moves.
    fs.mkdirSync(path.join(w.mirror, 'chalkish', 'node_modules', 'inner'), { recursive: true })
    w.stage('2.5')
    expect(w.pools()).toHaveLength(3)
    fs.mkdirSync(path.join(w.repo, 'packages', 'plugin-kit'))
    fs.writeFileSync(path.join(w.repo, 'packages', 'plugin-kit', 'package.json'), JSON.stringify({ name: '@open-walnut/plugin-kit' }))
    fs.symlinkSync(path.join(w.repo, 'packages', 'plugin-kit'), path.join(w.repo, 'node_modules', '@open-walnut', 'plugin-kit'))
    const s = w.stage('3.3')
    expect(w.pools()).toHaveLength(4)
    expect(fs.realpathSync(path.join(s, 'plugin-source', 'node_modules', '@open-walnut', 'plugin-kit'))).toBe(fs.realpathSync(path.join(s, 'plugin-source', 'packages', 'plugin-kit')))
  })

  it('the LKG links into a kept copy of the pool, which outlives the temp volume; a borrowing rollback stage gets links, not a copy', async () => {
    const w = world()
    const s = w.stage('1.1')
    const lkgTmp = `${w.lkg}.tmp`
    fs.mkdirSync(lkgTmp)
    const carry = bash([FNS(), w.vars, `carry_plugin_source '${s}' '${lkgTmp}' '${w.lkg}'`, `mv '${lkgTmp}' '${w.lkg}'`].join('\n'))
    expect(carry.status, carry.stderr).toBe(0)
    const ps = path.join(w.lkg, 'plugin-source')
    const keep = fs.readFileSync(path.join(ps, '.walnut-plugin-deps'), 'utf-8').trim()
    expect(keep.startsWith(path.join(w.root, 'state', 'open-walnut-plugin-deps') + '/')).toBe(true)
    expect(filesIn(path.join(ps, 'node_modules'))).toBe(0)
    // Every link leads into the kept copy, none into the temp volume.
    expect(fs.readlinkSync(path.join(ps, 'node_modules', 'chalkish'))).toBe(path.join(keep, 'node_modules', 'chalkish'))
    expect(fs.readlinkSync(path.join(ps, 'node_modules', '@scope', 'scoped'))).toBe(path.join(keep, 'node_modules', '@scope', 'scoped'))
    expect(fs.readFileSync(path.join(w.lkg, '.walnut-plugin-source'), 'utf-8').trim()).toBe(ps)
    // A rollback stage borrows the LKG's dependencies; one a process runs from gets links of its own
    // before the LKG is replaced, never a copy of the install.
    const rb = path.join(w.temp, 'open-walnut-stage.rollback.1.1')
    fs.mkdirSync(path.join(rb, 'dist-bin'), { recursive: true })
    expect(bash([FNS(), w.vars, `carry_plugin_source '${w.lkg}' '${rb}' '' borrow`].join('\n')).status).toBe(0)
    const rnm = path.join(rb, 'plugin-source', 'node_modules')
    expect(fs.lstatSync(rnm).isSymbolicLink()).toBe(true)
    const file = path.join(rb, 'dist-bin', 'walnut-x')
    fs.writeFileSync(file, 'sleep 60\n')
    const live = spawn('bash', [file], { stdio: 'ignore' })
    try {
      // Until the process table names it (the stage's live check reads command lines).
      for (let i = 0; i < 100 && spawnSync('pgrep', ['-f', file]).status !== 0; i++) await new Promise((r) => setTimeout(r, 50))
      const un = bash([FNS(), w.vars, 'unborrow_lkg_deps'].join('\n'))
      expect(un.status, un.stderr).toBe(0)
    } finally {
      live.kill('SIGKILL')
      await new Promise((r) => live.once('exit', r))
    }
    expect(fs.lstatSync(rnm).isSymbolicLink()).toBe(false)
    expect(filesIn(rnm)).toBe(0)
    expect(fs.readFileSync(path.join(rb, 'plugin-source', '.walnut-plugin-deps'), 'utf-8').trim()).toBe(keep)
    expect(fs.realpathSync(path.join(rnm, '@open-walnut', 'plugin-api'))).toBe(fs.realpathSync(path.join(rb, 'plugin-source', 'packages', 'plugin-api')))
    // The temp volume empties (a reboot): the LKG still loads its plugins from the kept copy.
    fs.rmSync(w.temp, { recursive: true, force: true })
    fs.rmSync(path.join(w.root, 'deploy-deps'), { recursive: true, force: true })
    expect(runBundle(ps, CODE)).toEqual({ stdout: 'chalkish scoped committed', stderr: '' })
  })

  it("the service launcher's version links into the kept copy, and a stage it puts back after a reboot loads its plugins", () => {
    const w = world()
    const s = w.stage('7.7')
    const launcher = fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'scripts', 'lib', 'devprod-launcher.sh'), 'utf-8')
    const save = ['svc_copy_version', 'svc_save_version'].map((n) => new RegExp(`^${n}\\(\\) \\{\\n[\\s\\S]*?^\\}\\n`, 'm').exec(launcher)![0]).join('SVC_COPIED=\n')
    const svc = path.join(w.root, 'state', 'service')
    const r = bash([FNS(), w.vars, save, 'svc_write_run() { : > "$1"; }', `SVC_DIR='${svc}'`, `STAGE_DIR='${s}'`,
      // Copied ahead of the waits: the switch copies nothing again.
      'svc_copy_version', 'clone_copy() { echo COPIED-AGAIN; }', 'svc_save_version'].join('\n'))
    expect(r.status, r.stderr).toBe(0)
    expect(r.stdout).not.toContain('COPIED-AGAIN')
    const dev = fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'scripts', 'dev-prod.sh'), 'utf-8')
    expect(dev.indexOf('\n  svc_copy_version || ')).toBeGreaterThan(dev.indexOf('Plugin check FAILED'))
    expect(dev.indexOf('\n  svc_copy_version || ')).toBeLessThan(dev.indexOf('then dq_hold_gap; fi'))
    const version = path.join(svc, 'versions', path.basename(s))
    const ps = path.join(version, 'plugin-source')
    const keep = fs.readFileSync(path.join(ps, '.walnut-plugin-deps'), 'utf-8').trim()
    expect(keep.startsWith(path.join(w.root, 'state', 'open-walnut-plugin-deps') + '/')).toBe(true)
    expect(filesIn(path.join(ps, 'node_modules'))).toBe(0)
    expect(fs.readlinkSync(path.join(ps, 'node_modules', 'chalkish')).startsWith(keep + '/')).toBe(true)
    // A deploy that ends before the switch takes its copy with it; one that switched keeps it.
    const cleanup = /^stage_cleanup\(\) \{\n[\s\S]*?^\}\n/m.exec(dev)![0]
    const ended = path.join(w.root, 'state', 'ended')
    const other = path.join(ended, 'versions', 'open-walnut-stage.1.1')
    const mine = path.join(ended, 'versions', 'open-walnut-stage.2.2')
    for (const inUse of ['1', '0']) {
      for (const d of [other, mine]) fs.mkdirSync(d, { recursive: true })
      const c = bash([cleanup, `SVC_DIR='${ended}'`, `STAGE_DIR='${path.join(w.root, 'open-walnut-stage.2.2')}'`, `STAGE_IN_USE=${inUse}`, 'stage_cleanup'].join('\n'))
      expect(c.status, c.stderr).toBe(0)
      expect([fs.existsSync(mine), fs.existsSync(other)]).toEqual([inUse === '1', true])
    }
    // A reboot empties the temp volume; the run script copies the version back (cp -R keeps links).
    fs.rmSync(path.join(w.root, 'private-T'), { recursive: true, force: true })
    fs.rmSync(path.join(w.root, 'deploy-deps'), { recursive: true, force: true })
    fs.mkdirSync(path.join(w.root, 'private-T'))
    expect(spawnSync('cp', ['-R', `${version}/.`, `${s}/`]).status).toBe(0)
    expect(runBundle(path.join(s, 'plugin-source'), CODE)).toEqual({ stdout: 'chalkish scoped committed', stderr: '' })
  })

  it('a pool nothing names goes once unused for two hours; one a stage, version or LKG names stays', () => {
    const w = world()
    const s = w.stage('1.1')
    const named = path.join(w.poolRoot, w.pools()[0]!)
    const root = w.poolRoot
    const old = new Date(Date.now() - 3 * 3_600_000)
    const orphan = path.join(root, '0123456789abcdef')
    const fresh = path.join(root, 'fedcba9876543210.20261205')
    const cut = path.join(root, '.make.0123456789abcdef.1')
    const odd = path.join(root, 'not-a-pool')
    for (const d of [orphan, fresh, cut, odd]) fs.mkdirSync(path.join(d, 'node_modules'), { recursive: true })
    for (const d of [named, orphan, cut, odd]) fs.utimesSync(d, old, old)
    const sweep = () => bash([FNS(), w.vars, 'sweep_plugin_deps'].join('\n'))
    expect(sweep().status).toBe(0)
    expect(fs.existsSync(named)).toBe(true)
    expect(fs.existsSync(fresh)).toBe(true)
    expect(fs.existsSync(odd)).toBe(true)
    expect(fs.existsSync(orphan)).toBe(false)
    expect(fs.existsSync(cut)).toBe(false)
    // Its stage goes: the pool goes with the next sweep.
    fs.rmSync(s, { recursive: true })
    expect(sweep().status).toBe(0)
    expect(fs.existsSync(named)).toBe(false)
  })

  // macOS removes each file on the temp volume whose creation and access times are both over 3 days old.
  it("the nightly cleaner of the temp volume finds nothing old in a pool, and the files' own times stay", () => {
    const w = world()
    const old = new Date('2020-01-02T03:04:05Z')
    const each = (d: string, f: (p: string) => void): void => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name)
        if (e.isDirectory()) each(p, f); else f(p)
      }
    }
    each(w.mirror, (p) => fs.lutimesSync(p, old, old))
    w.stage('1.1')
    let files = 0
    each(path.join(w.poolRoot, w.pools()[0]!), (p) => {
      const s = fs.lstatSync(p)
      files += 1
      expect(s.atimeMs, p).toBeGreaterThan(Date.now() + 300 * 86_400_000)
      if (s.isFile()) expect(s.mtimeMs, p).toBe(old.getTime())
    })
    expect(files).toBeGreaterThan(3)
  })

  it('every stage is spared from the cleaner once it is complete, before the server runs from it', () => {
    const at = (s: string): number => { const i = script.indexOf(s); expect(i, s).toBeGreaterThan(-1); return i }
    expect(at('\nspare_from_temp_cleaner "$STAGE_DIR"')).toBeGreaterThan(at('selftest_run || selftest_rc=$?'))
    expect(at('\nspare_from_temp_cleaner "$STAGE_DIR"')).toBeLessThan(at('# ── Pre-kill smoke boot'))
    expect(fn('stage_lkg_for_rollback')).toContain('spare_from_temp_cleaner "$dir"')
  })

  it('a pool that lost files is made again at the same path, so a running stage finds them too', () => {
    const w = world()
    const a = w.stage('1.1')
    const pool = path.join(w.poolRoot, w.pools()[0]!)
    fs.rmSync(path.join(pool, 'node_modules', '@scope', 'scoped', 'package.json'))
    fs.rmSync(path.join(pool, 'node_modules', '@scope', 'scoped', 'index.js'))
    w.stage('2.2')
    expect(fs.readdirSync(w.poolRoot)).toEqual([path.basename(pool)])
    expect(runBundle(path.join(a, 'plugin-source'), CODE)).toEqual({ stdout: 'chalkish scoped committed', stderr: '' })
  })

  it('with the pool off, or a pool that cannot be made, each stage copies the install as before', () => {
    const w = world()
    for (const [name, extra] of [['1.1', "PLUGIN_DEPS_TMP=''"], ['2.2', "PLUGIN_DEPS_TMP='/dev/null/pool'"]]) {
      const ps = path.join(w.stage(name, extra), 'plugin-source')
      expect(fs.existsSync(path.join(ps, '.walnut-plugin-deps'))).toBe(false)
      expect(fs.lstatSync(path.join(ps, 'node_modules', 'chalkish')).isSymbolicLink()).toBe(false)
      expect(filesIn(path.join(ps, 'node_modules'))).toBeGreaterThan(0)
    }
    expect(w.pools()).toHaveLength(0)
  })
})
