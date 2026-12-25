/**
 * What a thread_update that asks is told when a reply of the same turn is still unread there (2026-12-25: a node wrote
 * an update and, 3 to 14 s later, the decision that said it again; the user read the same twice, with two keys). The
 * two are two calls the node chose, so only it knows whether the decision says all of it: the receipt names the unread
 * reply and gives the one short call that takes it off (`covers` alone, thread-covered.ts). Nothing is compared, nothing
 * is taken off here. An unread reply of an earlier turn alone is no such pair, and is not told. Pure.
 */
import { isCallId } from '../../lib/op-call-id.js';
import type { OrgThread } from './threads-model.js';
import { Edit } from './thread-requests-edit.js';
import { actedOn, isTold, type ThreadReply } from './thread-requests.js';

const WORDS_SHOWN = 60;

/** Written by a call: a line's reply is filed at its turn's end, so it is an earlier turn's though its time may be past that end. */
export const byOp = (r: ThreadReply): boolean => (r.write ? isCallId(r.write) : !!r.sid);

/** The replies of the node on `t` he has not read, his decision left out, oldest first. */
function unreadBeside(t: OrgThread, now: number): ThreadReply[] {
  const e = new Edit(t);
  const aside = (r: ThreadReply): boolean => { const s = (r as { snoozed?: { until: string } }).snoozed; return !!s && Date.parse(s.until) > now; };
  return e.keys().flatMap((k) => e.head(k)?.replies() ?? []).filter((r) => r.kind !== 'ask' && !actedOn(r) && !isTold(r) && !aside(r)).sort((a, b) => a.at.localeCompare(b.at));
}

/** The note for the session that just asked on `t`, its turn begun after `since` (not known: every unread reply counts); none when nothing it wrote this turn is unread there. */
export function besideAskNote(t: OrgThread, since: string | undefined, now: number): string | undefined {
  if (t.state !== 'needs' || t.closed) return undefined;
  const unread = unreadBeside(t, now), last = unread.at(-1);
  if (!last || !unread.some((r) => byOp(r) && (!since || r.at > since))) return undefined;
  const words = last.text.replace(/\s+/g, ' ').trim();
  const which = `${unread.length > 1 ? `${unread.length} replies, the newest` : 'your reply'} of ${last.at} ("${words.length > WORDS_SHOWN ? `${words.slice(0, WORDS_SHOWN).trimEnd()}\u2026` : words}")`;
  return `Beside this decision he still has ${which} to read. If the decision says all of that, he reads the same twice: send thread_update {"id":"${t.id}","covers":"${last.at}"} alone, no words. If not, leave it.`;
}
