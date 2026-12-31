/**
 * What the reflection remembers of a node: `WALNUT_HOME/org-reflection/<nodeTaskId>.json`, written under the file
 * lock. Every field this release does not name is kept as it is: an older release wrote its judge's records there and
 * finds them again after a rollback.
 */
import path from 'node:path';
import { WALNUT_HOME } from '../../../constants.js';
import { readJsonFile, updateJsonFile } from '../../../utils/fs.js';
import { TASK_ID_RE } from '../../artifacts/paths.js';

export interface ReflectionState {
  /** The local day whose evening had its note, sent or found unneeded. */
  nightly?: string;
  /** The start (ISO) of the last two hours that had their note, sent or found unneeded (nightly.ts slotOf). */
  slot?: string;
  /** His messages written before this are no note's (ISO): set when the node is first seen. */
  listFrom?: string;
  /** The messages a note listed, by id, and when: kept past the days a note reads back. By id, never by a time: one
   *  sent while the server was away is filed later with the time it was sent. */
  listed?: Record<string, string>;
  /** The questions of the team a note named, by a hash of their key, and when it last did (asks-checked.ts). */
  askedTold?: Record<string, string>;
  /** Where each of those stands: the task that asks, and its card. */
  askedAt?: Record<string, { task: string; card?: string }>;
  /** When the node read that place, the first time since the note. */
  askedOpened?: Record<string, string>;
  /** Of those, the ones the node reported checked, and when they were last seen open: named no more. */
  asksChecked?: Record<string, string>;
  /** The guidance lines as of the last note: what is gone since is kept in guidance-left-out.md. */
  guidanceCopy?: string[];
  /** How many lines left the guidance since the node was last told. */
  leftOutUntold?: number;
  /** The evening (its local day) after which a note last told of them: once a day. */
  leftOutTold?: string;
  /** Lines the person himself deleted, newest last (guidance-user-edit.ts); `told`: a note named it. */
  hisDeleted?: Array<{ at: string; text: string; told?: true }>;
  /** The same, as an older release reads them: it would put the line back after a rollback. */
  userRemoved?: string[];
  /** Lines the person added in the last hour: the editor saves as he types, so one that goes again was half a line. */
  hisAdded?: Array<{ at: string; text: string }>;
  /** The guidance as an older release last saw it. */
  guidanceSeen?: { lines?: string[] };
  /** A hash of the pain registry's part of the last note that carried it. */
  painsNote?: string;
}

/** The state as written: a file another release wrote keeps what it held. */
export type StoredState = ReflectionState & Record<string, unknown>;
const stored = (raw: unknown): StoredState => (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as StoredState : { version: 1, since: new Date().toISOString(), seen: {} });

export const stateFileOf = (nodeId: string): string => {
  if (!TASK_ID_RE.test(nodeId)) throw new Error(`Invalid node id: ${nodeId}`);
  return path.join(WALNUT_HOME, 'org-reflection', `${nodeId}.json`);
};

export const localDate = (ms: number): string => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

export async function readReflectionState(nodeId: string): Promise<ReflectionState> {
  return stored(await readJsonFile<unknown>(stateFileOf(nodeId), null));
}

/** Read-modify-write under the file lock. */
export async function updateReflectionState(nodeId: string, fn: (s: ReflectionState) => void): Promise<void> {
  await updateJsonFile<unknown>(stateFileOf(nodeId), null, (raw) => { const s = stored(raw); fn(s); return s; });
}
