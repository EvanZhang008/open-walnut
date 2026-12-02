/**
 * Every place Walnut keeps on a host says whether agents' build output lands there, and if so
 * which cleanup reclaims it (2026-12-01). Task directories had a build-output sweep for weeks,
 * but task workspaces (git worktrees under ~/.open-walnut-worktrees) had none: four kept
 * workspaces of finished tasks held about 8 GB of node_modules and Xcode derived data on the Mac
 * before anyone looked.
 *
 * The members are read from the source: every home folder name Walnut writes (`.open-walnut-*`
 * literals in src/) and every folder of the outside-home manifest (OUTSIDE_ENTRIES). A new one
 * fails here until it is classified below: the cleanup that reclaims its build output, or why
 * none can land in it.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { OUTSIDE_ENTRIES } from '../../src/core/home-manifest/outside-entries.js'
import { pruneTaskBuilds, pruneWorkspaceBuilds, pruneCacheEntries, pruneHostCaches } from '../../src/providers/task-dir-core.js'

const SRC = path.resolve(__dirname, '../../src')

/** Where agents build (checkouts, installs, derived data), and what reclaims it. */
const CLEANUPS = { pruneTaskBuilds, pruneWorkspaceBuilds, pruneCacheEntries, pruneHostCaches } as const
type Covered = { cleanup: keyof typeof CLEANUPS }
type Place = Covered | { none: string }

/** Folders named `.open-walnut-*` in the account's home. */
const HOME_FOLDERS: Record<string, Place> = {
  '.open-walnut-worktrees': { cleanup: 'pruneWorkspaceBuilds' },
  '.open-walnut-host': { none: 'replicas of another machine\'s Walnut: its data copies and the program it runs, no session works in them' },
  '.open-walnut-standby': { none: 'a standby\'s copy of the leader\'s data home, written only by the standby receive; no session works in it' },
  '.open-walnut-main': { none: 'the data home a leader switch moves to on the standby\'s machine, made from its standby copy; no session works in it' },
  // A name completed at run time: today only temp files written beside a file and renamed over it.
  '.open-walnut-': { none: 'the prefix of temp files (.open-walnut-<hex>.tmp), leftovers removed by tmp-sweep.ts' },
  '.open-walnut-transfers': { none: 'transfer packs (archives) between hosts, removed by their own prune (transfer/workspace.ts)' },
}

/** OUTSIDE_ENTRIES folders, by id. */
const OUTSIDE_DIRS: Record<string, Place> = {
  'state.tasks': { cleanup: 'pruneTaskBuilds' },
  'state.secrets-master': { none: 'secrets' },
  'state.vault': { none: 'the password vault' },
  'state.secrets': { none: 'secrets' },
  'state.leader-instance': { none: 'a lock' },
  'state.leader-witness': { none: 'witness records' },
  'state.approvals': { none: 'wait tokens' },
  'state.net': { none: 'network identity' },
  'state.console': { none: 'console settings' },
  'state.host-credentials': { none: 'credentials' },
  'state.clone-identity': { none: 'identity marks' },
  'state.daemon-previous': { none: 'one previous daemon build, replaced on each update' },
  'state.primary-daemon': { none: 'the tunnel daemon\'s own files' },
  'share.daemon': { none: 'the login service\'s state' },
  'share.bin': { none: 'voice helper binaries, a fixed set' },
  'share.stt-llama': { none: 'a voice runtime, one install' },
  'share.stt-mlx': { none: 'a voice runtime, one install' },
  'share.tts-mlx': { none: 'a voice runtime, one install' },
  claude: { none: 'the engine\'s own home' },
  'claude.projects': { none: 'transcripts, archived by transcript-archive.ts' },
  'claude.skills': { none: 'the engine\'s user skills' },
  'claude.plugins': { none: 'the engine\'s plugins' },
  'claude.debug': { none: 'the engine\'s debug logs' },
  'daemon-dir': { none: 'the daemon\'s own files and logs' },
  'daemon-dir.net': { none: 'network identity' },
  'log-dir': { none: 'the server\'s scratch in the system temp folder, which the OS empties' },
  'log-dir.streams': { none: 'session output streams' },
  'log-dir.term': { none: 'terminal sockets' },
  'log-dir.images': { none: 'pasted images' },
  'log-dir.pastes': { none: 'spilled pastes' },
  'home.machine-hold': { none: 'hold flags' },
  'home.session-host-launch': { none: 'the Mac app\'s launch settings' },
  'home.systemd-unit': { none: 'a service unit' },
  'home.launch-agents': { none: 'a login item' },
  'home.host-replica': { none: 'same as .open-walnut-host' },
}

/** Tool caches a host's agents fill (each exported `*CacheDirs` finder in src/), by finder. */
const HOST_CACHES: Record<string, Covered> = {
  bunTranspilerCacheDirs: { cleanup: 'pruneHostCaches' },
  bunInstallCacheDirs: { cleanup: 'pruneCacheEntries' },
}

const sources = (() => {
  const out: Array<{ file: string; text: string }> = []
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) walk(p)
      else if (/\.(ts|tsx|mjs|cjs|js)$/.test(e.name)) out.push({ file: path.relative(SRC, p), text: fs.readFileSync(p, 'utf8') })
    }
  }
  walk(SRC)
  return out
})()

function homeFolderLiterals(): string[] {
  const found = new Set<string>()
  for (const { text } of sources) {
    // Any name, also one a template or a join completes (`.open-walnut-${x}`, `.open-walnut-x.json`).
    for (const m of text.matchAll(/(\.open-walnut-(?:[a-z0-9][a-z0-9-]*[a-z0-9]|[a-z0-9])?)(?=[^a-z0-9-]|$)/g)) found.add(m[1])
  }
  return [...found].sort()
}

function cacheFinders(): string[] {
  const found = new Set<string>()
  for (const { text } of sources) for (const m of text.matchAll(/export\s+(?:async\s+)?function\s+(\w+CacheDirs)\b/g)) found.add(m[1])
  return [...found].sort()
}

describe('every place Walnut keeps on a host is classified for build output', () => {
  it('every .open-walnut-* home folder in src/', () => {
    const unclassified = homeFolderLiterals().filter((n) => !(n in HOME_FOLDERS))
    expect(unclassified, 'add each to HOME_FOLDERS: the cleanup that reclaims build output there, or why none lands there').toEqual([])
  })

  it('every folder of the outside-home manifest', () => {
    const dirs = OUTSIDE_ENTRIES.filter((e) => e.kind === 'dir').map((e) => e.id)
    const unclassified = dirs.filter((id) => !(id in OUTSIDE_DIRS))
    expect(unclassified, 'add each to OUTSIDE_DIRS: the cleanup that reclaims build output there, or why none lands there').toEqual([])
  })

  it('every tool cache finder names its pruner, and the daemon runs that pruner on it', () => {
    expect(cacheFinders()).toEqual(Object.keys(HOST_CACHES).sort())
    const daemon = sources.find((s) => s.file === path.join('providers', 'daemon-standalone.ts'))!.text
    for (const [finder, { cleanup }] of Object.entries(HOST_CACHES)) {
      expect(daemon, `${cleanup}(${finder}(...)) in daemon-standalone.ts`).toMatch(new RegExp(`${cleanup}\\(\\s*${finder}\\(`))
    }
  })

  it('names a cleanup that exists, and no stale entry', () => {
    for (const place of [...Object.values(HOME_FOLDERS), ...Object.values(OUTSIDE_DIRS), ...Object.values(HOST_CACHES)]) {
      if ('cleanup' in place) expect(typeof CLEANUPS[place.cleanup], place.cleanup).toBe('function')
    }
    const literals = new Set(homeFolderLiterals())
    expect(Object.keys(HOME_FOLDERS).filter((n) => !literals.has(n))).toEqual([])
    const ids = new Set(OUTSIDE_ENTRIES.filter((e) => e.kind === 'dir').map((e) => e.id))
    expect(Object.keys(OUTSIDE_DIRS).filter((id) => !ids.has(id))).toEqual([])
  })
})
