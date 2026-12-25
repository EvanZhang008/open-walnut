/**
 * The answers of a Request are read by name (src/core/org/thread-requests.ts replyBox), a box of a card by the id of what it
 * stands for: a message, the first post, the thread's summary. One of these holds all the answers under its Request, so what
 * is true of it ends when one of them is unread again. Pure.
 */
import type { OrgThread } from '@/api/org-threads';
import { hisOpener } from '../../../../src/core/org/thread-view';
import { replyOfBox, requestKey, type ThreadReply } from '../../../../src/core/org/thread-requests';

type Holder = { id?: string; req?: number; reqNode?: string; replies?: ThreadReply[] };
const requestOf = (h: Holder | undefined): string | null => (h?.req === undefined ? null : requestKey(h.req, h.reqNode));

/**
 * The boxes of `boxes` that hold an answer `names` names. A first post an agent wrote heads no question of his: what was said
 * under it stands in two boxes, the newest words (`description`) in one and what came before them in the other. Pure.
 */
export function boxesOver(t: Pick<OrgThread, 'messages' | 'opener' | 'reply'>, boxes: Iterable<string>, names: readonly string[]): string[] {
  const asked = new Set(names.flatMap((n) => { const r = replyOfBox(n); return r ? [requestKey(r.req, r.node)] : []; }));
  if (!asked.size) return [];
  const holders = [...(t.messages as Holder[]), ...(t.opener ? [t.opener as Holder] : [])];
  // The summary is the newest answer: it stands in the Request that answer is filed under.
  const summary = holders.filter((h) => h.replies?.some((r) => r.from === 'summary' || (!!t.reply && r.text === t.reply)));
  const first = t.opener as Holder | undefined, newest = first && !hisOpener(t.opener) && summary.includes(first) ? first.replies!.at(-1)!.name : undefined;
  const under = names.flatMap((n) => { const r = replyOfBox(n); return r && requestKey(r.req, r.node) === requestOf(first) ? [r.name] : []; });
  const over = (box: string): boolean => {
    if (newest && box === 'description') return under.includes(newest);
    if (newest && box === 'opener') return under.some((n) => n !== newest);
    if (box === 'description') return summary.some((h) => asked.has(requestOf(h) ?? ''));
    const key = requestOf(box === 'opener' ? (t.opener as Holder | undefined) : holders.find((h) => h.id === box));
    return key !== null && asked.has(key);
  };
  return [...boxes].filter(over);
}
