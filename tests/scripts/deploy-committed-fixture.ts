/**
 * The throwaway repo and runner of the deploy-committed.sh tests: a checkout with a peer's
 * uncommitted edits, a stub dev-prod.sh that reports what it saw, and a run that never reads the
 * real production server. Each run keeps the kept build clone off and inside the fixture unless a
 * test turns it on (WALNUT_DEPLOY_REUSE_BUILD).
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { gitChildEnv } from '../../src/lib/git-env.js'

export const WRAPPER = path.join(import.meta.dirname, '..', '..', 'scripts', 'deploy-committed.sh')
export const ROOT = path.join(import.meta.dirname, '..', '..')
const roots: string[] = []

/** Removes every fixture root made since the last call (each test file calls it in afterEach). */
export function cleanupRoots() {
  for (const r of roots.splice(0)) fs.rmSync(r, { recursive: true, force: true })
}

export const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env: gitChildEnv(), stdio: 'pipe' }).toString().trim()

/** The stub records where it ran and what the workspace and dependency links resolve to. */
export const STUB = `#!/usr/bin/env bash
# knows WALNUT_DEVPROD_SERVE_ROOT
set -euo pipefail
here="$(cd "$(dirname "\${BASH_SOURCE[0]}")/.." && pwd -P)"
{
  echo "serve=$WALNUT_DEVPROD_SERVE_ROOT"
  echo "here=$here"
  echo "cwd=$(pwd -P)"
  echo "ws=$(cd node_modules/@acme/lib && pwd -P)"
  echo "ws_file=$(cat node_modules/@acme/lib/index.js)"
  echo "dep=$(cd node_modules/leftpad && pwd -P)"
  echo "scoped_dep=$(cd node_modules/@acme/other && pwd -P)"
  echo "web_dep=$(cd web/node_modules && pwd -P)"
  echo "app=$(cat app.txt)"
  echo "dry=\${WALNUT_DEVPROD_DRY_RUN:-}"
  echo "sqlite=$(cat vendor/sqlite/darwin/stamp.json 2>/dev/null || echo none)"
  echo "sqlite_link=$([ -L vendor/sqlite ] && echo yes || echo no)"
} > "$WALNUT_TEST_REPORT"
`

export function fixture(opts: { stub?: string } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'deploy-committed-')))
  roots.push(root)
  const repo = path.join(root, 'repo')
  fs.mkdirSync(path.join(repo, 'scripts'), { recursive: true })
  fs.mkdirSync(path.join(repo, 'packages', 'lib'), { recursive: true })
  fs.mkdirSync(path.join(repo, 'web'), { recursive: true })
  fs.writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ name: 'open-walnut', workspaces: ['packages/lib'] }))
  fs.writeFileSync(path.join(repo, 'packages', 'lib', 'package.json'), JSON.stringify({ name: '@acme/lib' }))
  fs.writeFileSync(path.join(repo, 'packages', 'lib', 'index.js'), 'committed lib\n')
  fs.writeFileSync(path.join(repo, 'web', 'index.html'), '<p>app</p>\n')
  fs.writeFileSync(path.join(repo, 'app.txt'), 'committed app\n')
  fs.copyFileSync(WRAPPER, path.join(repo, 'scripts', 'deploy-committed.sh'))
  // Its queue library: the skip of a deploy that changes nothing production runs records through it.
  fs.mkdirSync(path.join(repo, 'scripts', 'lib'), { recursive: true })
  fs.copyFileSync(path.join(path.dirname(WRAPPER), 'lib', 'deploy-queue.sh'), path.join(repo, 'scripts', 'lib', 'deploy-queue.sh'))
  fs.writeFileSync(path.join(repo, 'scripts', 'dev-prod.sh'), opts.stub ?? STUB)
  fs.writeFileSync(path.join(repo, '.gitignore'), 'node_modules\n')
  git(repo, 'init', '-q', '-b', 'main')
  git(repo, '-c', 'user.email=t@example.com', '-c', 'user.name=t', 'add', '-A')
  git(repo, '-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '-m', 'base')
  // The checkout's dependencies, as npm lays them out: a workspace link into its own packages/.
  fs.mkdirSync(path.join(repo, 'node_modules', 'leftpad'), { recursive: true })
  fs.mkdirSync(path.join(repo, 'node_modules', '@acme', 'other'), { recursive: true })
  fs.symlinkSync('../../packages/lib', path.join(repo, 'node_modules', '@acme', 'lib'))
  fs.mkdirSync(path.join(repo, 'web', 'node_modules'), { recursive: true })
  // A peer's uncommitted edits: neither may reach the build.
  fs.writeFileSync(path.join(repo, 'app.txt'), 'half-written app\n')
  fs.writeFileSync(path.join(repo, 'packages', 'lib', 'index.js'), 'half-written lib\n')
  const tmp = path.join(root, 'tmp')
  fs.mkdirSync(tmp)
  return { repo, tmp, report: path.join(root, 'report.txt') }
}

export function run(f: ReturnType<typeof fixture>, env: Record<string, string> = {}, args: string[] = []) {
  const r = spawnSync('bash', [path.join(f.repo, 'scripts', 'deploy-committed.sh'), ...args], {
    cwd: f.repo,
    encoding: 'utf-8',
    // Never read the real production server: a config file stands in for it. The deploy
    // itself, not its queue (tests/scripts/deploy-queue.test.ts), is what these pin.
    env: { ...gitChildEnv(), TMPDIR: f.tmp, WALNUT_TEST_REPORT: f.report, WALNUT_DEPLOY_CONFIG_URL: `file://${f.tmp}/no-config.json`, WALNUT_DEPLOY_QUEUE: '0', WALNUT_DEPLOY_DEPS_MIRROR: '0', WALNUT_DEPLOY_DEPS_DIR: path.join(f.tmp, '..', 'deps'), WALNUT_DEPLOY_QUEUE_DIR: path.join(f.tmp, '..', 'queue'), WALNUT_DEPLOY_REUSE_BUILD: '0', WALNUT_DEPLOY_BUILD_DIR: path.join(f.tmp, '..', 'build'), ...env },
  })
  const report = fs.existsSync(f.report)
    ? Object.fromEntries(fs.readFileSync(f.report, 'utf-8').trim().split('\n').map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]))
    : null
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, report }
}
