/**
 * What he had not read on a card an agent closes counts as handled with it (2026-12-25, the user's lead: "the agent
 * may close, what is unread counts as handled with it, and the card says who closed it and why; head and messages say
 * the same"). Until then the card said Done and its messages still asked him to read them.
 *
 * One rule for every door an agent closes through: threads-model.ts updateThread, the one place such a close is
 * written, puts an empty `closed.unread` on it, and the store's one write runs this step after the write's own words
 * are filed. Each message still his to read is stored handled by the node's word (`acted.how` done, at the close's
 * time), never as an act of his, and `closed.unread` names them, or goes when there were none. The close undone, by
 * whoever opens the card again, those same messages are his to read again. His own close and the ones Walnut makes by
 * itself carry no such field and pass through as they are. Pure.
 */
import { ThreadError, type OrgThread, type ThreadsFile } from './threads-model.js';
import { undoPress } from './thread-ack-undo.js';
import { isOpenerCopy } from './thread-message-fields.js';
import { replyBox, type RequestFields, type ThreadReply } from './thread-requests.js';
import { unreadRefusal } from './thread-owed.js';
import { status5Of, type Status5Thread } from './thread-status5.js';

type Head = RequestFields & { id?: string };

/** `t` with `each` over every reply on it, given the name its status and `closed.unread` go by: its id, or the first post's own. */
function withReplies(t: OrgThread, each: (r: ThreadReply, name: string | undefined, head: Head) => ThreadReply): OrgThread {
  const on = <M extends object>(m: M): M => {
    const head = m as Head;
    if (!head.replies) return m;
    const next = head.replies.map((r) => each(r, isOpenerCopy(r) ? t.opener?.id : (r as { id?: string }).id, head));
    return next.some((r, i) => r !== head.replies![i]) ? { ...m, replies: next } : m;
  };
  const opener = t.opener && on(t.opener), messages = t.messages.map(on);
  return opener === t.opener && messages.every((m, i) => m === t.messages[i]) ? t : { ...t, ...(opener ? { opener } : {}), messages };
}

/** `t`, just closed by an agent, with what he had not read handled by that close. Refused with an answer of his in it, reason or none: what stood there was asked before the write (thread-owed.ts), so this one came with it. */
function handled(t: OrgThread): OrgThread {
  const closed = t.closed!, at = closed.at;
  // On words of his that ask for it, or with words its line calls nothing for him (thread-done-kind.ts), it stands.
  const refused = closed.quoted || t.doneAt === at ? null : unreadRefusal(t, 'closed', true);
  if (refused) throw new ThreadError(refused.code, refused.status, refused.message);
  const says = status5Of(t as unknown as Status5Thread, Date.parse(at)).messages;
  const unread: string[] = [];
  const next = withReplies(t, (r, name) => {
    if (name === undefined || r.acted || says[name] !== 'read') return r;
    unread.push(name);
    return { ...r, acted: { at, how: 'done' } };
  });
  const { unread: _none, ...bare } = closed;
  return { ...next, closed: unread.length ? { ...bare, unread } : bare };
}

/** `t`, open again after the close `closed`, with what that close had handled his to read again. */
function unreadAgain(t: OrgThread, closed: NonNullable<OrgThread['closed']>, now: number): OrgThread {
  const names = new Set(closed.unread);
  const boxes: string[] = [];
  withReplies(t, (r, name, head) => {
    if (name !== undefined && names.has(name) && r.acted?.how === 'done' && r.acted.at === closed.at && head.req !== undefined) boxes.push(replyBox({ req: head.req, ...(head.reqNode ? { node: head.reqNode } : {}), name: r.name }));
    return r;
  });
  return boxes.length ? undoPress(t, { boxes }, now, 'agent').thread : t;
}

/** `file` with that done on each thread this write closed or opened again. */
export function withCloseHandled(before: ThreadsFile, file: ThreadsFile, at: string): ThreadsFile {
  if (file.threads === before.threads) return file;
  const was = new Map(before.threads.map((t) => [t.id, t]));
  let changed = false;
  const threads = file.threads.map((t) => {
    const old = was.get(t.id);
    if (old === t) return t;
    const next = t.closed?.unread && t.closed.at !== old?.closed?.at ? handled(t) : !t.closed && old?.closed?.unread?.length ? unreadAgain(t, old.closed, Date.parse(at)) : t;
    if (next !== t) changed = true;
    return next;
  });
  return changed ? { ...file, threads } : file;
}
