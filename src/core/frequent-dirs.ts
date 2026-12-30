/**
 * Persistent frequent-directories store.
 *
 * Replaces the on-the-fly scan of all sessions in the working-dirs API.
 * Data lives at ~/.open-walnut/frequent-directories.json.
 *
 * - First access auto-compiles from sessions.json if the file doesn't exist.
 * - Session start calls recordDirectory() for incremental updates.
 * - Manual recompile available via compileFromSessions().
 */

import fs from 'node:fs'
import path from 'node:path'
import { FREQUENT_DIRS_FILE, PROJECTS_MEMORY_DIR, WALNUT_HOME } from '../constants.js'
import { isLocalFallbackFolder } from './sessions/task-dir-place.js'
import type { SessionEngine } from './types.js'
import { log } from '../logging/index.js'
import { isInboxProject } from './inbox-project.js'
import { withoutPodFolders } from './pods/rows.js'

/** A project a folder use votes for: never the Inbox, the unfiled pile ('' or 'Inbox'), which names no repository. */
function votable(project: string | undefined): project is string {
  return !!project && !isInboxProject(project)
}

// ── Types ──

export interface FrequentDirEntry {
  cwd: string
  host: string | null
  count: number
  lastUsed: string // ISO timestamp
  /** Advisory tally of which project's tasks ran in this directory. Replaces the
   *  retired categoryVotes; the old persisted key is simply ignored (votes
   *  restart from zero — this is a hint, never a source of truth). */
  projectVotes: Record<string, number>
  /** Last launch config the user picked in Quick Start for this directory.
   *  `model` stores the picker's RAW value (catalog full provider ID or legacy
   *  alias id) — NOT the CLI-normalized form — so the launcher dropdown can
   *  re-select it verbatim. Absent = user last launched with Auto + Claude. */
  lastLaunch?: LaunchPrefs
}

export interface LaunchPrefs {
  model?: string
  /** Persisted STORAGE shape: the default engine is absent, never spelled out
   *  (same contract as SessionRecord.engine / normalizeEngine). */
  engine?: Exclude<SessionEngine, 'claude'>
}

interface FrequentDirsStore {
  version: 1
  compiledAt: string
  directories: FrequentDirEntry[]
}

// ── In-process write lock (same pattern as session-tracker) ──

let writeLock: Promise<void> = Promise.resolve()

function withWriteLock<T>(fn: () => Promise<T>): Promise<T> {
  const prev = writeLock
  let resolve: () => void
  writeLock = new Promise<void>(r => { resolve = r })
  return prev.then(fn).finally(() => resolve!())
}

// ── Read / Write ──

/**
 * '' and null both mean "this machine". A caller that passed `host: ''` once
 * filed the same folder under a second key, and the launcher drew two identical
 * "walnut · Local" chips. Fold every spelling into null (summing uses) on read,
 * so a store written before the writers were fixed heals on its next write.
 */
function foldLocalSpellings(store: FrequentDirsStore): FrequentDirsStore {
  const byKey = new Map<string, FrequentDirEntry>()
  for (const d of store.directories) {
    const host = d.host || null
    const key = `${d.cwd}::${host ?? '__local__'}`
    const kept = byKey.get(key)
    if (!kept) {
      byKey.set(key, { ...d, host })
      continue
    }
    kept.count += d.count
    if (Date.parse(d.lastUsed) > Date.parse(kept.lastUsed)) kept.lastUsed = d.lastUsed
    const votes = { ...(kept.projectVotes ?? {}) }
    for (const [project, n] of Object.entries(d.projectVotes ?? {})) votes[project] = (votes[project] ?? 0) + n
    kept.projectVotes = votes
    kept.lastLaunch ??= d.lastLaunch
  }
  store.directories = [...byKey.values()]
  return store
}

/**
 * A folder Walnut picked, never one a person picks again, so never a suggestion: the
 * data dir itself (Personal AI sessions run there), a task's own directory and an old
 * project memory folder (the fallback for a task with no folder, task-dir-place.ts).
 * A store written before 2026-10-31 still lists memory folders; they drop on read.
 */
function walnutPickedLocal(cwd: string): boolean {
  const r = path.resolve(cwd)
  return r === path.resolve(WALNUT_HOME) || isLocalFallbackFolder(r, PROJECTS_MEMORY_DIR)
}

async function walnutPicked(cwd: string, host: string | null): Promise<boolean> {
  if (!host) return walnutPickedLocal(cwd)
  const { isFallbackFolder } = await import('./sessions/task-dir-place.js')
  return isFallbackFolder(cwd, host)
}

function readStore(): FrequentDirsStore | null {
  try {
    if (!fs.existsSync(FREQUENT_DIRS_FILE)) return null
    const raw = fs.readFileSync(FREQUENT_DIRS_FILE, 'utf-8')
    const parsed = JSON.parse(raw)
    // Schema validation: reject corrupted or incompatible data
    if (parsed?.version !== 1 || !Array.isArray(parsed?.directories)) return null
    const store = parsed as FrequentDirsStore
    store.directories = store.directories.filter((d) => d?.host || !d?.cwd || !walnutPickedLocal(d.cwd))
    return foldLocalSpellings(store)
  } catch (err) {
    log.session.debug('frequent-dirs: failed to read store', {
      error: err instanceof Error ? err.message : String(err),
    })
    return null
  }
}

function writeStore(store: FrequentDirsStore): void {
  fs.mkdirSync(path.dirname(FREQUENT_DIRS_FILE), { recursive: true })
  fs.writeFileSync(FREQUENT_DIRS_FILE, JSON.stringify(store, null, 2))
}

// ── Public API ──

/**
 * Get all frequent directories. Auto-compiles from sessions on first access.
 */
export async function getFrequentDirs(): Promise<FrequentDirEntry[]> {
  let store = readStore()
  if (!store) {
    await compileFromSessions()
    store = readStore()
  }
  // A folder in a task's own pod is that task's alone (core/pods/rows.ts): no place for another task.
  return withoutPodFolders(store?.directories ?? [])
}

/**
 * The launcher relevance formula, shared by GET /api/sessions/working-dirs
 * (web launcher) and GET /api/v1/sessions/launch-options (mobile) so the two
 * pickers can never drift: frequency 30% + recency 70%, each normalized to
 * the max across the given entries. Higher = better. maxAgeMs/maxCount are
 * floored at 1 so a single-entry (age 0) store doesn't divide by zero.
 */
export function scoreFrequentDir(
  entry: Pick<FrequentDirEntry, 'count' | 'lastUsed'>,
  now: number,
  maxAgeMs: number,
  maxCount: number,
): number {
  const ageMs = now - new Date(entry.lastUsed).getTime()
  const recencyScore = 1 - ageMs / Math.max(1, maxAgeMs)
  const freqScore = entry.count / Math.max(1, maxCount)
  return freqScore * 0.3 + recencyScore * 0.7
}

/**
 * Record a directory usage (called on session start).
 * Increments count, updates lastUsed, adds a project vote.
 */
export async function recordDirectory(cwd: string, hostArg: string | null, project?: string): Promise<void> {
  const host = hostArg || null
  // The Walnut data dir is where Personal-AI sessions run (main chat lanes,
  // Ask Walnut) — it is never a coding folder. Recording it made it the
  // highest-frequency entry, so fresh drafts opened POINTING AT the config/db
  // directory and quick chips offered it as a workspace. A task's own directory
  // is the same kind of folder, one per task (walnutPicked).
  if (await walnutPicked(cwd, host)) return
  return withWriteLock(async () => {
    let store = readStore()
    if (!store) {
      // First time — compile from history, then apply this entry on top
      await compileFromSessionsInternal()
      store = readStore()
      if (!store) {
        store = { version: 1, compiledAt: new Date().toISOString(), directories: [] }
      }
    }

    const key = `${cwd}::${host ?? '__local__'}`
    let entry = store.directories.find(d => `${d.cwd}::${d.host ?? '__local__'}` === key)

    if (entry) {
      entry.count++
      entry.lastUsed = new Date().toISOString()
      if (votable(project)) {
        // Legacy rows persisted before the project-only refactor have no
        // projectVotes key — treat that as an empty tally.
        entry.projectVotes ??= {}
        entry.projectVotes[project] = (entry.projectVotes[project] ?? 0) + 1
      }
    } else {
      const votes: Record<string, number> = {}
      if (votable(project)) votes[project] = 1
      store.directories.push({
        cwd,
        host,
        count: 1,
        lastUsed: new Date().toISOString(),
        projectVotes: votes,
      })
    }

    writeStore(store)
  })
}

/** One directory use for recordDirectoryUses. */
export interface DirectoryUse {
  cwd: string
  host: string | null
  project?: string
  /** When the use happened (ISO). Default now; an older time never moves lastUsed back. */
  usedAt?: string
}

/**
 * Record several uses in ONE read and ONE write (the external-session import files
 * a whole tick of sessions at once, many of them days old). `usedAt` keeps an old
 * session from ranking as if it ran just now. A store that does not exist yet is
 * compiled from sessions.json, which already holds these sessions, so nothing is
 * added on top of that compile (it would count each of them twice).
 */
export async function recordDirectoryUses(uses: readonly DirectoryUse[]): Promise<void> {
  const kept: DirectoryUse[] = []
  for (const u of uses) {
    const use = { ...u, host: u.host || null }
    if (use.cwd && !(await walnutPicked(use.cwd, use.host))) kept.push(use)
  }
  if (kept.length === 0) return
  return withWriteLock(async () => {
    let store = readStore()
    if (!store) {
      await compileFromSessionsInternal()
      if (readStore()) return
      store = { version: 1, compiledAt: new Date().toISOString(), directories: [] }
    }
    const now = new Date().toISOString()
    for (const use of kept) {
      const at = use.usedAt && Number.isFinite(Date.parse(use.usedAt)) ? new Date(use.usedAt).toISOString() : now
      const key = `${use.cwd}::${use.host ?? '__local__'}`
      const entry = store.directories.find(d => `${d.cwd}::${d.host ?? '__local__'}` === key)
      if (entry) {
        entry.count++
        if (!(Date.parse(entry.lastUsed) >= Date.parse(at))) entry.lastUsed = at
        if (votable(use.project)) {
          entry.projectVotes ??= {}
          entry.projectVotes[use.project] = (entry.projectVotes[use.project] ?? 0) + 1
        }
      } else {
        store.directories.push({
          cwd: use.cwd, host: use.host, count: 1, lastUsed: at,
          projectVotes: votable(use.project) ? { [use.project]: 1 } : {},
        })
      }
    }
    writeStore(store)
  })
}

/**
 * Record the launch config picked for a directory (called on quick-start).
 * Always overwrites: launching with Auto/Claude (all-undefined prefs) CLEARS
 * the memory — "remember last time" includes remembering the reset.
 * Creates a placeholder entry (count 0) when the dir has no history yet;
 * recordDirectory() at spawn time increments it to a real entry.
 */
export async function recordLaunchPrefs(cwd: string, hostArg: string | null, prefs: LaunchPrefs): Promise<void> {
  const host = hostArg || null
  return withWriteLock(async () => {
    let store = readStore()
    if (!store) {
      await compileFromSessionsInternal()
      store = readStore()
      if (!store) {
        store = { version: 1, compiledAt: new Date().toISOString(), directories: [] }
      }
    }

    const key = `${cwd}::${host ?? '__local__'}`
    let entry = store.directories.find(d => `${d.cwd}::${d.host ?? '__local__'}` === key)
    if (!entry) {
      entry = { cwd, host, count: 0, lastUsed: new Date().toISOString(), projectVotes: {} }
      store.directories.push(entry)
    }

    const hasPrefs = prefs.model !== undefined || prefs.engine !== undefined
    if (hasPrefs) {
      entry.lastLaunch = { ...(prefs.model !== undefined && { model: prefs.model }), ...(prefs.engine !== undefined && { engine: prefs.engine }) }
    } else {
      delete entry.lastLaunch
    }

    writeStore(store)
  })
}

/**
 * One-time compile from sessions.json. Rebuilds the entire store.
 */
export async function compileFromSessions(): Promise<void> {
  return withWriteLock(compileFromSessionsInternal)
}

/**
 * Internal compile (must be called within writeLock or from recordDirectory's lock).
 */
async function compileFromSessionsInternal(): Promise<void> {
  try {
    // lastLaunch prefs only live in this store (sessions.json doesn't carry
    // them) — carry them across the rebuild or a manual recompile wipes them.
    const prevLaunch = new Map<string, LaunchPrefs>()
    for (const d of readStore()?.directories ?? []) {
      if (d.lastLaunch) prevLaunch.set(`${d.cwd}::${d.host ?? '__local__'}`, d.lastLaunch)
    }

    const { listSessions, isTriageSession } = await import('./session-tracker.js')
    const { listTasks } = await import('./task-manager.js')

    const sessions = await listSessions()
    const tasks = await listTasks()

    // Build taskId → project map (Inbox tasks contribute no vote)
    const taskProjectMap = new Map<string, string>()
    for (const t of tasks) {
      if (votable(t.project)) taskProjectMap.set(t.id, t.project)
    }

    // Aggregate by cwd::host
    const dirMap = new Map<string, FrequentDirEntry>()

    // A remote host's fallback test, asked once per host (its task-dir root).
    const remotePicked = new Map<string, Map<string, boolean>>()
    const pickedOn = async (cwd: string, host: string) => {
      let seen = remotePicked.get(host)
      if (!seen) remotePicked.set(host, (seen = new Map()))
      if (!seen.has(cwd)) seen.set(cwd, await walnutPicked(cwd, host))
      return seen.get(cwd)!
    }

    for (const s of sessions) {
      if (!s.cwd) continue
      if (!s.host ? walnutPickedLocal(s.cwd) : await pickedOn(s.cwd, s.host)) continue
      if (isTriageSession(s)) continue
      // Lane sessions (chat lanes, side threads) inherit their parent's cwd —
      // counting them would let one conversation stuff the launcher's ranking.
      if (s.lane) continue
      if (s.archived) continue

      const key = `${s.cwd}::${s.host || '__local__'}`
      const project = s.taskId ? taskProjectMap.get(s.taskId) : undefined
      const existing = dirMap.get(key)

      if (existing) {
        existing.count++
        if (s.startedAt > existing.lastUsed) existing.lastUsed = s.startedAt
        if (project) {
          existing.projectVotes[project] = (existing.projectVotes[project] ?? 0) + 1
        }
      } else {
        const votes: Record<string, number> = {}
        if (project) votes[project] = 1
        dirMap.set(key, {
          cwd: s.cwd,
          host: s.host || null,
          count: 1,
          lastUsed: s.startedAt,
          projectVotes: votes,
        })
      }
    }

    const directories = Array.from(dirMap.values())
    const rebuiltKeys = new Set<string>()
    for (const d of directories) {
      const key = `${d.cwd}::${d.host ?? '__local__'}`
      rebuiltKeys.add(key)
      const launch = prevLaunch.get(key)
      if (launch) d.lastLaunch = launch
    }
    // A dir with launch memory but no session record yet (spawn failed, or the
    // session hasn't landed in sessions.json) must survive the rebuild as a
    // count-0 placeholder — recompile is maintenance, not a memory wipe.
    for (const [key, launch] of prevLaunch) {
      if (rebuiltKeys.has(key)) continue
      const sep = key.lastIndexOf('::')
      const host = key.slice(sep + 2)
      directories.push({
        cwd: key.slice(0, sep),
        host: host === '__local__' ? null : host,
        count: 0,
        lastUsed: new Date().toISOString(),
        projectVotes: {},
        lastLaunch: launch,
      })
    }

    const store: FrequentDirsStore = {
      version: 1,
      compiledAt: new Date().toISOString(),
      directories,
    }

    writeStore(store)
    log.session.info('frequent-dirs: compiled from sessions', { count: store.directories.length })
  } catch (err) {
    log.session.warn('frequent-dirs: compile failed', { error: err instanceof Error ? err.message : String(err) })
  }
}
