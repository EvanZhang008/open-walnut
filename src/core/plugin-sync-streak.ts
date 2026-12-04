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
 * - An unreachable streak's start and when it was last seen, kept on disk
 *   (`sync/plugin-sync-streaks.json`, this machine's own, never synced). The outage gate waits hours, and production restarts
 *   every deploy; an in-memory start reset at each restart would keep a day-long
 *   outage, or a lasting bug that looks like one, quiet forever.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { writeJsonFile } from '../utils/fs.js';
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

/**
 * Error names a timed-out fetch throws (AbortSignal.timeout). AbortError is left out: a
 * plugin's own controller aborts for reasons of its own (a lock, a file), not the network.
 */
const NETWORK_FAILURE_NAMES: ReadonlySet<string> = new Set(['TimeoutError']);

/**
 * The words a network failure leaves in a message once a plugin rewrapped it without its
 * code or cause ("request failed: socket hang up"). Read only on an error whose chain
 * carries no code at all; "fetch failed" alone is not here, its cause may be a TLS answer.
 */
const NETWORK_FAILURE_WORDS = /socket hang up|socket is closed|getaddrinfo|\b(?:ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH)\b/i;

/** Whether `err`, or an error in its `cause` chain, is a request that never got an answer. */
export function isNetworkShapedFailure(err: unknown): boolean {
  let cur: unknown = err;
  let anyCode = false;
  for (let depth = 0; depth < 5 && cur && typeof cur === 'object'; depth++) {
    const e = cur as { code?: unknown; name?: unknown; cause?: unknown };
    if (typeof e.code === 'string') {
      if (NETWORK_FAILURE_CODES.has(e.code)) return true;
      anyCode = true;
    }
    if (typeof e.name === 'string' && NETWORK_FAILURE_NAMES.has(e.name)) return true;
    cur = e.cause;
  }
  return !anyCode && err instanceof Error && NETWORK_FAILURE_WORDS.test(err.message);
}

/** The kind of a failed tick: the plugin's own tag, else `unreachable` for a network-shaped one. */
export function syncFailureKindOf(err: unknown): PluginAuthFailureKind | undefined {
  const own = pluginAuthFailureOf(err);
  if (own) return own.authKind;
  return isNetworkShapedFailure(err) ? 'unreachable' : undefined;
}

// ── The unreachable streak, on disk ──

let streakFile = path.join(SYNC_DIR, 'plugin-sync-streaks.json');
let writing: Promise<void> = Promise.resolve();

/** One plugin's unreachable streak: when it began, and when it was last seen still on. */
export interface KeptStreak { since: string; lastAt: string }

/** pluginId -> its unreachable streak, as last written. */
export type KeptStreaks = Record<string, KeptStreak>;

const isIso = (v: unknown): v is string => typeof v === 'string' && Number.isFinite(Date.parse(v));

export async function readKeptStreaks(): Promise<KeptStreaks> {
  try {
    const parsed = JSON.parse(await fs.readFile(streakFile, 'utf8')) as unknown;
    if (!parsed || typeof parsed !== 'object') return {};
    const out: KeptStreaks = {};
    for (const [id, v] of Object.entries(parsed as Record<string, unknown>)) {
      const k = v as { since?: unknown; lastAt?: unknown } | null;
      if (k && isIso(k.since) && isIso(k.lastAt)) out[id] = { since: k.since, lastAt: k.lastAt };
    }
    return out;
  } catch {
    return {}; // none yet, or unreadable: the next write makes a fresh one
  }
}

/** Write the streaks, one write at a time (writeJsonFile: atomic, gated on a standby copy). */
export function writeKeptStreaks(streaks: KeptStreaks): Promise<void> {
  const data = { ...streaks };
  const target = streakFile;
  writing = writing.then(async () => {
    try {
      await writeJsonFile(target, data);
    } catch (err) {
      log.web.warn('plugin sync: could not keep the outage start', { error: err instanceof Error ? err.message : String(err) });
    }
  });
  return writing;
}

/** Resolves once every write queued so far is on disk. */
export function flushKeptStreaks(): Promise<void> {
  return writing;
}

/** Test seam: where the streaks are kept. */
export function _setStreakFileForTesting(file: string): void {
  streakFile = file;
  writing = Promise.resolve();
}
