/**
 * What kind of failure a plugin's sync tick was, and how long an outage has lasted.
 *
 * Two pieces plugin-sync-health.ts builds on:
 *
 * - `syncFailureKindOf`: the plugin's own word (`authKind`, PluginAuthFailure) first; a
 *   failure the plugin left untagged that is plainly network-shaped (a socket or DNS
 *   code, a fetch timeout, on the error or anywhere in its `cause` chain) is
 *   `unreachable` too. A plugin that forgets to tag its transport errors would
 *   otherwise turn a dropping network into a Walnut Health error after five ticks
 *   (2026-12-02: socket hang-ups and ENOTFOUND on a task tracker; the in-tree
 *   To-Do plugin's Graph transport errors carry only `code` as well).
 * - The start of an unreachable streak, kept on disk (`sync/plugin-sync-streaks.json`,
 *   local and never synced). The outage gate waits hours, and production restarts
 *   every deploy; an in-memory start reset at each restart would keep a day-long
 *   outage, or a lasting bug that looks like one, quiet forever.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { pluginAuthFailureOf, type PluginAuthFailureKind } from './integration-types.js';
import { SYNC_DIR } from '../constants.js';
import { log } from '../logging/index.js';

/** Node and undici error codes of a request that never got an answer. */
export const NETWORK_FAILURE_CODES: ReadonlySet<string> = new Set([
  'ECONNRESET', 'ECONNREFUSED', 'ECONNABORTED', 'ETIMEDOUT', 'ESOCKETTIMEDOUT', 'EPIPE',
  'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'ENETDOWN', 'EADDRNOTAVAIL',
  'ERR_SOCKET_CLOSED', 'ERR_SOCKET_CONNECTION_TIMEOUT',
  'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'UND_ERR_SOCKET', 'UND_ERR_CLOSED',
]);

/** Error names a timed-out or aborted fetch throws. */
const NETWORK_FAILURE_NAMES: ReadonlySet<string> = new Set(['AbortError', 'TimeoutError', 'ConnectTimeoutError']);

/** Whether `err`, or an error in its `cause` chain, is a request that never got an answer. */
export function isNetworkShapedFailure(err: unknown): boolean {
  let cur: unknown = err;
  for (let depth = 0; depth < 5 && cur && typeof cur === 'object'; depth++) {
    const e = cur as { code?: unknown; name?: unknown; cause?: unknown };
    if (typeof e.code === 'string' && NETWORK_FAILURE_CODES.has(e.code)) return true;
    if (typeof e.name === 'string' && NETWORK_FAILURE_NAMES.has(e.name)) return true;
    cur = e.cause;
  }
  return false;
}

/** The kind of a failed tick: the plugin's own tag, else `unreachable` for a network-shaped one. */
export function syncFailureKindOf(err: unknown): PluginAuthFailureKind | undefined {
  const own = pluginAuthFailureOf(err);
  if (own) return own.authKind;
  return isNetworkShapedFailure(err) ? 'unreachable' : undefined;
}

// ── The unreachable streak's start, on disk ──

let streakFile = path.join(SYNC_DIR, 'plugin-sync-streaks.json');
let writing: Promise<void> = Promise.resolve();

/** pluginId -> ISO start of its current unreachable streak, as last written. */
export type StreakStarts = Record<string, string>;

export async function readStreakStarts(): Promise<StreakStarts> {
  try {
    const parsed = JSON.parse(await fs.readFile(streakFile, 'utf8')) as unknown;
    if (!parsed || typeof parsed !== 'object') return {};
    const out: StreakStarts = {};
    for (const [id, at] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof at === 'string' && Number.isFinite(Date.parse(at))) out[id] = at;
    }
    return out;
  } catch {
    return {}; // none yet, or unreadable: the next transition writes a fresh one
  }
}

/** Write the starts (only on a transition: a streak began or ended), one write at a time. */
export function writeStreakStarts(starts: StreakStarts): Promise<void> {
  const body = JSON.stringify(starts);
  const target = streakFile;
  writing = writing.then(async () => {
    try {
      await fs.mkdir(path.dirname(target), { recursive: true });
      const tmp = `${target}.${process.pid}.tmp`;
      await fs.writeFile(tmp, body);
      await fs.rename(tmp, target);
    } catch (err) {
      log.web.warn('plugin sync: could not keep the outage start', { error: err instanceof Error ? err.message : String(err) });
    }
  });
  return writing;
}

/** Resolves once every write queued so far is on disk. */
export function flushStreakStarts(): Promise<void> {
  return writing;
}

/** Test seam: where the starts are kept. */
export function _setStreakFileForTesting(file: string): void {
  streakFile = file;
  writing = Promise.resolve();
}
