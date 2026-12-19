/**
 * An edit of config.yaml made outside Walnut (an editor, an AI session's file
 * tools, a script) takes effect like a Settings save.
 *
 * Every reader reads the file on each call (getConfig), or once per read
 * inside a read scope (core/read-scope.ts, config-store.ts readConfigDoc), which
 * announceConfigWritten here makes read again. The things that act on a change
 * start on CONFIG_CHANGED or onConfigWritten, which only Walnut's own writes
 * fired: the followers' copies (core/replication/kinds/),
 * a host's notes copy and what it keeps (core/host-replica-sync.ts) and
 * the host list. Before this, a hand-set
 * `hosts.<alias>.keep.notes_exclude` left the note on that host until the next
 * 5-minute sweep.
 *
 * Polls the file's stat by path every POLL_MS (so an editor's rename-replace
 * is seen, and the sqlite files beside it raise no events; each poll of
 * config.yaml also tells the config memory, config-memory.ts, what it saw),
 * waits for the writes to settle, then reads and parses the file. Skipped:
 * Walnut's own write (the same hash), a file that does not parse as a mapping
 * (an editor mid-save; the next stat change tries again), content seen before.
 * An edit that is applied also becomes the sidecar backup (refreshConfigBackup).
 */
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import yaml from 'js-yaml'
import { CONFIG_FILE } from '../constants.js'
import { log } from '../logging/index.js'
import { announceConfigWritten, configContentHash, isOwnConfigWrite, refreshConfigBackup } from './config-manager.js'
import { configMemoryClock, noteConfigPoll, startConfigMemoryWatch } from './config-memory.js'
import { bus, EventNames } from './event-bus.js'

const POLL_MS = 2_000
const SETTLE_MS = 500

export interface ConfigFileWatchOptions { file?: string; pollMs?: number; settleMs?: number }

export function startConfigFileWatch(opts: ConfigFileWatchOptions = {}): { stop: () => void } {
  const file = opts.file ?? CONFIG_FILE
  const settleMs = opts.settleMs ?? SETTLE_MS
  const pollMs = opts.pollMs ?? POLL_MS
  let seen: string | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let stopped = false
  // The file as it stands at start is no change.
  void fsp.readFile(file, 'utf-8').then((c) => { seen ??= configContentHash(c) }).catch(() => {})

  const check = async (): Promise<void> => {
    let content: string
    try { content = await fsp.readFile(file, 'utf-8') } catch { return }
    if (stopped) return
    const hash = configContentHash(content)
    if (hash === seen) return
    if (isOwnConfigWrite(hash)) { seen = hash; return }
    let parsed: unknown
    try { parsed = yaml.load(content) } catch (err) {
      log.session.warn('config.yaml changed outside Walnut but does not parse: waiting for the next save', { error: err instanceof Error ? err.message : String(err) })
      return
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      log.session.warn('config.yaml changed outside Walnut but is not a mapping: waiting for the next save', { bytes: content.length })
      return
    }
    seen = hash
    log.session.info('config.yaml changed outside Walnut: applying it like a save', { bytes: content.length })
    // The sidecar follows the edit, so a later restore gives it back rather than
    // the older content Walnut wrote last. Only while this is still the file.
    if (file === CONFIG_FILE) {
      void refreshConfigBackup(hash).catch((err) => {
        log.session.warn('config.yaml changed outside Walnut: backup not updated', { error: err instanceof Error ? err.message : String(err) })
      })
    }
    announceConfigWritten()
    bus.emit(EventNames.CONFIG_CHANGED, { key: 'config.yaml' }, ['web-ui'], { source: 'config-file' })
  }

  // Each poll stats the file. The config memory is told what the stat saw and when it was issued:
  // a kept text that is not that file goes at once, before the settle and whether or not the new
  // text parses. A change (the size, the mtime or the inode moved since the poll before; a first
  // poll is the baseline) is settled and checked as before.
  let prev: fs.Stats | null | undefined
  const poll = async (): Promise<void> => {
    const issuedAt = configMemoryClock()
    const cur = await fsp.stat(file).catch((): null => null)
    if (stopped) return
    if (file === CONFIG_FILE) noteConfigPoll(cur ? idOf(cur) : null, issuedAt)
    const moved = prev !== undefined && !sameStat(prev, cur)
    prev = cur
    if (!moved) return
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => { timer = null; if (!stopped) void check() }, settleMs)
    timer.unref?.()
  }
  // The memory's watch starts before the first stat is issued: that stat is checked against what is kept.
  const stopMemory = file === CONFIG_FILE ? startConfigMemoryWatch(pollMs) : () => {}
  let polling: Promise<void> | null = null
  const tick = (): void => { polling ??= poll().finally(() => { polling = null }) }
  tick()
  const interval = setInterval(tick, pollMs)
  interval.unref?.()
  return {
    stop: () => {
      stopped = true
      if (timer) clearTimeout(timer)
      clearInterval(interval)
      stopMemory()
    },
  }
}

const idOf = (st: fs.Stats) => ({ dev: st.dev, ino: st.ino, size: st.size, mtimeMs: st.mtimeMs, ctimeMs: st.ctimeMs })
/** What the settle starts on, as fs.watchFile compared it: the size, the mtime or the inode moved. */
function sameStat(a: fs.Stats | null, b: fs.Stats | null): boolean {
  if (!a || !b) return a === b
  return a.mtimeMs === b.mtimeMs && a.size === b.size && a.ino === b.ino
}
