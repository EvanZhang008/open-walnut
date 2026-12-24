/**
 * What a copy of a session is made from, for the doors that make one (a task's fork, a side
 * thread, a chat's copy): the session itself, or, when it holds no conversation (a copy nobody
 * used yet: Claude Code writes a fork's transcript only with its first line), what it shows: the
 * nearest session above it that holds one, cut where the rewind nearest to the copy left it
 * (providers/untouched-fork.ts copySourceOf). The copy's row then names that session and that cut,
 * so its CLI is started from it and its history is read from it.
 *
 * Two more things a door must know before it makes anything, both read from the transcript of the
 * session it copies, on that session's host:
 *   - the point a copy goes back to is still a line its CLI loads. A source that compacted or
 *     went back since no longer loads it, and a start at it ends at once: no copy is made.
 *   - a session that went back IN PLACE still ends on the turns it took back until its next line
 *     is written; only its own resume names the point (SessionRecord.pendingResumeSessionAt). A
 *     copy made in that window is made at that point (a task's move that forks the old
 *     transcript is such a copy too: engine-switch.ts).
 */
import { withDeadline } from '../../lib/with-deadline.js';
import { log } from '../../logging/index.js';
import { copySourceOf, neverSpawned, ranATurn, type CopyFrom, type RewindCut } from '../../providers/untouched-fork.js';
import { engineCaps } from '../agents/engine-registry.js';
import type { SessionRecord } from '../types.js';
import { cliHostOf, judgedByHost, readHostOf, rowOwnedHere, thisHostKey } from './session-row-owner.js';

/** How long one look on the session's host may take; past it, it is not known. */
const HOST_LOOK_MS = 5_000;
/**
 * The look for a transcript gets what the runner gives the same look at a start (10 s): an
 * answer that comes too late copies an unused copy as it is, and its start finds no conversation.
 */
const TRANSCRIPT_LOOK_MS = 10_000;
/**
 * How long a door waits on all its looks together (a chain of copies nobody used is one look per
 * session): past it the session is copied as it is. Under the 30 s a fork from the phone waits.
 */
const DOOR_MS = 25_000;

/** Why no copy is made: nothing holds a conversation to copy, or the point it goes back to is gone. */
export type NoCopy = 'nothing' | 'moved_on';

/** Said by every door for a copy whose point its source no longer holds. */
export const COPY_MOVED_ON = 'This copy goes back to a point its source no longer holds (the source was compacted or went back since). Copy the session it was made from instead.';

/**
 * Whether a session holds a conversation of its own: false only when that is proven.
 *   - a turn ran: it holds one;
 *   - a process of it started and it is no fork: it holds one (nothing above it could be copied
 *     in its place, so its host is not asked);
 *   - else its host says whether its transcript is there: a fork may have taken a first line
 *     that no turn answered yet, and an imported session's row shows no process at all. A
 *     transcript that is gone proves nothing about a session whose stream answered (it was
 *     cleaned up, or its CLI kept another config dir): that one is not known.
 *   - a host that cannot say leaves the row, and only a fork's row written here with no sign of
 *     a process proves there is none: a door of this server seeded it and nothing followed. A row
 *     its host writes is a copy here and may be behind it.
 * Not known is copied as it is, as before (a start that finds no conversation is forked again
 * by the runner; a copy made of the wrong session would stay wrong).
 */
export async function holdsConversation(row: SessionRecord): Promise<boolean | undefined> {
  if (ranATurn(row)) return true;
  // Another engine's conversation is no Claude Code transcript: nothing here can tell.
  if (engineCaps(row.engine).runtimeKind !== 'native') return undefined;
  const unspawned = neverSpawned(row);
  if (!row.forkedFromSessionId && !unspawned) return true;
  const found = row.cwd ? await transcriptOf(row, row.cwd) : undefined;
  if (found === true) return true;
  if (found === false) return unspawned || (await streamAnswered(row)) === false ? false : undefined;
  const writtenHere = !judgedByHost(row) || rowOwnedHere(row, thisHostKey());
  return unspawned && !!row.forkedFromSessionId && writtenHere ? false : undefined;
}

/** Whether the session's transcript is on its host; undefined when the host cannot say in time. */
async function transcriptOf(row: SessionRecord, cwd: string): Promise<boolean | undefined> {
  const untold: import('../transcript-lookup.js').TranscriptUnknownNote = {};
  const at = Date.now();
  let found: string | null | undefined;
  try {
    const { DaemonFileReader } = await import('../daemon-file-reader.js');
    found = await new DaemonFileReader(readHostOf(row) ?? '__local__').probeSessionPath(row.claudeSessionId, cwd, TRANSCRIPT_LOOK_MS, untold);
  } catch (err) {
    untold.detail = err instanceof Error ? err.message : String(err);
  }
  if (found !== undefined) return typeof found === 'string';
  // Said, so a copy whose start then finds no conversation shows which look could not answer.
  log.session.info('copy source: whether the session wrote a transcript could not be told', {
    sessionId: row.claudeSessionId, host: readHostOf(row) ?? '__local__', why: untold.why ?? 'unnamed',
    ...(untold.detail ? { detail: untold.detail } : {}), ms: Date.now() - at,
  });
  return undefined;
}

/** Whether the session's stream shows that its CLI answered; undefined when that cannot be told. */
async function streamAnswered(row: SessionRecord): Promise<boolean | undefined> {
  try {
    const [{ DaemonFileReader }, { streamPathsOf }] = await Promise.all([
      import('../daemon-file-reader.js'), import('../../providers/claude-code-session.js'),
    ]);
    const host = readHostOf(row);
    // One clock over the whole look: its own bounds each command, and it sends two per stream path.
    return await withDeadline(
      streamPathsOf(row.claudeSessionId, host).then((paths) => new DaemonFileReader(host ?? '__local__').streamHeldConversation(paths, HOST_LOOK_MS)),
      HOST_LOOK_MS, () => undefined,
    );
  } catch (err) {
    log.session.debug('copy source: the look at the stream failed', {
      sessionId: row.claudeSessionId, error: err instanceof Error ? err.message : String(err),
    });
    return undefined;
  }
}

/** What the host of `row` reads in its transcript about the line `uuid`; null when it cannot say. */
async function lineLook(row: SessionRecord, uuid: string) {
  if (!row.cwd) return null;
  try {
    const { probeRewindViaDaemon } = await import('./session-rewind.js');
    return await probeRewindViaDaemon({ sessionId: row.claudeSessionId, cwd: row.cwd, host: cliHostOf(row) }, { uuid, timeoutMs: HOST_LOOK_MS });
  } catch (err) {
    log.session.debug('copy source: the look at the transcript failed', {
      sessionId: row.claudeSessionId, error: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

/**
 * The point a copy of `row` is made at while `row` went back in place and has written no line
 * since; undefined when it wrote one (a plain copy then lands on the new conversation, and the
 * point would cut that line off), when it did not go back, or when its host cannot say (a plain
 * copy, as before). The last row kept is the last one the session shows now: its own history
 * already leaves out what it took back.
 */
export async function pendingCutOf(row: SessionRecord): Promise<RewindCut | undefined> {
  const at = row.pendingResumeSessionAt;
  const went = row.inPlaceRewinds?.at(-1);
  if (!at || went?.uuid !== at) return undefined;
  const look = await lineLook(row, at);
  if (!look) {
    // Said, so a copy that holds the turns its source took back shows the look that could not answer.
    log.session.info('copy source: a session that went back in place could not be looked at; it is copied whole', { sessionId: row.claudeSessionId });
    return undefined;
  }
  if (look.onChain !== true || look.lastUuidAtCommit !== went.lastUuidAtCommit) return undefined;
  let lastRow: string | undefined;
  try {
    const [{ readProviderSessionHistory }, { REWIND_KEEPS_NO_ROW }] = await Promise.all([import('./session-lifecycle.js'), import('./session-rewind.js')]);
    const read = await withDeadline<Awaited<ReturnType<typeof readProviderSessionHistory>> | undefined>(readProviderSessionHistory(row.claudeSessionId, row, row.host), HOST_LOOK_MS, () => undefined);
    // A transcript that could not be read shows no row, which is not "it keeps none".
    if (read && read.sourceAvailable !== false) lastRow = read.messages.slice().reverse().find((m) => m.msgId && !m.queued)?.msgId ?? (read.windowed ? undefined : REWIND_KEEPS_NO_ROW);
  } catch (err) {
    // The copy's CLI is still started at the point; only its panel, until its first line, shows what the source shows.
    log.session.debug('copy source: the last row a session shows could not be read', {
      sessionId: row.claudeSessionId, error: err instanceof Error ? err.message : String(err),
    });
  }
  return { rewoundAtMessageUuid: at, ...(lastRow ? { rewoundAtRowId: lastRow } : {}) };
}

/**
 * The session a copy of `source` is made from, the cut it is made at and that session's row; or
 * why no copy is made, for the door to say before it makes anything. `holdsNone`: the caller
 * knows `source` holds no conversation (a chat no message reached).
 */
export function copySourceFor(source: SessionRecord, o: { holdsNone?: boolean } = {}): Promise<CopyFrom<SessionRecord> | { no: NoCopy }> {
  return withDeadline<CopyFrom<SessionRecord> | { no: NoCopy }>(lookedUp(source, o), DOOR_MS, () => {
    log.session.info('copy source: the looks on the host took too long; the session is copied as it is', { sessionId: source.claudeSessionId });
    return { from: source.claudeSessionId, row: source };
  });
}

/** The walk and the looks behind copySourceFor, each with its own clock. */
async function lookedUp(source: SessionRecord, o: { holdsNone?: boolean }): Promise<CopyFrom<SessionRecord> | { no: NoCopy }> {
  const { getSessionByClaudeId } = await import('../session-tracker.js');
  const copy = await copySourceOf(source, {
    holds: async (row) => (o.holdsNone && row === source ? false : holdsConversation(row)),
    rowOf: getSessionByClaudeId,
  });
  if (!copy) return { no: 'nothing' };
  if (!copy.row) return copy;
  if (copy.cut) return (await lineLook(copy.row, copy.cut.rewoundAtMessageUuid))?.onChain === false ? { no: 'moved_on' } : copy;
  const cut = await pendingCutOf(copy.row);
  return cut ? { ...copy, cut } : copy;
}
