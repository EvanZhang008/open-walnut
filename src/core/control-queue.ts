/**
 * Cloud → primary durable queue for session METADATA patches (fast-accept).
 *
 * Mirrors core/task-queue.ts (same offline ladder, same drain triggers) for
 * the `session.control` action 'patch' — the one session mutation that is
 * pure metadata (title / archived / human_note) and therefore safe to accept
 * without the primary answering first. Everything session-runner-touching
 * (mode, model, effort, fork, terminate, restart, retry, permission,
 * execute-continue) stays a SYNCHRONOUS relay by design: those act on a live
 * CLI process whose current state only the primary knows, so a queued "accept"
 * would fabricate a success the runner may refuse (e.g. a mode change on a
 * dead session, a permission answer for a prompt that already resolved).
 *
 * Since slice 3b of docs/plan/walnut-companion-unified-replica.md, a patch the Mac
 * did not answer goes into the companion's journal instead (keepSessionPatch below)
 * once the Mac drains `session-meta`; this queue keeps the rest, and its old files.
 *
 * Files: cache/control-queue/<opId>.json (NON-git on both boxes).
 * Contract with the caller (session-lifecycle-v1):
 *   - the phone already got its optimistic 200 — nothing here throws;
 *   - convergence is LWW per arrival: ops flush oldest-first, and the primary
 *     validates each patch at apply time (a patch it refuses — e.g. archive on
 *     a still-running session — is dropped loudly, and the next projection
 *     push shows the truthful state);
 *   - replays are harmless: patchSession is idempotent by value;
 *   - a session's note is a person's text and goes with the note it was made from
 *     (`noteFrom`): the Mac keeps what was written there meanwhile beside it
 *     (sessions/kept-session-patch.ts).
 */

import fsp from 'node:fs/promises';
import path from 'node:path';
import { CLOUD_MODE, CONTROL_QUEUE_DIR } from '../constants.js';
import { writeJsonFile } from '../utils/fs.js';
import { log } from '../logging/index.js';
import { computeContentHash } from '../utils/file-ops.js';
import type { NoteFrom } from './sessions/kept-session-patch.js';

export interface QueuedSessionPatch {
  opId: string;
  at: string;
  sessionId: string;
  patch: Record<string, unknown>;
  /** The note the patch's `human_note` was made from. */
  noteFrom?: NoteFrom;
}

const FLUSH_INTERVAL_MS = 60_000;
const FLUSH_BATCH_MAX = 100;
/** Metadata patch RPC — small payload, no runner work. */
const PATCH_RPC_TIMEOUT_MS = 20_000;

let opSeq = 0;

function mintOpId(): string {
  return `${Date.now().toString().padStart(15, '0')}-${(opSeq++).toString().padStart(4, '0')}`;
}

/**
 * CLOUD box: durably queue one session metadata patch for background delivery.
 * Called AFTER the synchronous relay attempt failed on transport (bridge down
 * / timeout / needs_upgrade) — never as the first choice, so a live bridge
 * still gets authoritative synchronous behavior.
 */
export async function enqueueSessionPatch(sessionId: string, patch: Record<string, unknown>, noteFrom?: NoteFrom): Promise<string | null> {
  if (!CLOUD_MODE) return null;
  const op: QueuedSessionPatch = {
    opId: mintOpId(), at: new Date().toISOString(), sessionId, patch, ...(noteFrom ? { noteFrom } : {}),
  };
  try {
    await writeJsonFile(path.join(CONTROL_QUEUE_DIR, `${op.opId}.json`), op);
    log.session.info('control-queue: session patch queued (bridge unavailable)', {
      opId: op.opId, sessionId, fields: Object.keys(patch),
    });
    return op.opId;
  } catch (err) {
    log.session.error('control-queue: FAILED to queue session patch — change will not reach primary', {
      sessionId, err: String(err),
    });
    return null;
  }
}

/**
 * CLOUD box: keep one session metadata patch the Mac did not answer. Slice 3b of
 * docs/plan/walnut-companion-unified-replica.md: the companion's journal
 * (companion-journal.ts `session-meta`) when the Mac drains that kind and this queue
 * holds nothing for the session (a session's patches reach the Mac in the order they
 * were made); else this queue, as before. Returns the record's or the queued op's id,
 * or null when neither took it. `expectedHash`: the note the patch's note was made from, as its writer
 * named it; a writer that named none (an older app) made it from the note this box shows.
 */
export async function keepSessionPatch(sessionId: string, patch: Record<string, unknown>, expectedHash?: unknown): Promise<string | null> {
  const noteFrom = patch.human_note === undefined ? undefined : await noteMadeFrom(sessionId, expectedHash);
  if (!(await queuedForSession(sessionId))) {
    try {
      const { journalSessionMeta } = await import('./companion-journal.js');
      const r = journalSessionMeta({ sessionId, patch, ...(noteFrom ? { noteFrom } : {}) });
      if (r?.ok) return r.opId;
    } catch (err) {
      log.session.warn('control-queue: the journal did not take a session patch, queueing it', { sessionId, err: String(err) });
    }
  }
  return enqueueSessionPatch(sessionId, patch, noteFrom);
}

/**
 * The texts this box has had as the session's note, newest first: the ones it keeps for the Mac, then the
 * Mac's as its copy of the session has it ('' for a session with no note). None for a session it has no copy of.
 */
async function notesHere(sessionId: string): Promise<string[]> {
  const { companionJournalRecords } = await import('./companion-journal.js');
  const kept = [
    ...companionJournalRecords().filter((r) => r.kind === 'session-meta' && r.sid === sessionId).map((r) => r.patch as Record<string, unknown> | undefined),
    ...(await queuedOpsOf(sessionId)).map((op) => op.patch),
  ].map((p) => p?.human_note).filter((n): n is string => typeof n === 'string').reverse();
  const { readCompanionSessions } = await import('./replication/kinds/sessions.js');
  const copy = (await readCompanionSessions()).find((s) => s.claudeSessionId === sessionId);
  return [...kept, ...(copy ? [copy.human_note ?? ''] : [])];
}

/** The session's note as this box shows it while the Mac is away, or undefined when it does not know it. */
export async function sessionNoteHere(sessionId: string): Promise<string | undefined> {
  try { return (await notesHere(sessionId))[0]; } catch (err) {
    log.session.warn('control-queue: the session note this box holds could not be read', { sessionId, err: String(err) });
    return undefined;
  }
}

async function noteMadeFrom(sessionId: string, expectedHash: unknown): Promise<NoteFrom> {
  const hash = typeof expectedHash === 'string' && expectedHash ? expectedHash : undefined;
  const here = await notesHere(sessionId).catch((): string[] => []);
  const text = hash ? [...here, ''].find((t) => computeContentHash(t) === hash) : here[0];
  return { ...(text !== undefined ? { text } : {}), ...(hash ? { hash } : {}) };
}

/**
 * True when this box still holds a patch of this session for the Mac, queued or journaled: a new
 * one then goes behind it (keepSessionPatch), never past it to the Mac, which takes them by arrival.
 * A journaled one counts only while the Mac drains the kind (one parked by an older Mac waits for
 * nothing it will do).
 */
export async function sessionPatchHeld(sessionId: string): Promise<boolean> {
  if (await queuedForSession(sessionId)) return true;
  try {
    const journal = await import('./companion-journal.js');
    return journal.macDrains('session-meta') && journal.companionJournalSessionIds().has(sessionId);
  } catch {
    return false;
  }
}

/** True when a patch of this session is queued (the common empty queue costs one readdir). */
async function queuedForSession(sessionId: string): Promise<boolean> {
  return (await queuedOpsOf(sessionId)).length > 0;
}

/** The queued patches of this session, oldest first. */
async function queuedOpsOf(sessionId: string): Promise<QueuedSessionPatch[]> {
  let names: string[];
  try {
    names = (await fsp.readdir(CONTROL_QUEUE_DIR)).filter((n) => n.endsWith('.json')).sort();
  } catch {
    return [];
  }
  const out: QueuedSessionPatch[] = [];
  for (const name of names) {
    try {
      const op = JSON.parse(await fsp.readFile(path.join(CONTROL_QUEUE_DIR, name), 'utf-8')) as QueuedSessionPatch;
      if (op?.sessionId === sessionId) out.push(op);
    } catch { /* unreadable: the flush removes it */ }
  }
  return out;
}

/** Sessions with records the Mac has not taken from the journal yet (their patches wait behind them). */
async function journaledSessionIds(): Promise<Set<string>> {
  try {
    return (await import('./companion-journal.js')).companionJournalSessionIds();
  } catch {
    return new Set();
  }
}

/** Pending queued patches (diagnostics/tests). */
export async function queuedSessionPatchCount(): Promise<number> {
  try {
    return (await fsp.readdir(CONTROL_QUEUE_DIR)).filter((n) => n.endsWith('.json')).length;
  } catch {
    return 0;
  }
}

let flushing = false;

/**
 * Sweep the queue oldest-first: relay each patch, delete on success OR domain
 * rejection (the primary ran it and refused — an identical retry refuses
 * identically, and the projection push will show the truthful state), keep on
 * transport failure and on a failure of the primary's own (5xx). Single-flight; stops at the first bridge-offline outcome.
 */
export async function flushControlQueue(): Promise<number> {
  if (!CLOUD_MODE || flushing) return 0;
  flushing = true;
  let sent = 0;
  try {
    let names: string[];
    try {
      names = (await fsp.readdir(CONTROL_QUEUE_DIR)).filter((n) => n.endsWith('.json')).sort();
    } catch {
      return 0;
    }
    const { callPrimaryControl } = await import('../web/routes/v1-control-relay.js');
    // Sessions whose patches wait: the journal holds older ones, or the Mac could not take one this round.
    const waiting = names.length ? await journaledSessionIds() : new Set<string>();
    for (const name of names.slice(0, FLUSH_BATCH_MAX)) {
      const file = path.join(CONTROL_QUEUE_DIR, name);
      let op: QueuedSessionPatch;
      try {
        op = JSON.parse(await fsp.readFile(file, 'utf-8')) as QueuedSessionPatch;
        if (!op || !op.opId || !op.sessionId || !op.patch) throw new Error('malformed op');
      } catch (err) {
        log.session.warn('control-queue: unreadable queued patch — removing', { file, err: String(err) });
        await fsp.rm(file, { force: true }).catch(() => {});
        continue;
      }
      // The session's journal records are older: the Mac takes those first (the ack flushes again).
      if (waiting.has(op.sessionId)) continue;
      // `note_from` says the note is a kept one (an older Mac reads past it and writes it as before); null for a
      // patch queued by a build that named none.
      const patch = op.patch.human_note === undefined ? op.patch : { ...op.patch, note_from: op.noteFrom ?? null };
      const reply = await callPrimaryControl('patch', op.sessionId, patch, PATCH_RPC_TIMEOUT_MS);
      if (!reply.ok && (reply.failure.kind === 'bridge_offline' || reply.failure.kind === 'needs_upgrade')) {
        break; // transport-level — the rest would fail the same way
      }
      if (!reply.ok && reply.failure.kind === 'error' && reply.failure.status >= 500) {
        // The Mac failed, it did not refuse: the words stay here, and the session's later patches behind them.
        waiting.add(op.sessionId);
        log.session.warn('control-queue: the primary could not take a queued session patch, kept for the next round', {
          opId: op.opId, sessionId: op.sessionId, code: reply.failure.code, err: reply.failure.message,
        });
        continue;
      }
      if (!reply.ok) {
        // Domain rejection: apply-time validation said no. Drop loudly — the
        // next projection push reconciles the phone to the primary's truth.
        log.session.warn('control-queue: primary rejected queued session patch — dropping', {
          opId: op.opId, sessionId: op.sessionId,
          code: reply.failure.kind === 'error' ? reply.failure.code : reply.failure.kind,
          err: reply.failure.message,
        });
      } else {
        log.session.info('control-queue: queued session patch applied on primary', {
          opId: op.opId, sessionId: op.sessionId,
        });
      }
      await fsp.rm(file, { force: true }).catch(() => {});
      sent++;
    }
    return sent;
  } finally {
    flushing = false;
  }
}

/**
 * CLOUD box: start the drain triggers (same trio as task-queue): primary
 * bridge (re)connect, post-enqueue opportunism is the caller's job, and a 60s
 * unref'd floor sweep.
 */
export function startControlQueueFlush(): { stop: () => void } {
  const timer = setInterval(() => { void flushControlQueue(); }, FLUSH_INTERVAL_MS);
  timer.unref?.();
  let unhook: (() => void) | null = null;
  void (async () => {
    try {
      const { addPrimaryBridgeConnectedHandler } = await import('../web/ws/bridge-registry.js');
      unhook = addPrimaryBridgeConnectedHandler(() => {
        log.session.info('control-queue: primary bridge connected — draining queued session patches');
        void flushControlQueue();
      });
    } catch (err) {
      log.session.warn('control-queue: could not hook the bridge-connected trigger', { err: String(err) });
    }
  })();
  return {
    stop: () => {
      clearInterval(timer);
      unhook?.();
    },
  };
}
