/**
 * "Replied: Thank you bo... (down)" in the last row of a lighter card in the chat (threads_light_card): a key that goes to what he
 * wrote from the card, which stands in the chat as a row of its own (hooks/chat-row-sends.ts).
 */
import { jumpTo } from '@/hooks/scroll-jump';
import { ICON_ARROW_DOWN } from '@/components/common/Icons';
import { chatIndexOf, type FiledWords } from '@/components/org/thread-chat-jump';
import { firstWords } from '@/components/org/card-field-target';
import { REPLIED_WORD } from '@/components/org/stay-words';
import { jumpBlock } from '@/utils/chat-room';
import { findChatRow, markChatRow, rowMissingText, showChatRow } from '@/utils/chat-row-jump';
import { STAY_LIVE } from '@/utils/stay-live';
import { useThreadToast } from './ThreadPanelToast';

/** How many letters of what he wrote the row says, in whole words, so the row holds them on the narrowest phone. */
const SAID_LETTERS = 14;

const flat = (s: string | null): string => (s ?? '').replace(/\s+/g, ' ').trim();
/** The first words of what he wrote. Pure. */
export const saidStart = (text: string): string => {
  const all = flat(firstWords(text, SAID_LETTERS));
  if (all.length <= SAID_LETTERS + 1) return all;
  const to = all.lastIndexOf(' ', SAID_LETTERS);
  return `${all.slice(0, to > 0 ? to : SAID_LETTERS).replace(/[,;:.\s]+$/, '')}\u2026`;
};
/** What he wrote from the card: `id` its message in the thread, `key` its send (none until the server took it). */
type Said = FiledWords & { id?: string; key?: string };
/** Its row in `history` before the chat's own record holds it, by its send; one the server has not taken yet is his newest. */
export const drawnRow = (history: Element, key: string | undefined): Element | undefined =>
  [...history.querySelectorAll<HTMLElement>('[data-queue-id]')].reverse().find((el) => key === undefined || el.dataset.queueId === key);
/** His words as the card draws them itself: the chat has no row of those another session got. */
export const onCard = (from: Element, id: string | undefined): Element | undefined =>
  [...(from.closest('.chat-thread-card')?.querySelectorAll<HTMLElement>('.session-msg-user[data-message-id]') ?? [])].find((el) => el.dataset.messageId === id);

export function ToSaid({ m, sending }: { m: Said; /** On its way: the chat's record has no row of it yet. */ sending: boolean }) {
  const toast = useThreadToast();
  const go = (from: Element) => {
    const history = from.closest('.session-history');
    const show = (row: Element | null | undefined): boolean => {
      // One the chat's record holds the chat goes to itself: a chat that follows its end takes any other scroll back.
      const index = row?.closest('.chat-thread-card') ? undefined : row?.closest<HTMLElement>('[data-msg-index]')?.dataset.msgIndex;
      if (history && index !== undefined) showChatRow(history, Number(index));
      else if (row) { jumpTo(row, { block: jumpBlock(row) }); markChatRow(row); }
      return !!row;
    };
    if (!history || (sending && show(drawnRow(history, m.key)))) return;
    findChatRow(history, (rows) => chatIndexOf(rows, m), (why) => { if (!show((m.key ? drawnRow(history, m.key) : undefined) ?? onCard(from, m.id))) toast.show({ text: rowMissingText(why), toastReason: 'failure', ms: 4000 }); });
  };
  return (
    <button type="button" className="btn btn-link btn-sm btn-link-quiet chat-lighter-said" data-testid="chat-thread-card-to-said" title="Go to what you wrote" {...STAY_LIVE} onClick={(e) => { e.stopPropagation(); go(e.currentTarget); }}>
      <span className="chat-lighter-said-words">{REPLIED_WORD}{flat(m.text) && `: ${saidStart(m.text)}`}</span> <span className="wn-text-icon" aria-hidden="true">{ICON_ARROW_DOWN}</span>
    </button>
  );
}
