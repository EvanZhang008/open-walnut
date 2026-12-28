/**
 * "Replied: Thank you bo... (down)" in the last row of a lighter card in the chat (threads_light_card): a key that goes to what he
 * wrote from the card, which stands in the chat as a row of its own (hooks/chat-row-sends.ts).
 */
import { jumpTo } from '@/hooks/scroll-jump';
import { ICON_ARROW_DOWN } from '@/components/common/Icons';
import { chatIndexOf, type FiledWords } from '@/components/org/thread-chat-jump';
import { firstWords } from '@/components/org/card-field-target';
import { REPLIED_WORD } from '@/components/org/stay-words';
import { findChatRow, markChatRow, rowMissingText } from '@/utils/chat-row-jump';
import { STAY_LIVE } from '@/utils/stay-live';
import { useThreadToast } from './ThreadPanelToast';

/** How many words of what he wrote the row says. */
const SAID_WORDS = 4;

const flat = (s: string | null): string => (s ?? '').replace(/\s+/g, ' ').trim();
/** The last row of his in `history` that says `text`: one just sent is drawn before the chat's own record holds it. */
const drawnRow = (history: Element, text: string): Element | undefined =>
  [...history.querySelectorAll('.session-msg-user')].reverse().find((el) => !el.closest('.chat-thread-card') && flat(el.textContent).includes(flat(text)));
/** His words as the card draws them itself: the chat has no row of those another session got. */
const onCard = (from: Element, text: string): Element | undefined =>
  [...(from.closest('.chat-thread-card')?.querySelectorAll('.session-msg-user') ?? [])].reverse().find((el) => flat(el.textContent).includes(flat(text)));

export function ToSaid({ m, sending }: { m: FiledWords; /** On its way: the chat's record has no row of it yet. */ sending: boolean }) {
  const toast = useThreadToast();
  const go = (from: Element) => {
    const history = from.closest('.session-history');
    const show = (row: Element | null | undefined): boolean => {
      if (row) { jumpTo(row, { block: 'center' }); markChatRow(row); }
      return !!row;
    };
    if (!history || (sending && show(drawnRow(history, m.text)))) return;
    findChatRow(history, (rows) => chatIndexOf(rows, m), (why) => { if (!show(drawnRow(history, m.text) ?? onCard(from, m.text))) toast.show({ text: rowMissingText(why), toastReason: 'failure', ms: 4000 }); });
  };
  return (
    <button type="button" className="btn btn-link btn-sm btn-link-quiet chat-lighter-said" data-testid="chat-thread-card-to-said" title="Go to what you wrote" {...STAY_LIVE} onClick={(e) => { e.stopPropagation(); go(e.currentTarget); }}>
      <span className="chat-lighter-said-words">{REPLIED_WORD}{flat(m.text) && `: ${firstWords(m.text, SAID_WORDS)}`}</span> <span className="wn-text-icon" aria-hidden="true">{ICON_ARROW_DOWN}</span>
    </button>
  );
}
