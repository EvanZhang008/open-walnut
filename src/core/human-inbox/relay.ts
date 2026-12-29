/**
 * Human-inbox bridge relay (runs on the PRIMARY box).
 *
 * A cloud replica has the letters' data dir but not the daemons, so answering a
 * letter there could never reach the origin session. Every `/api/v1/human-inbox`
 * route on a replica therefore relays here over the `server.human-inbox.*`
 * control actions, and this file is the ONE place that maps an action name onto
 * the same functions the primary's own routes call.
 *
 * Shapes match the HTTP responses exactly (`{ letters, unreadCount }`,
 * `{ letter }`, `{ letter, delivery }`, `{ id }`), so the replica can pass the
 * reply straight through to the client. The one addition: read / pin / archive
 * also carry `storeUpdatedAt` (and `superseded` on a refused late replay), which
 * the replica keeps for itself and strips before answering.
 */

import {
  agentReply,
  getLetter,
  listLetters,
  readLetterBodyRange,
  setLetterState,
  settleLetter,
  LetterError,
  type LetterStateWrite,
} from './store.js';
import { HUMAN_INBOX_CHUNK_BYTES } from './types.js';
import {
  answerLetterAndDeliver,
  answeredByCaller,
  withUserWords,
  humanReplyAndDeliver,
  resolveLetterSender,
  savePicturesOnce,
  sendLetterAsCallerOnce,
  sentAnswer,
} from './letter-ops.js';
import type { AgentReplyInput, NewLetter } from './types.js';
import { withAnswerBy } from '../../lib/answer-by.js';
import { boxOfWire, drewToOf } from '../org/box-ref.js';

export { LetterError };

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/**
 * How long a relayed answer or reply waits for its delivery before the primary
 * answers with the recorded turn and a `pending` delivery. Well inside the
 * replica route's own 12s deadline, which also has to cover the bridge round
 * trip: a replica that timed out first would tell the phone "try again" about a
 * reply the primary already threaded.
 */
const RELAY_DELIVERY_WAIT_MS = 7_000;
/**
 * How long a relayed letter's send may take: the replica's route gives up at the same 12s, the way
 * here and back included, and a decision letter waits on model reads that let go before this moment
 * (lib/answer-by.ts), so the replica is never told a letter failed that is sent afterwards.
 */
const RELAY_SEND_MS = 10_000;

function requireId(p: Record<string, unknown>): string {
  const id = str(p.id).trim();
  if (!id) throw new LetterError('id is required', 'invalid', 400);
  return id;
}

function requireBool(p: Record<string, unknown>, field: string): boolean {
  const v = p[field];
  if (typeof v !== 'boolean') throw new LetterError(`${field} (boolean) is required`, 'invalid', 400);
  return v;
}

function sinceOf(p: Record<string, unknown>): { since?: number } {
  return typeof p.since === 'number' && Number.isFinite(p.since) && p.since > 0 ? { since: p.since } : {};
}

function stateWrite(write: LetterStateWrite): Record<string, unknown> {
  return {
    letter: write.letter,
    storeUpdatedAt: write.storeUpdatedAt,
    ...(write.superseded ? { superseded: true } : {}),
  };
}

export async function handleHumanInboxRelayAction(
  sub: string,
  p: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  switch (sub) {
    case 'item-prepare':
    case 'item-execute':
    case 'item-execution':
    case 'item-tasks':
    case 'item-task': {
      const origin = 'remote-http';
      const letterId = str(p.letterId);
      const itemId = str(p.itemId);
      const { prepareInboxItem, storedInboxItem } = await import('./item-plans.js');
      if (sub === 'item-prepare') return await prepareInboxItem(letterId, itemId, p.body, origin) as unknown as Record<string, unknown>;
      const { executeInboxItem, queryInboxItem } = await import('./item-execution.js');
      if (sub === 'item-execute') {
        const { humanActionApiBase } = await import('../../ops/human-action-policy.js');
        // A follower that names no verdict is older than it, and kept the old rule: the person.
        const asPerson = p.asPerson !== false;
        // A caller whose press is not the person's own is named to the letter's sender (callerSid);
        // a follower older than that field which says "not the person" sent an outside caller.
        const pressedBy = str(p.callerSid) || (asPerson ? undefined : 'external');
        const receipt = await executeInboxItem(letterId, itemId, p.body, origin, humanActionApiBase(), asPerson, pressedBy);
        return { ...await queryInboxItem(letterId, itemId, origin), receipt };
      }
      if (sub === 'item-execution') return await queryInboxItem(letterId, itemId, origin) as unknown as Record<string, unknown>;
      await storedInboxItem(letterId, itemId);
      const { itemTaskPage, itemTaskPreview } = await import('./item-status.js');
      if (sub === 'item-task') return await itemTaskPreview(str(p.taskId)) as unknown as Record<string, unknown>;
      const query = (p.query ?? {}) as Record<string, unknown>;
      return await itemTaskPage(str(query.query ?? query.q), Math.max(0, Number(query.offset) || 0), Math.min(100, Math.max(1, Number(query.limit) || 25))) as unknown as Record<string, unknown>;
    }
    case 'list':
      return await listLetters({ archived: p.archived === true }) as unknown as Record<string, unknown>;
    case 'get': {
      const letter = await getLetter(requireId(p));
      if (!letter) throw new LetterError(`Letter not found: ${str(p.id)}`, 'not_found', 404);
      return { letter };
    }
    // One BOUNDED slice of a body document. This is the whole reason a letter's
    // html cap can be 100MB: a replica serving a phone's body request loops this
    // action, so the biggest thing that ever rides one bridge frame is a chunk —
    // not the document. `data` is base64 because a slice can split a UTF-8 char
    // (the caller reassembles bytes, then decodes), same contract as fs.readRange.
    case 'body': {
      const id = requireId(p);
      const turn = typeof p.turn === 'number' && Number.isInteger(p.turn) && p.turn >= 0 ? p.turn : undefined;
      const start = typeof p.start === 'number' && p.start >= 0 ? Math.trunc(p.start) : 0;
      const requested = typeof p.length === 'number' && p.length > 0 ? Math.trunc(p.length) : HUMAN_INBOX_CHUNK_BYTES;
      const slice = await readLetterBodyRange(id, {
        ...(turn !== undefined ? { turn } : {}),
        start,
        length: Math.min(requested, HUMAN_INBOX_CHUNK_BYTES),
      });
      if (!slice) throw new LetterError(`Letter body not found: ${id}`, 'not_found', 404);
      return {
        data: slice.data.toString('base64'),
        bytesRead: slice.bytesRead,
        fileSize: slice.fileSize,
        eof: slice.eof,
        format: slice.format,
      };
    }
    case 'send': {
      const { callerSid, ...input } = p;
      const sid = typeof callerSid === 'string' ? callerSid : undefined;
      // A routine update from a task that keeps Threads goes to its thread, as on the primary.
      const { fileLetterAsThreadUpdate, filedAnswer } = await import('./letter-to-thread.js');
      // reply_turn_threads: an update filed as a thread is linked to the sending session's turn (org/turn-wrote.ts).
      const { opTurn, writtenByTurn } = await import('../org/turn-wrote.js');
      const filed = await writtenByTurn(opTurn({ sid }, 'human_inbox_send'), () => fileLetterAsThreadUpdate(input as unknown as Omit<NewLetter, 'sender'>, sid));
      if (filed) return filedAnswer(filed) as unknown as Record<string, unknown>;
      // The away thread (away-thread.ts) and the info rule (info-letter-rule.ts) answer the same
      // through a replica as on the primary.
      return sentAnswer(await withAnswerBy(Date.now() + RELAY_SEND_MS, () => sendLetterAsCallerOnce(input as unknown as Omit<NewLetter, 'sender'>, sid), { fresh: true }));
    }
    case 'reply': {
      // The replica stamps callerSid from its request header (human-inbox-v1.ts), never from the body,
      // so the turn's writer is resolved here exactly as the primary's own route resolves it.
      const { id, callerSid, ...input } = p;
      const sender = await resolveLetterSender(typeof callerSid === 'string' ? callerSid : undefined);
      // A session's reply through a replica meets the same repeat check as on the primary (duplicate-letter.ts).
      return { letter: await agentReply(requireId({ id }), input as unknown as AgentReplyInput, { refuseDuplicate: true, sender }) };
    }
    // The reader's flags answer with the index clock the write stamped: that is
    // how the replica knows when its git-synced copy has caught up with it (see
    // replica-state.ts). `since` marks a replay of a change the human made while
    // this box was out of reach; a newer change on this box wins over it.
    case 'read':
      return stateWrite(await setLetterState(requireId(p), 'read', requireBool(p, 'read'), sinceOf(p)));
    case 'pin':
      return stateWrite(await setLetterState(requireId(p), 'pinned', requireBool(p, 'pinned'), sinceOf(p)));
    case 'archive':
      return stateWrite(await setLetterState(requireId(p), 'archived', requireBool(p, 'archived'), sinceOf(p)));
      // `'relay'`: this ran on the PRIMARY on behalf of a replica, so neither the console nor
      // the phone touched this box directly and claiming either would be a guess.
    case 'answer': {
      // A session's call through the replica names its caller, so the primary records the task
      // that answered and refuses it a plugin's letter (letter-ops.ts), as on this box.
      const by = withUserWords(await answeredByCaller(typeof p.callerSid === 'string' ? p.callerSid : undefined), p);
      const pictures = await savePicturesOnce(requireId(p), p, { kind: 'answer', by });
      return await answerLetterAndDeliver(requireId(p), {
        actionId: str(p.actionId),
        ...(typeof p.freeText === 'string' ? { freeText: p.freeText } : {}),
        ...drewToOf(p.threadDrewTo),
        ...(pictures.length ? { images: pictures } : {}),
        ...(by ? { by } : {}),
      }, 'relay', { answerBy: Date.now() + RELAY_DELIVERY_WAIT_MS }) as unknown as Record<string, unknown>;
    }
    case 'settle': {
      const by = await answeredByCaller(typeof p.callerSid === 'string' ? p.callerSid : undefined);
      if (p.renewed !== undefined) {
        const { reportSignInRenewed } = await import('./sign-in-renewed.js');
        return { ...await reportSignInRenewed(requireId(p), p.renewed, by ?? undefined) };
      }
      return { letter: await settleLetter(requireId(p), { reason: str(p.reason), ...(by ? { by } : {}) }) };
    }
    case 'redact-credentials': {
      const { redactLetterCredentials } = await import('./store.js');
      return await redactLetterCredentials(requireId(p));
    }
    case 'human-reply': {
      const by = withUserWords(await answeredByCaller(typeof p.callerSid === 'string' ? p.callerSid : undefined), p);
      const pictures = await savePicturesOnce(requireId(p), p, { kind: 'reply' });
      return await humanReplyAndDeliver(requireId(p), {
        text: str(p.text),
        ...(pictures.length ? { images: pictures } : {}),
        ...(p.clientId !== undefined ? { clientId: str(p.clientId) } : {}),
        ...(by ? { by } : {}),
        // His words on the letter's thread, sent on a replica (org/letter-follow-up.ts).
        ...(p.whileWaiting === true ? { whileWaiting: true } : {}),
        ...(p.repeatOnly === true ? { repeatOnly: true } : {}),
        ...((box) => (box ? { box } : {}))(boxOfWire(p)),
        ...drewToOf(p.threadDrewTo),
      }, { answerBy: Date.now() + RELAY_DELIVERY_WAIT_MS }) as unknown as Record<string, unknown>;
    }
    default:
      throw new LetterError(`unknown human-inbox action: ${sub}`, 'invalid', 400);
  }
}
