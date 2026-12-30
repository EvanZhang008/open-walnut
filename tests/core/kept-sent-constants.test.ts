/**
 * The real src/constants.ts, started fresh with a home dir and no WALNUT_DAEMON_DIR (a server with
 * no overrides), keeps what a person sent under `$HOME/.local/state` and not at the scratch path a
 * reboot empties. Every other test runs isolated (its constants are mocked or point at a temp dir),
 * so this is the one place the production choice is read as production makes it.
 *
 * It runs in a child process, with its own HOME in a temp dir and a clean environment: it never
 * touches the real home dir or the real /tmp/open-walnut (importing the constants only reads).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chooseLocalLogDir, SHARED_DAEMON_DIR, type DaemonDirDeps } from '../../src/lib/daemon-dir.js'
import { chooseKeptSentDir, SENT_KINDS } from '../../src/lib/kept-sent-dirs.js'

const ROOT = path.resolve(import.meta.dirname, '../..')

describe('the constants of a server with no overrides', () => {
  let dir: string
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kept-sent-constants-')) })
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }) })

  function read(env: Record<string, string>): Record<string, string> {
    const script = path.join(dir, 'print-constants.ts') // the script is in its own dir, not in the source tree
    fs.writeFileSync(script, `
      const c = await import(process.argv[2]!);
      process.stdout.write(JSON.stringify({
        LOG_DIR: c.LOG_DIR, IMAGES_DIR: c.IMAGES_DIR, PASTES_DIR: c.PASTES_DIR,
        KEPT_IMAGES_DIR: c.KEPT_IMAGES_DIR, KEPT_PASTES_DIR: c.KEPT_PASTES_DIR,
      }));
    `)
    const r = spawnSync(process.execPath, [script, path.join(ROOT, 'src/constants.ts')], {
      // The script lies outside the checkout, so it names the default home itself (src/lib/unnamed-home.ts).
      env: { PATH: process.env.PATH ?? '', OPEN_WALNUT_HOME: path.join(env.HOME ?? dir, '.open-walnut'), ...env }, encoding: 'utf8', timeout: 60_000,
    })
    expect(r.status, r.stderr).toBe(0)
    return JSON.parse(r.stdout.trim().split('\n').at(-1)!) as Record<string, string>
  }

  it('keeps the pictures and the pastes in the state dir of the home, beside the logs, and not at the scratch path', () => {
    const home = path.join(dir, 'home')
    fs.mkdirSync(home)
    const c = read({ HOME: home })

    expect(c.IMAGES_DIR).toBe(path.join(c.LOG_DIR!, 'images'))
    expect(c.PASTES_DIR).toBe(path.join(c.LOG_DIR!, 'pastes'))
    // Where the log dir is /tmp/open-walnut (a machine where it is ours or free) the bytes are in
    // the state dir; where it already is under the home (another user owns /tmp/open-walnut) they stay in it.
    if (c.LOG_DIR === '/tmp/open-walnut') {
      expect(c.KEPT_IMAGES_DIR).toBe(path.join(home, '.local', 'state', 'open-walnut', 'images'))
      expect(c.KEPT_PASTES_DIR).toBe(path.join(home, '.local', 'state', 'open-walnut', 'pastes'))
    } else {
      expect(c.LOG_DIR!.startsWith(home + path.sep)).toBe(true)
      expect(c.KEPT_IMAGES_DIR).toBe(c.IMAGES_DIR)
    }
    // Under the home, and never the scratch path itself (the temp home of this test is under /tmp too, so
    // "not under a temp dir" would say nothing here).
    expect(c.KEPT_IMAGES_DIR!.startsWith(home + path.sep)).toBe(true)
    expect(c.KEPT_PASTES_DIR!.startsWith(home + path.sep)).toBe(true)
    if (c.LOG_DIR === '/tmp/open-walnut') {
      expect(c.KEPT_IMAGES_DIR).not.toBe(c.IMAGES_DIR)
      expect(c.KEPT_PASTES_DIR).not.toBe(c.PASTES_DIR)
    }
  })

  it('XDG_STATE_HOME moves them with the logs', () => {
    const home = path.join(dir, 'home')
    const state = path.join(dir, 'state')
    fs.mkdirSync(home)
    const c = read({ HOME: home, XDG_STATE_HOME: state })
    if (c.LOG_DIR === '/tmp/open-walnut') {
      expect(c.KEPT_IMAGES_DIR).toBe(path.join(state, 'open-walnut', 'images'))
      expect(c.KEPT_PASTES_DIR).toBe(path.join(state, 'open-walnut', 'pastes'))
    } else {
      expect(c.KEPT_IMAGES_DIR).toBe(c.IMAGES_DIR)
    }
  })

  it('an isolated server (WALNUT_DAEMON_DIR names its own dir) keeps them where it saves them', () => {
    const home = path.join(dir, 'home')
    const iso = path.join(dir, 'iso')
    fs.mkdirSync(home)
    const c = read({ HOME: home, WALNUT_DAEMON_DIR: iso })
    expect(c.KEPT_IMAGES_DIR).toBe(path.join(iso, 'images'))
    expect(c.KEPT_PASTES_DIR).toBe(path.join(iso, 'pastes'))
  })
})

/**
 * The choice with a fake machine: the child process above reads the real /tmp/open-walnut, whose
 * owner decides whether the log dir is that one or one under the home (there is no seam to give the
 * child a scratch place of its own without touching the process manager's files). This one always
 * runs both cases, with no file system.
 */
describe('the kept dirs for each log dir the machine can give', () => {
  const ME = 501
  const fake = (sharedOwner: number | null): DaemonDirDeps => ({
    lstat: (p) => (p === SHARED_DAEMON_DIR && sharedOwner !== null
      ? ({ uid: sharedOwner, mtimeMs: 0, isDirectory: () => true, isFile: () => false, isSymbolicLink: () => false } as never)
      : null),
    readFile: () => null,
    alive: () => false,
    uid: () => ME,
    userName: () => 'me',
    platform: 'linux',
    bootTimeMs: () => 1_000,
    rootsOwnHome: () => true,
    dirProblem: () => null,
    list: () => [],
  })

  it.each(SENT_KINDS)('%s: /tmp/open-walnut is ours or free, so the bytes go to the state dir, never to the scratch path', (kind) => {
    for (const owner of [ME, null]) {
      const env = { HOME: '/home/me' }
      const log = chooseLocalLogDir(env, fake(owner))
      expect(log).toEqual({ dir: SHARED_DAEMON_DIR, explicit: false, fallback: false })
      const kept = chooseKeptSentDir(env, log, kind)
      expect(kept).toBe(`/home/me/.local/state/open-walnut/${kind}`)
      expect(kept).not.toBe(path.join(log.dir, kind))
    }
  })

  it.each(SENT_KINDS)('%s: another user owns /tmp/open-walnut, so the log dir is already in the home and they stay in it', (kind) => {
    const env = { HOME: '/home/me' }
    const log = chooseLocalLogDir(env, fake(ME + 1))
    expect(log.fallback).toBe(true)
    expect(chooseKeptSentDir(env, log, kind)).toBe(path.join(log.dir, kind))
    expect(log.dir.startsWith('/home/me/')).toBe(true)
  })
})
