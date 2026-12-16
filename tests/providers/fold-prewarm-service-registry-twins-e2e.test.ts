/**
 * The `--prewarm-folds` child reads the registry the server resolved for it (session-registry-path.ts).
 *
 * The bug (2026-12-15): on a host running one Walnut service (`serve` or `lead`) the session registry
 * is `<state dir>/sessions.json`, but the child always runs in mode 'start', whose registry is
 * `<runtime dir>/sessions.json`. It found no sessions there and prepared nothing. The server now names
 * the file in WALNUT_FOLD_PREWARM_REGISTRY, and the child reports which file it read.
 *
 * MACHINE SAFETY: HOME, the runtime dir, the state dir and the streams dir are temp paths; the
 * registry and the stream are made up; the child only reads them and writes `<stream>.fold.next`.
 */
import { describe, it, expect, afterEach } from 'vitest'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { testBun } from '../helpers/bun-runtime.js'
import { FOLD_PREWARM_REGISTRY_ENV, programRegistryFile, serviceRegistryFile } from '../../src/providers/session-registry-path.js'

const BUN: string | undefined = testBun()
const STANDALONE = path.resolve(__dirname, '../../src/providers/daemon-standalone.ts')
let root = ''

afterEach(() => {
  if (root) fs.rmSync(root, { recursive: true, force: true })
  root = ''
})

interface Place { home: string; runtime: string; state: string; streams: string }

function makePlace(): Place {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-prewarm-reg-')))
  const place = { home: path.join(root, 'home'), runtime: path.join(root, 'rt'), state: path.join(root, 'daemon'), streams: path.join(root, 'streams') }
  for (const dir of Object.values(place)) fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  return place
}

/** A made-up stream past the checkpoint size (8 MB), and a registry naming it. */
function registerStream(place: Place, registryFile: string): string {
  const jsonl = path.join(place.streams, 'prewarm-reg-1.jsonl')
  const line = JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'x'.repeat(1000) }] } }) + '\n'
  fs.writeFileSync(jsonl, line.repeat(Math.ceil((9 * 1024 * 1024) / line.length)))
  fs.writeFileSync(registryFile, JSON.stringify({ version: 1, sessions: { 'prewarm-reg-1': { jsonlPath: jsonl } } }))
  return jsonl
}

function runChild(place: Place, extra: Record<string, string> = {}): { sessions: number; written: number; registryFile: string } {
  const run = spawnSync(BUN!, [STANDALONE, '--prewarm-folds'], {
    env: {
      ...process.env,
      HOME: place.home,
      WALNUT_DAEMON_DIR: place.runtime,
      WALNUT_DAEMON_STATE_DIR: place.state,
      WALNUT_STREAMS_DIR: place.streams,
      WALNUT_LEGACY_STREAMS_DIR: path.join(root, 'no-legacy-streams'),
      WALNUT_SPAWN_JOURNAL: path.join(root, 'spawn-journal.jsonl'),
      ...extra,
    },
    encoding: 'utf8',
    timeout: 60_000,
  })
  expect(run.status, run.stderr).toBe(0)
  return JSON.parse(run.stdout.trim().split('\n').pop()!)
}

describe.skipIf(!BUN)('--prewarm-folds reads the registry the server named', () => {
  it('a service registry in the state dir: the child prepares its stream when the server names that file', () => {
    const place = makePlace()
    const registryFile = serviceRegistryFile(place.state)
    const jsonl = registerStream(place, registryFile)
    const summary = runChild(place, { [FOLD_PREWARM_REGISTRY_ENV]: registryFile })
    expect(summary).toMatchObject({ sessions: 1, written: 1, registryFile })
    expect(fs.existsSync(jsonl + '.fold.next')).toBe(true)
  }, 60_000)

  it('named nothing, the child reads its own mode\'s place (the runtime dir): a service registry is not there', () => {
    // What every service host got before the fix: the child cannot tell it serves a service.
    const place = makePlace()
    const jsonl = registerStream(place, serviceRegistryFile(place.state))
    const summary = runChild(place)
    expect(summary).toMatchObject({ sessions: 0, written: 0, registryFile: programRegistryFile(place.runtime) })
    expect(fs.existsSync(jsonl + '.fold.next')).toBe(false)
  }, 60_000)

  it('a daemon program\'s registry in the runtime dir (the two-process setup) is read as before', () => {
    const place = makePlace()
    const registryFile = programRegistryFile(place.runtime)
    registerStream(place, registryFile)
    expect(runChild(place, { [FOLD_PREWARM_REGISTRY_ENV]: registryFile })).toMatchObject({ sessions: 1, written: 1, registryFile })
  }, 60_000)

  it('a named registry that is missing: the child says which file it looked for and prepares nothing', () => {
    const place = makePlace()
    const registryFile = serviceRegistryFile(place.state)
    expect(runChild(place, { [FOLD_PREWARM_REGISTRY_ENV]: registryFile })).toMatchObject({ sessions: 0, written: 0, registryFile, registry: 'missing' })
  }, 60_000)

  it('a named registry that is torn: the child says so instead of preparing nothing in silence', () => {
    const place = makePlace()
    const registryFile = serviceRegistryFile(place.state)
    fs.writeFileSync(registryFile, '{"sess')
    expect(runChild(place, { [FOLD_PREWARM_REGISTRY_ENV]: registryFile })).toMatchObject({ sessions: 0, written: 0, registryFile, registry: 'unreadable' })
  }, 60_000)

  it('a relative path is not taken: the child reads its own mode\'s place', () => {
    const place = makePlace()
    expect(runChild(place, { [FOLD_PREWARM_REGISTRY_ENV]: 'daemon/sessions.json' })).toMatchObject({ registryFile: programRegistryFile(place.runtime) })
  }, 60_000)
})
