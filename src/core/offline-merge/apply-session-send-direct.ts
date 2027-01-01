/**
 * `session-send-direct`: a person's send the cloud companion handed to its session while this Mac
 * could not take it (core/sessions/sent-without-leader.ts). The words are in the session already;
 * here they are filed in the node's Threads as this Mac's send path would have filed them, under the
 * thread a Follow up named or by Walnut's pick, at the time they were sent (org/delivered-send-filing.ts).
 * It is also the task's input, as his online send is (sessions/person-delivery.ts): a plugin's program
 * run he wrote to is his. Idempotent by the message id. Nothing is delivered. Logs name ids and lengths only.
 */
import { log } from '../../logging/index.js';
import type { BoxWireIn, PressWireIn } from '../org/box-ref.js';
import { RefusedWrite, WaitsApart } from './patch-check.js';
import type { V2Context, V2Record } from './apply-v2.js';

export async function applySessionSendDirect(ctx: V2Context, record: V2Record): Promise<void> {
  const { sessionId, messageId, text, threadId, madeAt } = record as {
    sessionId?: unknown; messageId?: unknown; text?: unknown; threadId?: unknown; madeAt?: unknown;
  };
  if (typeof sessionId !== 'string' || !sessionId || typeof messageId !== 'string' || !messageId || typeof text !== 'string') {
    throw new RefusedWrite('a message sent to a session while your Mac was away could not be filed in its Threads: the record could not be read');
  }
  // Only a person's words are filed as his (sessions/sent-without-leader.ts): a record without the mark is skipped.
  if ((record as { person?: unknown }).person !== true) {
    log.session.info('offline handover: a send delivered without the leader is no person\'s; not filed', { host: ctx.hostKey, seq: record.seq, opId: record.opId, sessionId, messageId });
    ctx.result.skipped++;
    return;
  }
  const { followUpThreadOf } = await import('../org/thread-follow-up-intent.js');
  const thread = followUpThreadOf(threadId);
  // The box of its card it was typed in (org/box-ref.ts): it never reads more than that box.
  const { boxOfWire, pressOfWire, threadPressOf } = await import('../org/box-ref.js');
  const box = thread ? boxOfWire(record as BoxWireIn) : undefined, press = thread ? threadPressOf(record as BoxWireIn & PressWireIn) : pressOfWire(record as PressWireIn);
  const at = typeof madeAt === 'number' && Number.isFinite(madeAt) && madeAt > 0 ? madeAt + ctx.offset : ctx.at;
  // First, so a filing that fails leaves the task his. A session not known here yet is no task's: asked again below.
  const { personMessageDelivered } = await import('../sessions/person-delivery.js');
  await personMessageDelivered({ sessionId, at, via: 'companion-send-direct', messageId, reached: (record as { how?: unknown }).how === 'direct' ? 'cli' : 'host-queue', clock: ctx.hostKey });
  const { fileDeliveredSend } = await import('../org/delivered-send-filing.js');
  // Pictures the host saved beside the words (the host route: sent-without-leader.ts `pictures`).
  const pictures = (record as { pictures?: unknown }).pictures;
  const out = await fileDeliveredSend({
    sessionId, messageId, text, at, ...(thread ? { threadId: thread } : {}), ...(box ? { box } : {}), ...(press ? { press } : {}),
    ...(typeof pictures === 'number' && pictures > 0 ? { pictures } : {}),
  });
  // The companion's journal drains apart from the host's, which may not have named the session to
  // this leader yet: the filing is best effort, so it waits apart (the records behind it drain on),
  // asked again on the drain's backoff and given up quietly past it (a session truly gone).
  if (out === 'unknown-session') throw new WaitsApart('the session this message went to is not known here yet');
  log.session.info('offline handover: a send the companion delivered is filed in its Threads', {
    host: ctx.hostKey, seq: record.seq, opId: record.opId, sessionId, messageId, thread: thread ?? null, chars: text.length, out,
  });
  if (out === 'filed' || out === 'answered') ctx.result.replayed++; else ctx.result.skipped++;
}
