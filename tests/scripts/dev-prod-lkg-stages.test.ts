/**
 * What a deploy may delete or stop, run against real processes: the
 * last-known-good build, the stages kept for a live process, the build clones an
 * interrupted deploy left, and the servers a rehearsal's stray sweep reaps
 * (scripts/dev-prod.sh). Each case starts a stand-in process whose command line
 * names the directory, the way a server, its daemon or a session's MCP child does.
 */
import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { resolvePluginSourceTree } from '../../src/core/plugins/plugin-source-tree.js'

const SCRIPT = path.join(import.meta.dirname, '..', '..', 'scripts', 'dev-prod.sh')
const script = fs.readFileSync(SCRIPT, 'utf-8')

function fn(name: string): string {
  const m = new RegExp(`^${name}\\(\\) \\{\\n[\\s\\S]*?^\\}\\n`, 'm').exec(script)
  expect(m, `function ${name} in dev-prod.sh`).not.toBeNull()
  return m![0]
}

/** The functions that copy a stage's plugin dependencies (clone_deps and what it calls). */
function depsFns(): string {
  return [fn('spare_from_temp_cleaner'), fn('clone_dir'), fn('clone_deps')].join('\n')
}

/** The stage reap loop (top-level code), from its `for` to its `done`. */
function reapLoop(): string {
  return `${fn('sweep_old_stages')}\nsweep_old_stages\n`
}

function bash(body: string): { status: number | null; stdout: string; stderr: string } {
  const r = spawnSync('bash', ['-c', `set -euo pipefail\n${body}`], { encoding: 'utf-8' })
  return { status: r.status, stdout: r.stdout, stderr: r.stderr }
}

const dirs: string[] = []
const procs: ChildProcess[] = []
afterEach(() => {
  for (const p of procs.splice(0)) p.kill('SIGKILL')
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})

function tmp(): string {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'devprod-lkg-')))
  dirs.push(d)
  return d
}

/** An executable stand-in at `file` that just waits. */
function program(file: string, body = 'sleep 60'): string {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 })
  return file
}

/** Starts `file args...` and resolves once the process table shows it. */
async function runFrom(file: string, args: string[]): Promise<ChildProcess> {
  const p = spawn(file, args, { stdio: 'ignore' })
  procs.push(p)
  for (let i = 0; i < 50; i++) {
    const cmd = spawnSync('ps', ['-o', 'command=', '-p', String(p.pid)], { encoding: 'utf-8' }).stdout
    if (cmd.includes(file)) return p
    await new Promise((r) => setTimeout(r, 50))
  }
  throw new Error(`${file} never showed up in ps`)
}

function deadPid(): number {
  const r = spawnSync('true')
  return r.pid!
}

describe('dir_has_live_process (the LKG, whose name is not unique)', () => {
  it('finds a process running from exactly this directory, however the path is spelled', async () => {
    const root = tmp()
    const lkg = path.join(root, 'T', 'open-walnut-lkg')
    const other = path.join(root, 'rehearsal-state', 'open-walnut-lkg')
    fs.mkdirSync(lkg, { recursive: true })
    await runFrom(program(path.join(other, 'dist-bin', 'walnut-x')), ['web', '--port', '1'])
    const check = (dir: string) => bash(`${fn('dir_has_live_process')}\ndir_has_live_process '${dir}' || echo none`).stdout.trim()
    // A process from another dir of the same name is not this one's.
    expect(check(lkg)).toBe('none')
    const p = await runFrom(program(path.join(lkg, 'dist-bin', 'walnut-x')), ['__daemon', '--start'])
    expect(check(lkg)).toBe(String(p.pid))
    expect(check(`${lkg}/`)).toBe(String(p.pid))
    expect(check(lkg.replace('/T/', '/T//'))).toBe(String(p.pid))
  })
})

describe('snapshot_lkg', () => {
  function harness(root: string, lkg: string): string {
    const stage = path.join(root, 'open-walnut-stage.9.9')
    fs.mkdirSync(path.join(stage, 'dist-bin'), { recursive: true })
    fs.writeFileSync(path.join(stage, 'dist-bin', 'walnut-x'), 'new build')
    fs.mkdirSync(path.join(stage, 'runtime', 'id-new'), { recursive: true })
    return [fn('clone_copy'), depsFns(), fn('carry_plugin_source'), fn('dir_has_live_process'), fn('stage_has_live_process'),
      fn('unborrow_lkg_deps'), fn('snapshot_lkg'),
      `STAGE_DIR='${stage}'`, `STAGE_ROOT='${root}'`, `LKG_DIR='${lkg}'`, `SERVE_ROOT='${root}'`, `REPO_ROOT='${root}'`,
      'snapshot_lkg'].join('\n')
  }

  it('never replaces an LKG that a process still runs from, and replaces it once nothing does', async () => {
    // 2026-10-23 review: a daemon respawned from a rollback server's LKG path
    // survived the next deploy, whose snapshot deleted its executable and tree.
    const root = tmp()
    const lkg = path.join(root, 'open-walnut-lkg')
    const live = program(path.join(lkg, 'dist-bin', 'walnut-x'))
    fs.mkdirSync(path.join(lkg, 'runtime', 'id-old'), { recursive: true })
    const p = await runFrom(live, ['__daemon', '--start'])
    const kept = bash(harness(root, lkg))
    expect(kept.status, kept.stderr).toBe(0)
    expect(kept.stderr).toMatch(new RegExp(`Keeping the last-known-good build at ${lkg}: process ${p.pid} still runs from it`))
    expect(fs.existsSync(path.join(lkg, 'runtime', 'id-old'))).toBe(true)
    expect(fs.readFileSync(live, 'utf-8')).toContain('sleep 60')

    p.kill('SIGKILL')
    await new Promise((r) => p.once('exit', r))
    const replaced = bash(harness(root, lkg))
    expect(replaced.status, replaced.stderr).toBe(0)
    expect(fs.readFileSync(path.join(lkg, 'dist-bin', 'walnut-x'), 'utf-8')).toBe('new build')
    expect(fs.existsSync(path.join(lkg, 'runtime', 'id-new'))).toBe(true)
    expect(fs.existsSync(path.join(lkg, 'runtime', 'id-old'))).toBe(false)
    expect(fs.readFileSync(path.join(lkg, '.walnut-source-root'), 'utf-8').trim()).toBe(root)
  })

  // stage_plugin_source: the committed src/ plugins import from rides into the LKG, its
  // marker renamed to the LKG's own copy (a rollback server never reads the checkout's),
  // with its own copy of the dependencies: the LKG outlives the stage it came from.
  it("carries the stage's plugin source and its own copy of the dependencies, marker pointing at the LKG's copy", () => {
    const root = tmp()
    const lkg = path.join(root, 'open-walnut-lkg')
    const script = harness(root, lkg)
    const stage = path.join(root, 'open-walnut-stage.9.9')
    const copy = path.join(stage, 'plugin-source')
    fs.mkdirSync(path.join(copy, 'src', 'integrations'), { recursive: true })
    fs.writeFileSync(path.join(copy, 'src', 'integrations', 'x.ts'), 'committed')
    fs.mkdirSync(path.join(copy, 'packages', 'plugin-api'), { recursive: true })
    fs.writeFileSync(path.join(copy, 'packages', 'plugin-api', 'index.js'), "export const api = 'staged'\n")
    fakePackage(path.join(copy, 'node_modules'), 'chalkish')
    fs.mkdirSync(path.join(copy, 'node_modules', '@open-walnut'))
    fs.symlinkSync('../../packages/plugin-api', path.join(copy, 'node_modules', '@open-walnut', 'plugin-api'))
    fs.writeFileSync(path.join(stage, '.walnut-plugin-source'), `${copy}\n`)
    fs.mkdirSync(path.join(copy, '.plugin-cache'))
    fs.writeFileSync(path.join(copy, '.plugin-cache', 'old-bundle.mjs'), '')
    const r = bash(script)
    expect(r.status, r.stderr).toBe(0)
    const carried = path.join(lkg, 'plugin-source')
    expect(fs.readFileSync(path.join(carried, 'src', 'integrations', 'x.ts'), 'utf-8')).toBe('committed')
    // Bundles are rebuilt per process; the stage's old ones are not carried.
    expect(fs.existsSync(path.join(carried, '.plugin-cache'))).toBe(false)
    expect(fs.lstatSync(path.join(carried, 'node_modules')).isSymbolicLink()).toBe(false)
    expect(fs.readFileSync(path.join(lkg, '.walnut-plugin-source'), 'utf-8').trim()).toBe(carried)
    // The stage goes (the next deploy reaps it); the LKG's plugins still resolve.
    fs.rmSync(stage, { recursive: true, force: true })
    expect(runBundle(carried, "import { mark } from 'chalkish'\nimport { api } from '@open-walnut/plugin-api'\nconsole.log(mark, api)\n"))
      .toEqual({ stdout: 'chalkish staged', stderr: '' })
    expect(fs.realpathSync(path.join(carried, 'node_modules', '@open-walnut', 'plugin-api'))).toBe(path.join(carried, 'packages', 'plugin-api'))
  })

  // An LKG an older deploy left links the checkout's node_modules: its next carry copies it.
  it('copies the dependencies an older stage linked in, so the copy no longer reads the checkout', () => {
    const root = tmp()
    const lkg = path.join(root, 'open-walnut-lkg')
    const script = harness(root, lkg)
    const stage = path.join(root, 'open-walnut-stage.9.9')
    fs.mkdirSync(path.join(stage, 'plugin-source', 'src', 'integrations'), { recursive: true })
    fakePackage(path.join(root, 'checkout', 'node_modules'), 'chalkish')
    fs.symlinkSync(path.join(root, 'checkout', 'node_modules'), path.join(stage, 'plugin-source', 'node_modules'))
    const r = bash(script)
    expect(r.status, r.stderr).toBe(0)
    fs.rmSync(path.join(root, 'checkout'), { recursive: true, force: true })
    expect(runBundle(path.join(lkg, 'plugin-source'), "import { mark } from 'chalkish'\nconsole.log(mark)\n").stdout).toBe('chalkish')
  })

  // A rollback stage borrows the LKG's dependencies (production is down while it is made).
  // Its server is gone by the next snapshot, but the daemon and session children it left
  // may live for days: they get their own copy, and the LKG is still replaced.
  it('gives a rollback stage something still runs from its own copy of the borrowed dependencies, then replaces the LKG', async () => {
    const root = tmp()
    const lkg = path.join(root, 'open-walnut-lkg')
    fakePackage(path.join(lkg, 'plugin-source', 'node_modules'), 'chalkish')
    fs.mkdirSync(path.join(lkg, 'plugin-source', 'packages', 'plugin-api'), { recursive: true })
    fs.mkdirSync(path.join(lkg, 'plugin-source', 'node_modules', '@open-walnut'))
    fs.symlinkSync('../../packages/plugin-api', path.join(lkg, 'plugin-source', 'node_modules', '@open-walnut', 'plugin-api'))
    const borrowing = (name: string) => {
      const stage = path.join(root, name)
      fs.mkdirSync(path.join(stage, 'plugin-source', 'packages', 'plugin-api'), { recursive: true })
      fs.symlinkSync(path.join(lkg, 'plugin-source', 'node_modules'), path.join(stage, 'plugin-source', 'node_modules'))
      return stage
    }
    const live = borrowing('open-walnut-stage.rollback.1.1')
    const dead = borrowing('open-walnut-stage.rollback.2.2')
    await runFrom(program(path.join(live, 'dist-bin', 'walnut-x')), ['__daemon', '--start'])
    const r = bash(harness(root, lkg))
    expect(r.status, r.stderr).toBe(0)
    expect(fs.readFileSync(path.join(lkg, 'dist-bin', 'walnut-x'), 'utf-8')).toBe('new build')
    const own = path.join(live, 'plugin-source', 'node_modules')
    expect(fs.lstatSync(own).isSymbolicLink()).toBe(false)
    expect(fs.readFileSync(path.join(own, 'chalkish', 'index.js'), 'utf-8')).toContain('chalkish')
    expect(fs.realpathSync(path.join(own, '@open-walnut', 'plugin-api'))).toBe(path.join(live, 'plugin-source', 'packages', 'plugin-api'))
    expect(fs.existsSync(path.join(live, 'plugin-source', 'node_modules.new'))).toBe(false)
    // Nothing runs from the other: the stage reaper takes it, no copy is made.
    expect(fs.lstatSync(path.join(dead, 'plugin-source', 'node_modules')).isSymbolicLink()).toBe(true)
  })

  it('writes no marker for a plugin source whose dependencies are gone, so the loader reads the serve root', () => {
    const root = tmp()
    const lkg = path.join(root, 'open-walnut-lkg')
    const stage = path.join(root, 'open-walnut-stage.9.9')
    fs.mkdirSync(path.join(stage, 'plugin-source', 'src', 'integrations'), { recursive: true })
    fs.symlinkSync(path.join(root, 'gone', 'node_modules'), path.join(stage, 'plugin-source', 'node_modules'))
    const r = bash(harness(root, lkg))
    expect(r.status, r.stderr).toBe(0)
    expect(fs.existsSync(path.join(lkg, '.walnut-plugin-source'))).toBe(false)
    expect(fs.existsSync(path.join(lkg, 'plugin-source'))).toBe(false)
    expect(fs.readFileSync(path.join(lkg, '.walnut-source-root'), 'utf-8').trim()).toBe(root)
  })
})

/** A package `name` in node_modules `nm` whose module exports `mark = name`. */
function fakePackage(nm: string, name: string): void {
  fs.mkdirSync(path.join(nm, name), { recursive: true })
  fs.writeFileSync(path.join(nm, name, 'package.json'), JSON.stringify({ name, type: 'module', main: 'index.js' }))
  fs.writeFileSync(path.join(nm, name, 'index.js'), `export const mark = '${name}'\n`)
}

/** Runs `code` as a plugin bundle in `sourceRoot`/.plugin-cache, where the loader writes one (integration-loader.ts). */
function runBundle(sourceRoot: string, code: string): { stdout: string; stderr: string } {
  fs.mkdirSync(path.join(sourceRoot, '.plugin-cache'), { recursive: true })
  const bundle = path.join(sourceRoot, '.plugin-cache', `p-${Math.random().toString(36).slice(2)}.mjs`)
  fs.writeFileSync(bundle, code)
  const run = spawnSync(process.execPath, [bundle], { encoding: 'utf-8' })
  return { stdout: run.stdout.trim(), stderr: run.stderr }
}

describe('stage_plugin_source', () => {
  const dirsLine = () => /^PLUGIN_SOURCE_DIRS=.*$/m.exec(script)![0]
  const stageScript = (repo: string, serve: string, stage: string, extra = '') =>
    [fn('clone_copy'), depsFns(), dirsLine(), fn('stage_plugin_source'), extra, `REPO_ROOT='${repo}'`, `SERVE_ROOT='${serve}'`,
      `stage_plugin_source '${stage}'`].join('\n')

  // 2026-11-17 22:39 UTC: the stage's node_modules linked the checkout's; another task's
  // cleanup removed that node_modules, the loader fell back to the compiled file's runtime
  // tree, and a plugin store update rolled back ("Cannot find package 'chalk'"). The stage
  // now holds its own copy of the build's dependencies: with the checkout's node_modules,
  // the deploy mirror and the build clone all gone, the plugins still load.
  it("keeps loading plugins when the checkout's node_modules is gone: the stage holds its own copy", () => {
    const root = tmp()
    const repo = path.join(root, 'clone')
    const serve = path.join(root, 'serve')
    const mirror = path.join(root, 'deploy-deps', 'abc', 'node_modules')
    const stage = path.join(root, 'open-walnut-stage.2.2')
    fs.mkdirSync(path.join(repo, 'src', 'integrations'), { recursive: true })
    fs.mkdirSync(path.join(repo, 'packages', 'plugin-api'), { recursive: true })
    fs.writeFileSync(path.join(repo, 'packages', 'plugin-api', 'index.js'), "export const api = 'committed'\n")
    fs.writeFileSync(path.join(repo, 'packages', 'plugin-api', 'package.json'), JSON.stringify({ name: '@open-walnut/plugin-api', type: 'module', main: 'index.js' }))
    fs.writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ name: 'x', type: 'module' }))
    fakePackage(path.join(serve, 'node_modules'), 'chalkish')
    // A committed deploy's clone: each entry links into the deploy's mirror, the
    // workspace package into the clone's own packages/ (scripts/deploy-committed.sh).
    fakePackage(mirror, 'chalkish')
    fakePackage(path.join(mirror, '@scope'), 'scoped')
    fs.mkdirSync(path.join(mirror, '.bin'))
    fs.symlinkSync('../chalkish/index.js', path.join(mirror, '.bin', 'chalkish'))
    fs.mkdirSync(path.join(repo, 'node_modules', '@open-walnut'), { recursive: true })
    for (const e of ['chalkish', '@scope', '.bin']) fs.symlinkSync(path.join(mirror, e), path.join(repo, 'node_modules', e))
    fs.symlinkSync(path.join(repo, 'packages', 'plugin-api'), path.join(repo, 'node_modules', '@open-walnut', 'plugin-api'))
    fs.mkdirSync(stage)
    const r = bash(stageScript(repo, serve, stage))
    expect(r.status, r.stderr).toBe(0)
    const copy = path.join(stage, 'plugin-source')

    // Nothing in the copy leads out of the stage.
    const outward: string[] = []
    const walk = (d: string) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name)
        if (e.isSymbolicLink()) { if (!fs.realpathSync(p).startsWith(`${stage}/`)) outward.push(p) }
        else if (e.isDirectory()) walk(p)
      }
    }
    walk(copy)
    expect(outward).toEqual([])
    // One copy of a workspace package: the staged packages/ that src/ imports by path.
    expect(fs.realpathSync(path.join(copy, 'node_modules', '@open-walnut', 'plugin-api'))).toBe(path.join(copy, 'packages', 'plugin-api'))

    // The checkout's install goes (a reinstall, a cleanup), and so do the mirror and the clone.
    for (const d of [path.join(serve, 'node_modules'), path.join(root, 'deploy-deps'), repo]) fs.rmSync(d, { recursive: true, force: true })
    // The loader still picks the stage's copy, from the compiled file's runtime tree under it...
    const runtime = path.join(stage, 'runtime', '0.0.0-abc')
    fs.mkdirSync(runtime, { recursive: true })
    expect(resolvePluginSourceTree(runtime, null)).toEqual({ srcIntegrationsDir: path.join(copy, 'src', 'integrations'), nodeModulesRoot: copy })
    // ...and a bundle written there resolves every package.
    const code = "import { mark } from 'chalkish'\nimport { mark as s } from '@scope/scoped'\nimport { api } from '@open-walnut/plugin-api'\nconsole.log(mark, s, api)\n"
    expect(runBundle(copy, code)).toEqual({ stdout: 'chalkish scoped committed', stderr: '' })
  })

  it('stages nothing, and says so, when the dependencies cannot be copied (plugins read the serve root as before)', () => {
    const root = tmp()
    const repo = path.join(root, 'clone')
    fs.mkdirSync(path.join(repo, 'src', 'integrations'), { recursive: true })
    fs.writeFileSync(path.join(repo, 'package.json'), '{}')
    fakePackage(path.join(repo, 'node_modules'), 'chalkish')
    const stage = path.join(root, 'stage')
    fs.mkdirSync(stage)
    const r = bash(stageScript(repo, root, stage, 'clone_dir() { return 1; }'))
    expect(r.status, r.stderr).toBe(0)
    expect(r.stderr).toContain(`could not stage the built source and dependencies for plugins; they read ${root}/src and its node_modules`)
    expect(fs.readdirSync(stage)).toEqual([])
  })
  // ca9bfc2bc review: the staged copy had src/ alone, so a bundle written in its
  // .plugin-cache found no package.json above it, and a `#ws` import (package.json
  // `imports`) failed at load time ("Cannot find package '#ws'").
  it("stages the commit's src/ and package.json, so a bundle in its .plugin-cache resolves the package's own # imports", () => {
    const root = tmp()
    const repo = path.join(root, 'clone')
    const serve = path.join(root, 'serve')
    const stage = path.join(root, 'open-walnut-stage.1.1')
    fs.mkdirSync(path.join(repo, 'src', 'integrations'), { recursive: true })
    fs.mkdirSync(path.join(repo, 'packages', 'plugin-api', 'src'), { recursive: true })
    fs.writeFileSync(path.join(repo, 'packages', 'plugin-api', 'src', 'binding.ts'), "export const binding = 'packages'\n")
    fs.writeFileSync(path.join(repo, 'src', 'probe.ts'), "export { binding } from '../packages/plugin-api/src/binding.ts'\nexport const probe = 'committed'\n")
    const imports = { '#probe': { bun: './src/probe.ts', default: './src/probe.ts' } }
    fs.writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ name: 'x', type: 'module', imports }))
    fs.mkdirSync(path.join(repo, 'node_modules'), { recursive: true })
    fs.mkdirSync(path.join(serve, 'node_modules'), { recursive: true })
    fs.mkdirSync(stage)
    const r = bash(stageScript(repo, serve, stage))
    expect(r.status, r.stderr).toBe(0)
    const copy = path.join(stage, 'plugin-source')
    expect(fs.readFileSync(path.join(stage, '.walnut-plugin-source'), 'utf-8').trim()).toBe(copy)
    fs.mkdirSync(path.join(copy, '.plugin-cache'))
    const bundle = path.join(copy, '.plugin-cache', 'p.mjs')
    fs.writeFileSync(bundle, "import { probe, binding } from '#probe'\nconsole.log(probe, binding)\n")
    const run = spawnSync(process.execPath, [bundle], { encoding: 'utf-8' })
    expect(run.stderr).toBe('')
    expect(run.stdout.trim()).toBe('committed packages')
  })

  // ca9bfc2bc's first deploy: src/lib/sqlite.ts imports ../../packages/plugin-api, which
  // the copy lacked, so an installed plugin failed its pre-kill check. Every top-level dir
  // a src/ file reaches by a relative import must be staged (node_modules is copied).
  it('stages every top-level directory src/ imports from', () => {
    const repoRoot = path.join(import.meta.dirname, '..', '..')
    const reached = new Set<string>()
    const walk = (d: string) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name)
        if (e.isDirectory()) walk(p)
        else if (/\.(ts|tsx|mts|js|mjs|cjs)$/.test(e.name)) {
          for (const m of fs.readFileSync(p, 'utf-8').matchAll(/(?:from|import|require)\s*\(?\s*["'](\.\.?\/[^"']+)["']/g)) {
            const top = path.relative(repoRoot, path.resolve(path.dirname(p), m[1])).split(path.sep)[0]
            if (top !== 'src' && top !== 'node_modules') reached.add(top)
          }
        }
      }
    }
    walk(path.join(repoRoot, 'src'))
    expect(reached.size).toBeGreaterThan(0)
    const staged = /^PLUGIN_SOURCE_DIRS="([^"]*)"$/m.exec(script)![1].split(/\s+/)
    expect(staged).toContain('src')
    for (const top of reached) expect(staged, `src/ imports from ${top}/`).toContain(top)
  })

  // `bun run dev:prod` builds the serve root itself: its plugins get the same snapshot.
  it('stages a snapshot too when the deploy builds the serve root itself', () => {
    const root = tmp()
    fs.mkdirSync(path.join(root, 'src', 'integrations'), { recursive: true })
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'x', type: 'module' }))
    fs.mkdirSync(path.join(root, 'packages'))
    fakePackage(path.join(root, 'node_modules'), 'chalkish')
    const stage = path.join(root, 'stage')
    fs.mkdirSync(stage)
    const r = bash(stageScript(root, root, stage))
    expect(r.status, r.stderr).toBe(0)
    const copy = path.join(stage, 'plugin-source')
    expect(fs.readFileSync(path.join(stage, '.walnut-plugin-source'), 'utf-8').trim()).toBe(copy)
    fs.rmSync(path.join(root, 'node_modules'), { recursive: true, force: true })
    expect(runBundle(copy, "import { mark } from 'chalkish'\nconsole.log(mark)\n").stdout).toBe('chalkish')
  })
})

describe('rollback_to_lkg', () => {
  function harness(root: string, lkg: string): string {
    const checker = program(path.join(root, 'check-runtime'), 'printf "CHECK %s\\n" "$*"; exit "${ROLLBACK_CHECK_EXIT:-0}"')
    return [fn('clone_copy'), depsFns(), fn('carry_plugin_source'), fn('stage_lkg_for_rollback'), fn('lkg_file'), fn('restore_serving_dist'), fn('rollback_to_lkg'),
      'launch_server() { printf "LAUNCH %s\\n" "$*"; }',
      'wait_for_config_ready() { return 0; }',
      `BUN_BIN='${checker}'`, `REPO_ROOT='${root}/repo'`, `REHEARSAL_HOME='${root}/data'`,
      `STAGE_ROOT='${root}'`, `LKG_DIR='${lkg}'`, `SERVE_ROOT='${root}/serve'`, 'MACHINE_TARGET=darwin-arm64',
      'PORT=1', 'rollback_to_lkg'].join('\n')
  }

  it('starts the compiled file from a stage cloned from the LKG, never from the LKG itself', () => {
    const root = tmp()
    const lkg = path.join(root, 'open-walnut-lkg')
    program(path.join(lkg, 'dist-bin', 'walnut-darwin-arm64'))
    program(path.join(lkg, 'dist-bin', 'walnut-linux-x64'))
    fs.mkdirSync(path.join(lkg, 'runtime', 'id-1', 'dist'), { recursive: true })
    fs.mkdirSync(path.join(lkg, 'plugin-source', 'src', 'integrations'), { recursive: true })
    fakePackage(path.join(lkg, 'plugin-source', 'node_modules'), 'chalkish')
    const r = bash(harness(root, lkg))
    expect(r.status, r.stderr).toBe(0)
    const m = /^LAUNCH (.+)$/m.exec(r.stdout)
    expect(m, r.stdout + r.stderr).not.toBeNull()
    const launched = m![1]
    expect(launched.startsWith(`${root}/open-walnut-stage.rollback.`)).toBe(true)
    expect(launched.endsWith('/dist-bin/walnut-darwin-arm64')).toBe(true)
    const stage = path.dirname(path.dirname(launched))
    // The stage carries what the server reads: its runtime tree, its siblings, the checkout marker.
    expect(fs.existsSync(path.join(stage, 'runtime', 'id-1', 'dist'))).toBe(true)
    expect(fs.existsSync(path.join(stage, 'dist-bin', 'walnut-linux-x64'))).toBe(true)
    expect(fs.readFileSync(path.join(stage, '.walnut-source-root'), 'utf-8').trim()).toBe(`${root}/serve`)
    // Production is down: the plugin dependencies are borrowed from the LKG, not copied
    // (unborrow_lkg_deps gives it its own copy before the LKG is replaced).
    expect(fs.readFileSync(path.join(stage, '.walnut-plugin-source'), 'utf-8').trim()).toBe(path.join(stage, 'plugin-source'))
    expect(fs.readlinkSync(path.join(stage, 'plugin-source', 'node_modules'))).toBe(path.join(lkg, 'plugin-source', 'node_modules'))
  })

  it('reads the old temp snapshot until the first one lands off the temp dir, and stages it too', () => {
    const root = tmp()
    const legacy = path.join(root, 'tmp', 'open-walnut-lkg')
    program(path.join(legacy, 'dist-bin', 'walnut-darwin-arm64'))
    const r = bash([harness(root, path.join(root, 'state', 'open-walnut-lkg')).replace(/\nrollback_to_lkg$/, ''),
      `LKG_LEGACY_DIR='${legacy}'`, 'rollback_to_lkg'].join('\n'))
    expect(r.status, r.stderr).toBe(0)
    const launched = /^LAUNCH (.+)$/m.exec(r.stdout)![1]
    expect(launched.startsWith(`${root}/open-walnut-stage.rollback.`)).toBe(true)
    expect(launched.endsWith('/dist-bin/walnut-darwin-arm64')).toBe(true)
    // A WALNUT_DEVPROD_LKG_DIR the caller named is the only place read.
    const named = bash([harness(root, path.join(root, 'state', 'open-walnut-lkg')).replace(/\nrollback_to_lkg$/, ''),
      `LKG_LEGACY_DIR='${legacy}'`, `WALNUT_DEVPROD_LKG_DIR='${root}/state/open-walnut-lkg'`, 'rollback_to_lkg'].join('\n'))
    expect(named.stdout).not.toMatch(/^LAUNCH/m)
    expect(named.stderr).toMatch(/No last-known-good file at/)
  })

  it('a refused data compatibility check stages and launches nothing', () => {
    const root = tmp()
    const lkg = path.join(root, 'open-walnut-lkg')
    const file = program(path.join(lkg, 'dist-bin', 'walnut-darwin-arm64'))
    const r = bash(`export ROLLBACK_CHECK_EXIT=1\n${harness(root, lkg)}`)
    expect(r.status, r.stderr).toBe(0)
    expect(r.stdout).toContain(`CHECK ${root}/repo/scripts/lib/rollback-data-check.mjs ${file} ${root}/data`)
    expect(r.stdout).not.toMatch(/^LAUNCH/m)
    expect(r.stderr).toContain('Rollback data check failed; the last-known-good server was not started.')
    expect(fs.readdirSync(root).filter((name) => name.startsWith('open-walnut-stage.rollback.'))).toEqual([])
  })

  it('never starts a Node LKG an older deploy left: it names it and leaves the port unserved', () => {
    const root = tmp()
    const lkg = path.join(root, 'open-walnut-lkg')
    fs.mkdirSync(path.join(lkg, 'dist'), { recursive: true })
    fs.writeFileSync(path.join(lkg, 'dist', 'cli.js'), '// cli')
    fs.writeFileSync(path.join(lkg, 'package.json'), '{"version":"1.2.3"}')
    const r = bash(harness(root, lkg))
    expect(r.status, r.stderr).toBe(0)
    expect(r.stdout).not.toMatch(/^LAUNCH/m)
    expect(r.stderr).toMatch(/is a Node build, which Walnut can no longer run; :1 is left unserved/)
    // Nothing was staged for it.
    expect(fs.readdirSync(root).filter((n) => n.startsWith('open-walnut-stage.rollback.'))).toEqual([])
  })

  it('says so when there is no LKG at all', () => {
    const root = tmp()
    const r = bash(harness(root, path.join(root, 'open-walnut-lkg')))
    expect(r.status, r.stderr).toBe(0)
    expect(r.stdout).not.toMatch(/^LAUNCH/m)
    expect(r.stderr).toMatch(/No last-known-good file at .*open-walnut-lkg; :1 is left unserved/)
  })
})

describe('the stage reaper', () => {
  it('removes dead stages, and strips the Linux files from a stage kept only for a daemon', async () => {
    // 2026-10-23 review: one live MCP child held a 537 MB stage, 476 MB of it the
    // four Linux files only a serving server reads.
    const root = tmp()
    const tag = `t${process.pid}x${Date.now()}`
    const stage = (name: string) => path.join(root, `open-walnut-stage.${tag}.${name}`)
    const files = (dir: string) => {
      for (const t of ['darwin-arm64', 'linux-x64', 'linux-arm64-musl']) program(path.join(dir, 'dist-bin', `walnut-${t}`))
      fs.mkdirSync(path.join(dir, 'runtime', 'id'), { recursive: true })
    }
    for (const n of ['dead', 'daemon', 'web', 'current']) files(stage(n))
    await runFrom(path.join(stage('daemon'), 'dist-bin', 'walnut-darwin-arm64'), ['__daemon', '--start'])
    await runFrom(path.join(stage('web'), 'dist-bin', 'walnut-darwin-arm64'), ['web', '--port', '1'])
    const r = bash([fn('stage_has_live_process'), fn('stage_serves_web'),
      `STAGE_ROOT='${root}'`, `STAGE_DIR='${stage('current')}'`, `LKG_DIR='${root}/elsewhere'`, 'MACHINE_TARGET=darwin-arm64', reapLoop()].join('\n'))
    expect(r.status, r.stderr).toBe(0)
    expect(fs.existsSync(stage('dead'))).toBe(false)
    expect(fs.readdirSync(path.join(stage('daemon'), 'dist-bin'))).toEqual(['walnut-darwin-arm64'])
    expect(fs.existsSync(path.join(stage('daemon'), 'runtime', 'id'))).toBe(true)
    expect(fs.readdirSync(path.join(stage('web'), 'dist-bin')).sort()).toEqual(['walnut-darwin-arm64', 'walnut-linux-arm64-musl', 'walnut-linux-x64'])
    expect(fs.readdirSync(path.join(stage('current'), 'dist-bin'))).toHaveLength(3)
  })
})

describe('the stage sweep at the end of a deploy', () => {
  it('runs again once the new server serves, before the success stamp, so the replaced server\'s stage goes now', () => {
    const calls = [...script.matchAll(/^sweep_old_stages$/gm)].map((m) => m.index!)
    expect(calls).toHaveLength(2)
    const ready = script.indexOf('if ! snapshot_lkg; then')
    const stamp = script.indexOf('date +%s > "$SUCCESS_STAMP"')
    expect(ready).toBeGreaterThan(-1)
    expect(calls[1]).toBeGreaterThan(ready)
    expect(calls[1]).toBeLessThan(stamp)
    // The first pass still runs before the launch (a full temp volume is found before the kill).
    expect(calls[0]).toBeLessThan(script.indexOf('rollback_to_lkg() {'))
  })

  it('deletes no stage while :$PORT is dark: the first pass runs before the stop, nothing between the stop and the launch removes a tree', () => {
    // 2026-11-21: the first pass ran right after the stop, and deleting the old 2 GB stage held the
    // port dark for 10 to 47 s in 7 of 15 deploys (the stop and the bind took about 4 s together).
    const calls = [...script.matchAll(/^sweep_old_stages$/gm)].map((m) => m.index!)
    const stop = script.indexOf('\nSTOP_STARTED=1\n')
    const launch = script.indexOf('\nlaunch_server "$SERVER_FILE"\n')
    expect(stop).toBeGreaterThan(-1)
    expect(launch).toBeGreaterThan(stop)
    // Before the drain too: a delete after it lets new turns start that the stop then cuts.
    expect(calls[0]).toBeLessThan(script.indexOf('\ndrain_active_turns\n'))
    expect(script.indexOf('\ndrain_active_turns\n')).toBeLessThan(stop)
    expect(calls.filter((c) => c > stop && c < launch)).toEqual([])
    // Top-level code on that path (function bodies are indented and run elsewhere) removes no tree.
    const dark = script.slice(stop, launch).split('\n').filter((l) => /^(rm -[a-zA-Z]*[rR]|find\b.*-delete|sweep_)/.test(l))
    expect(dark).toEqual([])
  })

  it('removes every earlier stage nothing runs from, and keeps the LKG, this deploy\'s stage and one a process runs from', async () => {
    const root = tmp()
    const tag = `t${process.pid}x${Date.now()}`
    const stage = (name: string) => path.join(root, `open-walnut-stage.${tag}.${name}`)
    for (const n of ['old1', 'old2', 'rollback', 'session', 'current']) program(path.join(stage(n), 'dist-bin', 'walnut-darwin-arm64'))
    // An LKG named like a stage (a rehearsal may put it beside them) is never swept, even when idle.
    const lkg = stage('lkg')
    program(path.join(lkg, 'dist-bin', 'walnut-darwin-arm64'))
    await runFrom(path.join(stage('session'), 'dist-bin', 'walnut-darwin-arm64'), ['--session-host', '--'])
    const r = bash([fn('stage_has_live_process'), fn('stage_serves_web'),
      `STAGE_ROOT='${root}'`, `STAGE_DIR='${stage('current')}'`, `LKG_DIR='${lkg}/'`, 'MACHINE_TARGET=darwin-arm64', reapLoop()].join('\n'))
    expect(r.status, r.stderr).toBe(0)
    for (const n of ['old1', 'old2', 'rollback']) expect(fs.existsSync(stage(n)), n).toBe(false)
    for (const n of ['session', 'current', 'lkg']) expect(fs.existsSync(stage(n)), n).toBe(true)
  })
})

describe('sweep_build_clones', () => {
  it('removes only a clone an interrupted deploy left: ours, older than the lock, its deploy gone, nothing running from it', async () => {
    const root = tmp()
    const clone = (sha: string, pid: number) => {
      const d = path.join(root, `open-walnut-build.${sha}.${pid}`)
      fs.mkdirSync(path.join(d, 'scripts'), { recursive: true })
      return d
    }
    const dead = deadPid()
    const self = clone('000000000000', dead)
    const stale = clone('111111111111', dead)
    const ownerAlive = clone('222222222222', process.pid)
    const newer = clone('333333333333', dead)
    const inUse = clone('444444444444', dead)
    const odd = path.join(root, 'open-walnut-build.not-a-clone')
    fs.mkdirSync(odd)
    const old = new Date(Date.now() - 3_600_000)
    for (const d of [self, stale, ownerAlive, inUse, odd]) fs.utimesSync(d, old, old)
    const lock = path.join(root, 'lock')
    fs.mkdirSync(lock)
    const later = new Date(Date.now() + 60_000)
    fs.utimesSync(newer, later, later)
    await runFrom(program(path.join(inUse, 'scripts', 'job.sh')), [])
    const r = bash([fn('sweep_build_clones'), `REPO_ROOT='${self}'`, `LOCK_DIR='${lock}'`, 'REHEARSAL=0', 'REHEARSAL_ROOT=', `TMPDIR='${root}'`, 'sweep_build_clones'].join('\n'))
    expect(r.status, r.stderr).toBe(0)
    expect(r.stdout.trim()).toBe(`Removed a build clone an interrupted deploy left: ${stale}`)
    for (const d of [self, ownerAlive, newer, inUse, odd]) expect(fs.existsSync(d), d).toBe(true)
    expect(fs.existsSync(stale)).toBe(false)
  })

  it('from the kept build clone, also sweeps TMPDIR, where a deploy that found it in use made its fresh clone', () => {
    const root = tmp()
    const self = path.join(root, 'kept', 'open-walnut-build.reuse')
    const temp = path.join(root, 'tmp')
    const stale = path.join(temp, `open-walnut-build.111111111111.${deadPid()}`)
    for (const d of [self, stale]) fs.mkdirSync(d, { recursive: true })
    const old = new Date(Date.now() - 3_600_000)
    fs.utimesSync(stale, old, old)
    fs.mkdirSync(path.join(root, 'lock'))
    const sweep = (rehearsal: string) => bash([fn('sweep_build_clones'), `REPO_ROOT='${self}'`, `LOCK_DIR='${root}/lock'`, `REHEARSAL=${rehearsal}`, `REHEARSAL_ROOT='${root}'`, `TMPDIR='${temp}'`, 'sweep_build_clones'].join('\n'))
    // A rehearsal never reaches TMPDIR.
    expect(sweep('1').status).toBe(0)
    expect(fs.existsSync(stale)).toBe(true)
    const r = sweep('0')
    expect(r.status, r.stderr).toBe(0)
    expect(r.stdout.trim()).toBe(`Removed a build clone an interrupted deploy left: ${stale}`)
    expect(fs.existsSync(self)).toBe(true)
  })

  it('in a rehearsal, never sweeps outside the rehearsal dir', () => {
    const root = tmp()
    const self = path.join(root, `open-walnut-build.000000000000.${deadPid()}`)
    const stale = path.join(root, `open-walnut-build.111111111111.${deadPid()}`)
    for (const d of [self, stale]) fs.mkdirSync(d)
    const old = new Date(Date.now() - 3_600_000)
    fs.utimesSync(stale, old, old)
    fs.mkdirSync(path.join(root, 'lock'))
    const r = bash([fn('sweep_build_clones'), `REPO_ROOT='${self}'`, `LOCK_DIR='${root}/lock'`, 'REHEARSAL=1', `REHEARSAL_ROOT='${root}/elsewhere'`, 'sweep_build_clones'].join('\n'))
    expect(r.status, r.stderr).toBe(0)
    expect(fs.existsSync(stale)).toBe(true)
  })
})

describe('the stray sweep in a rehearsal', () => {
  it('reaps only a server on its port that runs from one of its own stages', async () => {
    // 2026-10-23 review: the sweep reaped any server whose command line named the
    // rehearsal's port, wherever it ran from. `kill` is a stand-in that only
    // reports a signal (and delivers it to our own stand-in), so nothing else on
    // this machine can be touched by the test, whatever the sweep decides.
    const root = tmp()
    const state = path.join(root, 'rehearsal-state')
    const port = String(40000 + (process.pid % 9000))
    const own = await runFrom(program(path.join(state, 'open-walnut-stage.1.2', 'dist-bin', 'walnut-darwin-arm64')), ['web', '--port', port])
    const foreign = await runFrom(program(path.join(root, 'other', 'open-walnut-stage.3.4', 'dist-bin', 'walnut-darwin-arm64')), ['web', '--port', port])
    const noPort = await runFrom(program(path.join(state, 'open-walnut-stage.5.6', 'dist-bin', 'walnut-darwin-arm64')), ['web'])
    const otherPort = await runFrom(program(path.join(state, 'open-walnut-stage.7.8', 'dist-bin', 'walnut-darwin-arm64')), ['web', '--port', `${port}1`])
    const start = script.indexOf('self_pid=$$\n')
    const end = script.indexOf('\ndone\n', script.indexOf('Reaping stray', start))
    expect(start).toBeGreaterThan(-1)
    expect(end).toBeGreaterThan(start)
    const r = bash([fn('rehearsal_owns_pid'),
      `kill() { if [[ "$1" == "-0" ]]; then command kill -0 "$2"; return; fi; echo "SIGNAL $1 $2"; if [[ "$2" == "${own.pid}" ]]; then command kill "$1" "$2"; fi; }`,
      `TMPDIR='${state}'`, `LKG_DIR='${state}/open-walnut-lkg'`, `REPO_ROOT='${root}/repo'`, `SERVE_ROOT='${root}/repo'`,
      `PORT=${port}`, 'REHEARSAL=1', script.slice(start, end + '\ndone\n'.length)].join('\n'))
    expect(r.status, r.stderr).toBe(0)
    expect(r.stderr).toMatch(new RegExp(`Reaping stray Walnut server PID ${own.pid} `))
    const signalled = [...r.stdout.matchAll(/^SIGNAL -\d+ (\d+)$/gm)].map((m) => Number(m[1]))
    expect(new Set(signalled)).toEqual(new Set([own.pid]))
    for (const p of [foreign, noPort, otherPort]) expect(signalled).not.toContain(p.pid)
  })
})
