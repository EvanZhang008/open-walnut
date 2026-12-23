/**
 * The reference cards under one chat row (experiment threads_ref_cards; 2026-12-16, the user: a
 * reply that answers on another task's card shows that card in the chat as a reference; 2026-12-22: a
 * click on a thread in a leader's chat opens it there, not in the subtask). A reply's thread ids, and
 * its thread lines, that name a thread of another task are drawn under it (ChatThreadRef.tsx): one row
 * each, and the whole card only for a thread the reply wrote a line for (2026-12-23, the user,
 * paraphrased: a Source line named a thread and its whole decision card stood in his chat); a
 * click on any thread link in the row opens that thread here. Off, or in a chat whose host gives no
 * card (its task keeps no Threads), this draws nothing and takes no click.
 */
import { useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode, type RefObject } from 'react';
import type { ReplyThread } from '@open-walnut/reply-thread';
import { DisclosureButton } from '@/components/controls/Disclosure';
import { useExperimental } from '@/hooks/useExperimental';
import { jumpTo } from '@/hooks/scroll-jump';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { claimAgentLinkClick, clickedThreadLink } from '@/utils/open-anywhere';
import { THREAD_LINK_NOTES, showThreadLinkNote } from '@/utils/thread-link-open';
import { log } from '@/utils/log';
import { ReplyThreadContext } from './reply-thread-line';
import { ChatThreadRef } from './ChatThreadRef';
import { LIST_AT_MOST, OPEN_AT_MOST, refsToDraw, threadIdsIn, withPicked, type RefAt } from './thread-refs-model';
import { lookThreadRef, pickRef, pickedRefsOf, refsStamp, subscribeThreadRefs, threadRefOf, wantThreadRefs } from './thread-refs-store';
import { useRowDisclosure } from './row-disclosure';
import '@/styles/chat-thread-refs.css';

export interface ChatThreadRefsOfRow {
  /** Open a thread under this row; null when the row takes no thread (ThreadInPlaceContext). */
  open: ((threadId: string) => void) | null;
  /** Threads this row draws a reference card of: their lines under the reply are not drawn again. */
  drawn: ReadonlySet<string> | null;
  /** The cards, under the row's words. */
  list: ReactNode;
}

const NONE: readonly string[] = [];

export function useChatThreadRefs(p: {
  role: string;
  /** The row's words as shown. */
  text: string | undefined;
  streaming: boolean;
  /** The row's thread lines: one that names another task's thread is drawn as its card. */
  lineThreads: readonly ReplyThread[];
  /** The threads the reply already draws as cards. */
  cardIds: ReadonlySet<string> | null;
  rowId: string | undefined;
  rowAt: string | undefined;
  sessionId: string | undefined;
  contentRef: RefObject<HTMLElement | null>;
}): ChatThreadRefsOfRow {
  const on = useExperimental('threads_ref_cards');
  const host = useContext(ReplyThreadContext);
  const chat = on && host?.refCard ? host.chat : undefined;
  const rowKey = `${p.sessionId ?? ''}:${p.rowId ?? p.rowAt ?? ''}`;
  const auto = !!chat && p.role === 'assistant' && !p.streaming;
  const lineKey = auto ? p.lineThreads.filter((t) => t.node && t.node !== chat && !t.gone).map((t) => t.id).join(' ') : '';
  const named = useMemo(() => (auto ? [...new Set([...threadIdsIn(p.text), ...(lineKey ? lineKey.split(' ') : [])])] : NONE), [auto, p.text, lineKey]);
  const picked = useSyncExternalStore(subscribeThreadRefs, () => (chat ? pickedRefsOf(rowKey) : NONE));
  const ids = useMemo(() => (picked.length ? [...new Set([...named, ...picked])] : named), [named, picked]);
  // By its own ids: another row's lookup draws nothing here.
  const stamp = useSyncExternalStore(subscribeThreadRefs, () => (chat && ids.length ? refsStamp(chat, ids) : ''));
  useEffect(() => (chat && ids.length ? wantThreadRefs(chat, ids) : undefined), [chat, ids]);

  const { autoRefs, refs, drawn } = useMemo(() => {
    const found = new Map<string, RefAt>();
    if (chat) for (const id of ids) { const row = threadRefOf(chat, id); if (row) found.set(id, row); }
    const mine = chat ? refsToDraw(named, found, chat, p.cardIds) : [];
    return {
      autoRefs: mine,
      refs: withPicked(mine, picked, found),
      // By every id the row may name it with, so its thread line is not drawn beside its card.
      drawn: mine.length ? new Set(mine.flatMap((r) => [r.id, ...named.filter((a) => found.get(a)?.thread_id === r.id)])) : null,
    };
  }, [chat, ids, named, picked, p.cardIds, stamp]); // eslint-disable-line react-hooks/exhaustive-deps -- the stamp is the store's change

  // By the id a merged thread has now too: the words and the line may name it by two ids.
  const lined = useMemo(() => new Set((lineKey ? lineKey.split(' ') : []).flatMap((id) => [id, ...(chat ? [threadRefOf(chat, id)?.thread_id ?? id] : [])])), [lineKey, chat, stamp]); // eslint-disable-line react-hooks/exhaustive-deps -- the stamp is the store's change
  const [focus, setFocus] = useState<{ id: string; n: number } | null>(null);
  const open = useLeanCallback((threadId: string, anchor?: HTMLElement) => {
    if (!chat) return;
    anchor?.setAttribute('aria-busy', 'true');
    const where = anchor?.getBoundingClientRect() ?? null;
    void lookThreadRef(chat, threadId).then((row) => {
      anchor?.removeAttribute('aria-busy');
      if (!row?.task_id || !row.thread_id || row.gone) {
        const why = !row ? 'failed' : row.gone ? 'gone' : 'missing';
        log.info('thread-refs', 'thread not opened in place', { taskId: chat, threadId, why });
        showThreadLinkNote(where, THREAD_LINK_NOTES[why]);
        return;
      }
      log.info('thread-refs', 'thread opened in place', { taskId: chat, threadId: row.thread_id, owner: row.task_id });
      // The reply's own card of this thread of its task is the thread here already: into view.
      const card = row.task_id === chat ? p.contentRef.current?.querySelector<HTMLElement>(`[data-testid="chat-thread-card"][data-now-id="${row.thread_id}"]`) : null;
      if (card) { jumpTo(card, { block: 'nearest' }); return; }
      if (!autoRefs.some((r) => r.id === row.thread_id)) pickRef(rowKey, threadId);
      setFocus((f) => ({ id: row.thread_id!, n: (f?.n ?? 0) + 1 }));
    });
  }, [chat, autoRefs, rowKey, p.contentRef]);

  // A thread link clicked anywhere in this row opens here: claimed before the app's fallback takes it.
  useEffect(() => {
    const el = p.contentRef.current;
    if (!chat || !el) return undefined;
    const onClick = (e: MouseEvent) => {
      const link = clickedThreadLink(e);
      if (!link) return;
      claimAgentLinkClick(e);
      e.preventDefault();
      open(link.id, link.anchor);
    };
    el.addEventListener('click', onClick);
    return () => el.removeEventListener('click', onClick);
  }, [chat, p.contentRef, open]);

  const [showAll, setShowAll] = useRowDisclosure(`thread-refs-more\n${rowKey}`, false);
  const many = autoRefs.length > LIST_AT_MOST;
  const shown = many && !showAll ? refs.filter((r, i) => r.clicked || i < LIST_AT_MOST || r.id === focus?.id) : refs;
  const rowMs = Date.parse(p.rowAt ?? '') || 0;
  const list = !chat || !refs.length ? null : (
    <div className="chat-thread-refs" data-testid="chat-thread-refs">
      {shown.map((r) => <ChatThreadRef key={r.id} chat={chat} at={r} rowKey={rowKey} rowMs={rowMs} opensByItself={!r.clicked && autoRefs.length <= OPEN_AT_MOST && (lined.has(r.asked) || lined.has(r.id))} focus={focus} />)}
      {many && (
        <span className="chat-thread-refs-more">
          <DisclosureButton expanded={showAll} inline data-testid="chat-thread-refs-more" onClick={() => setShowAll(!showAll)}>
            {showAll ? 'Fewer threads' : `${refs.length - shown.length} more threads`}
          </DisclosureButton>
        </span>
      )}
    </div>
  );
  return { open: chat ? open : null, drawn, list };
}
