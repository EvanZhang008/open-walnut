/**
 * Ratchet for host_copy's user-data gate (src/core/hosts/user-data-copy.ts): a new place where
 * Walnut keeps the user's data fails here until the gate knows it.
 *
 *   1. Every top-level entry of the home manifest (src/core/home-manifest/) is judged: a SQLite
 *      store (the gate refuses every one by name), a name in DATA_HOME_FILES or DATA_HOME_DIRS, or
 *      a common name listed below with why it alone does not mark the user's data (a copy of a home
 *      is still caught by its stores and by the home's shape).
 *   2. Every source file that creates a SQLite table is judged: a store whose tables include one of
 *      WALNUT_STORE_TABLES (so a copy under any name is refused by its schema), or not a store.
 *   3. Each entry of those lists is real: a name the manifest has, a table some store creates.
 */
import { describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { homeEntries } from '../../../src/core/home-manifest/index.js'
import { DATA_HOME_DIRS, DATA_HOME_FILES, DATA_HOME_TAILS, WALNUT_STORE_TABLES, dataByName, storeFileNames } from '../../../src/core/hosts/user-data-copy.js'

const REPO = path.resolve(__dirname, '../../..')

/** Top-level names too common to mark the user's data alone (a repo or another program has them too). */
const COMMON_NAMES = new Set([
  'tasks', 'sessions', 'org', 'boards', 'topics', 'drawings', 'memory', 'MEMORY.md', 'artifacts', 'notes', 'global-notes.md',
  'knowledge', 'agent-memory', 'agent-skills', 'skills', 'CLAUDE.md', 'commands', 'actions', 'repositories', '.obsidian',
  'conversations', 'ask-walnut-launch.json', 'cron-state.json', 'cron-audit.json', 'routine-state', 'triage-state.json',
  'triggers', 'hooks', 'config.yaml', 'config.yaml.history', 'config', 'stt-vocab.txt', 'ui-prefs.json', 'auth.json',
  'secrets', 'vault', 'locked-notes-key-backup.unreadable.json', 'locked-notes-wipe-pending', 'router', 'approvals',
  'host-history-readers.json', 'browser-control.json', 'workspaces', 'sync', 'triage', 'plugins', 'plugin-data',
  'plugin-registry.json', 'plugin-files', 'plugin-stores', 'hosts', 'frequent-directories.json', 'mention-directories.json',
  'host-servers.json', 'host-expose.json', 'session-channel', 'distributed-skills', 'cloud-setup-job.json', 'code-server',
  'diagnostics', 'time-tracking', 'health', 'places', 'stt-compare', 'browser', 'local', 'server.lock.json', 'locks',
  'browser-extension', 'demo-terminal-stop.json', 'replica', 'cache', 'tmp', 'models', 'components', '.walnut-obsidian-search',
  '.smart-env', '.git', '.gitignore', 'logs', 'hook-errors.log', 'stt-debug', 'recordings', 'recording-state.json', 'bin',
  '.last-compaction', 'op-calls', 'quiet.json', 'focus-spaces.json',
])

describe('every top-level home name is judged', () => {
  const top = homeEntries().filter((e) => !e.path.includes('/') && e.path !== '')
  it.each(top.map((e) => [e.path, e.kind]))('%s (%s)', (name, kind) => {
    const judged = kind === 'sqlite' || storeFileNames().has(name) ? storeFileNames().has(name)
      : DATA_HOME_FILES.includes(name) || DATA_HOME_DIRS.includes(name) || COMMON_NAMES.has(name)
    expect(judged, `${name}: add it to DATA_HOME_FILES or DATA_HOME_DIRS in src/core/hosts/user-data-copy.ts, or to COMMON_NAMES here with why`).toBe(true)
  })

  it('every name the gate lists is a manifest name, and is refused by name', () => {
    const names = new Set(homeEntries().map((e) => e.path))
    for (const f of DATA_HOME_FILES) {
      expect(names.has(f), f).toBe(true)
      expect(dataByName(`/w/x/${f}`), f).not.toBeNull()
    }
    for (const d of DATA_HOME_DIRS) {
      expect(names.has(d), d).toBe(true)
      expect(dataByName(`/w/x/.open-walnut-copy/${d}/a`), d).not.toBeNull()
    }
    for (const t of DATA_HOME_TAILS) expect(dataByName(`/w/x/${t}`), t).not.toBeNull()
    for (const s of storeFileNames()) {
      expect(dataByName(`/w/x/${s}`), s).not.toBeNull()
      expect(dataByName(`/w/x/${s}-wal`), s).not.toBeNull()
    }
    for (const c of COMMON_NAMES) expect(DATA_HOME_FILES.includes(c) || DATA_HOME_DIRS.includes(c), c).toBe(false)
  })
})

/** Source files that create tables but hold none of the user's data. */
const NOT_STORES: Record<string, string> = {
  'src/binary/selftest.ts': 'a throwaway table that proves the SQLite binding loads',
  'src/lib/hybrid-search/query.ts': "a vocabulary view over the search index's own tables (db.ts is that store)",
  'src/core/usage/tracker.ts': 'the usage table of usage.sqlite, whose cost rollup (cost-rollup.ts) carries a table of its own',
  'src/core/notes/locked-note-residue.ts': 'names only the notes index tables (notes-index.ts is that store)',
  'src/core/leader/switch/session-hosts.ts': 'tables of the sessions database (session-db.ts is that store)',
  'src/core/companion-bases.ts': "a follower's merge bases of task writes it queued; its tasks database is task-db.ts",
}

function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) out.push(...sourceFiles(p))
    else if (/\.tsx?$/.test(e.name) && !e.name.endsWith('.d.ts')) out.push(p)
  }
  return out
}

describe('every SQLite store in src/ is known by a table of its own', () => {
  const makers = sourceFiles(path.join(REPO, 'src'))
    .map((p) => ({ rel: path.relative(REPO, p).split(path.sep).join('/'), text: fs.readFileSync(p, 'utf8') }))
    .filter((f) => /CREATE\s+(VIRTUAL\s+)?TABLE/.test(f.text))
  const tablesOf = (text: string) => [...text.matchAll(/CREATE\s+(?:VIRTUAL\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?["`]?(\w+)/g)].map((m) => m[1]!)

  it('finds the stores (the scan works)', () => {
    expect(makers.map((m) => m.rel)).toEqual(expect.arrayContaining(['src/core/session-db.ts', 'src/core/task-db.ts', 'src/core/org/threads-db.ts']))
  })

  it.each(makers.map((m) => [m.rel, m.text]))('%s', (rel, text) => {
    if (rel in NOT_STORES) return
    const tables = tablesOf(text)
    expect(tables.some((t) => WALNUT_STORE_TABLES.includes(t)),
      `${rel} creates ${tables.join(', ')}: add one table only Walnut makes to WALNUT_STORE_TABLES in src/core/hosts/user-data-copy.ts, or list the file in NOT_STORES here with why`).toBe(true)
  })

  it('every listed table is one some store creates', () => {
    const all = new Set(makers.flatMap((m) => tablesOf(m.text)))
    for (const t of WALNUT_STORE_TABLES) expect(all.has(t), t).toBe(true)
    for (const rel of Object.keys(NOT_STORES)) expect(makers.some((m) => m.rel === rel), rel).toBe(true)
  })
})
