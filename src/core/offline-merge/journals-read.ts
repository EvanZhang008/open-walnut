/**
 * Which machines' journals this Mac has read, and to where: what a start here asks before it runs, so a
 * task a machine started while this Mac was away never gets a second session. Two readers: a start the
 * companion kept (asked-starts.ts), and this Mac's own start of a task of its own the companion may have
 * started on its machine (companion-start-wait.ts).
 *
 * In memory: after a restart every journal is read again before it says anything.
 */

import { WALNUT_HOME } from '../../constants.js';
import { log } from '../../logging/index.js';
import { COMPANION_HANDOVER_HOST as COMPANION_HOST } from '../companion-journal-drain.js';
import { CLOUD_BOX_HOST_ALIAS, cloudBoxRefusal } from '../hosts/cloud-box-host.js';
import { companionConfigured } from './companion-read.js';
import type { ConflictEntry } from './conflict-log.js';

/** The longest a start waits for a machine that may have run its task: past it the start runs, and a letter names the machine. */
export const START_WAIT_MS = 30 * 60_000;

/**
 * Hosts whose last drain left records on them (offline-handover.ts): their starts wait for the rest.
 * `null`: any record may be left. A set: only records of these tasks are left, each waiting for
 * what is not here yet, so only those tasks' starts wait (a close's wait can last many minutes, and
 * held every start asked of its host while it did).
 */
const drainsLeftRecords = new Map<string, ReadonlySet<string> | null>();
/** When a drain of each journal last ended (this Mac's clock): with drainsLeftRecords, what of it is known here. */
const drainEndedAt = new Map<string, number>();
/** When one last came to the journal's end, whatever broke off after it. */
const drainWholeAt = new Map<string, number>();
/**
 * Machines none of whose journal is waited for: `none`, its link keeps none; `off`, no link may reach it as the
 * settings are, switched off or removed (keepsNoJournalNow asks them again).
 */
const noJournal = new Map<string, 'none' | 'off'>();
/** Tasks a session of which was read in a host's journal and waits there (HandoverResult.waitsOnRuns). */
const runsLeft = new Map<string, ReadonlySet<string>>();

/**
 * A drain ended (offline-handover.ts): `pending`, records are still on the host. `names`: every name
 * its journal goes by (the link's host key, its aliases, ledger.ts journalNamesOf), so a start whose
 * record another name drained waits for it too, and a later drain under any name clears it.
 * `onlyCloses`: the tasks whose waiting records are all that is left (HandoverResult.waitsOnCloses).
 * `runs`: the tasks a session of which waits there; a drain that broke off takes back none known before it.
 */
export function noteDrainEnded(names: readonly string[], pending: boolean, onlyCloses?: readonly string[], runs: readonly string[] = []): void {
  const left = onlyCloses ? new Set(onlyCloses) : null;
  for (const n of names) {
    if (pending) drainsLeftRecords.set(n, left); else drainsLeftRecords.delete(n);
    drainEndedAt.set(n, Date.now());
    if (!pending || left) drainWholeAt.set(n, Date.now());
    runsLeft.set(n, new Set([...(pending && !left ? runsLeft.get(n) ?? [] : []), ...(pending ? runs : [])]));
    noJournal.delete(n);
  }
}

/** When a drain of `host`'s journal last ended here; 0: none since this server started. */
export const journalReadAt = (host: string): number => drainEndedAt.get(host) ?? 0;

/** When `host`'s journal was last read to its end, but for records that wait for what is not here yet; 0: never since this server started. */
export const journalWholeAt = (host: string): number => drainWholeAt.get(host) ?? 0;

/** `host` keeps no journal, or there is no such machine: nothing of it is waited for. */
export const keepsNoJournal = (host: string): boolean => noJournal.has(host);

/** The same as the settings are now: a machine switched on again may hold what was not waited for while it was off. */
export async function keepsNoJournalNow(host: string): Promise<boolean> {
  if (noJournal.get(host) !== 'off') return noJournal.has(host);
  const [{ refusalOf }, { getConfig }] = await Promise.all([import('../hosts/link.js'), import('../config-manager.js')]);
  // Settings that cannot be read say nothing of it: it is waited for until they can.
  const off = await getConfig({ view: true }).then((config) => refusalOf(host, config)).catch(() => null);
  if (off === null) noJournal.delete(host);
  return off !== null;
}

/** The host with the task among the tasks it has there, `but` those. A record may name the task by the id the companion minted. */
async function hostOf(taskId: string, byHost: ReadonlyMap<string, ReadonlySet<string> | null>, but: readonly string[]): Promise<string | null> {
  const { resolveTaskId } = await import('./apply-fields.js');
  for (const [host, ids] of byHost) {
    if (but.includes(host)) continue;
    for (const id of ids ?? []) if (id === taskId || resolveTaskId(COMPANION_HOST, id) === taskId) return host;
  }
  return null;
}
/**
 * The machine that ran the task itself, `but` those: its session's record was read and waits there. Named by the
 * record, never by where the task would start now, which a changed setting may have moved since.
 */
export const ranOn = (taskId: string, but: readonly string[] = []): Promise<string | null> => hostOf(taskId, runsLeft, but);
/** A record of the task, whatever it says, was read and waits on the machine it was made on. */
export const ranElsewhere = async (taskId: string): Promise<boolean> => await hostOf(taskId, drainsLeftRecords, []) !== null;

/** Every journal is to be read again, as after a restart: the times here were taken on a clock that was set back since. */
export function forgetReads(): void {
  drainEndedAt.clear();
  drainWholeAt.clear();
}

/** The last drain of `host`'s journal stopped before its end: a record of any task may be left there. */
export const drainCutShort = (host: string): boolean => drainsLeftRecords.get(host) === null;

/** The last drain of `host`'s journal left a record of this very task there. */
export const recordLeftOf = (host: string, taskId: string): boolean => drainsLeftRecords.get(host)?.has(taskId) === true;

/** The journal `host` runs a drain now, or its last one left a record that may be of this start's task. */
export async function journalLeft(host: string, taskId: string): Promise<boolean> {
  const { handoverRunningFor } = await import('../offline-handover.js');
  const left = drainsLeftRecords.get(host);
  return (left !== undefined && (left === null || left.has(taskId))) || handoverRunningFor(host);
}

/** The companion's own machine started no session of this Walnut: no companion is set up, or it said that it hosts none. */
export const companionHostsNone = async (): Promise<boolean> => cloudBoxRefusal() !== null || !(await companionConfigured());

/** Read `host`'s journal now (its link is dialled if it is down). Not awaited: a dial can take long, and the drain it brings runs what waits for it. `none`: that machine keeps no journal, so nothing of it is waited for any more. */
export function readJournalSoon(host: string, taskId: string, none: () => void): void {
  const keepsNone = (why: 'none' | 'off'): void => { noJournal.set(host, why); none(); };
  void (async () => {
    const { link } = await import('../hosts/link.js');
    const conn = await link(host);
    if (conn.hasCapability('offline-host-v1')) conn.drainJournalSoon();
    else keepsNone('none');
  })().catch(async (err: unknown) => {
    const noHost = err instanceof Error && (err.name === 'UnknownHostError' || err.name === 'DoorOnlyHostError');
    // The companion's machine becomes a host here some time after a boot: no host yet is no "none" while a companion is set up.
    const later = host === CLOUD_BOX_HOST_ALIAS && !(await companionHostsNone());
    // One reached only through its door is no setting that comes back: its own drain says when it has a journal.
    if (noHost && !later) keepsNone(err.name === 'UnknownHostError' ? 'off' : 'none');
    else log.session.info('a machine that may have started the task does not answer yet', { taskId, host, error: err instanceof Error ? err.message : String(err) });
  });
}

/** The user hears that a start ran though a machine that may have started the task was never read: once, in a letter of its own. */
export function letterUnread(recordKind: string, opId: string | undefined, taskId: string, hosts: readonly string[]): Promise<void> {
  return letterOf({ kind: 'started-unread', recordKind, taskId, field: hosts.join(', ') }, opId);
}

/** The person hears that a start they pressed while this Mac was away did not run, and why. */
export function letterStartFailed(recordKind: string, opId: string | undefined, taskId: string, reason: string): Promise<void> {
  return letterOf({ kind: 'refused', recordKind, taskId, reason }, opId);
}

async function letterOf(entry: Omit<ConflictEntry, 'seq' | 'opId'>, opId: string | undefined): Promise<void> {
  const [{ ConflictLog }, { closeDrainLog, openDrainLog, sendConflictLetter }] = await Promise.all([import('./conflict-log.js'), import('./letter.js')]);
  const conflicts = new ConflictLog(COMPANION_HOST, WALNUT_HOME);
  openDrainLog(conflicts.drainId);
  try {
    conflicts.addDurable([{ ...entry, seq: 0, ...(opId ? { opId } : {}) }]);
    await sendConflictLetter(conflicts);
  } finally {
    closeDrainLog(conflicts.drainId);
  }
}

/** Tests only. */
export function _resetJournalsReadForTesting(): void {
  drainsLeftRecords.clear();
  drainEndedAt.clear();
  drainWholeAt.clear();
  noJournal.clear();
  runsLeft.clear();
}
