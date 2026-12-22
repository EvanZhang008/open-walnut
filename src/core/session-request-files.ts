/**
 * Where the reply requests are kept (session-requests.ts): the ones still changing in
 * session-requests.json, the ones answered for over an hour in local/session-requests-settled.json,
 * both read and written together (utils/json-settled-rows.ts, which says why and by which rules).
 *
 * Who gets the settled file, and how:
 *  - this server, its copy rounds and its hosts' slices: rows, through session-requests.ts;
 *  - a host replica and the companion: rows, from the leader's round (replication/kinds/requests.ts),
 *    stored through here too;
 *  - a new leader, a backup, a snapshot of the data home: the file, by its place in the home
 *    manifest (local.session-requests-settled). git sync carries neither file: this one is in
 *    local/, which every data repo already ignores, one set up by an older Walnut too.
 *
 * Only an answered request moves: one settled without an answer (notified, overdue, withdrawn) still
 * waits for one, and an older Walnut, which knows the live file alone, must find it. What such a
 * Walnut misses is a request answered hours ago (a second answer to it is an unknown request there).
 *
 * No imports with side effects: the requests copy kind loads this on every follower.
 */
import path from 'node:path';
import { WALNUT_HOME } from '../constants.js';
import { settledRowsFile, type SettledRowsFile } from '../utils/json-settled-rows.js';
import type { SessionRequest } from './session-requests.js';

/** The live file: the one every Walnut knows. */
export const REQUESTS_FILE = path.join(WALNUT_HOME, 'session-requests.json');
const SETTLED_FILE = path.join(WALNUT_HOME, 'local', 'session-requests-settled.json');

/** Answered this long ago, a request is not expected to change again (its answer's delivery and a repeat come within it). */
export const REQUEST_SETTLED_MS = 60 * 60_000;

function longAnswered(r: SessionRequest, nowMs: number): boolean {
  return r.status === 'replied' && !r.outbox && nowMs - Date.parse(r.answeredAt ?? r.settledAt ?? r.createdAt) >= REQUEST_SETTLED_MS;
}

/** `at`: where a follower keeps its copy of a file of the home (kinds/gate.ts copyPath). */
export function requestRowsFile(at: (live: string) => string = (live) => live, mode?: number): SettledRowsFile<SessionRequest> {
  return settledRowsFile<SessionRequest>({
    file: () => at(REQUESTS_FILE),
    settledFile: () => at(SETTLED_FILE),
    key: 'requests',
    id: (r) => r.id,
    settled: longAnswered,
    mode,
  });
}
