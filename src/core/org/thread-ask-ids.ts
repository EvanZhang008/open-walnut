/**
 * Step `ask_ids`, for the one-shape runner (thread-one-shape-steps.ts): a card that waits on a decision stored before decisions had
 * ids has none, so his page sends a press on it as words alone, and the press stands as a reply, not as his pick. The card takes an
 * id; the message that asks it takes the same id and, where it kept none, the card's choices. The id is made from the card and its
 * question, so a second run gives the same one. No words are read or matched: a card with no question of its own, or one done with,
 * stays as it is. A card whose id is not the one of the question that waits on it (split-ask-id.ts: a move gave the card a new
 * one) takes that question's; with questions of several ids waiting it stays (`several`). So does a card of a task kept local (`kept_local`, private-tasks/visibility.ts keptLocal), and one where what he sees
 * would change, now or after the next ordinary write (`would_change`, `next_write`, thread-step-check.ts). Pure.
 */
import crypto from 'node:crypto';
import { choicesIn } from './thread-ask-choices.js';
import { splitAskId } from './split-ask-id.js';
import { countThread, isRaw, repliesIn, storedReplies, withHeads, type Raw } from './thread-one-shape.js';
import type { ReadBy } from './thread-one-shape-once.js';
import { ASKED, outlastsNextWrite, seenAlike, sees, type Sees } from './thread-step-check.js';

export const ASK_IDS_LEFT = ['kept_local', 'would_change', 'next_write', 'several', 'other_question'] as const;
/** `id`: the decision id the card took, or with `left` would take but stays without, with why; `was`: the card's own, where it had one; `message`: the id of the message that asks it, where one does. */
export interface AskIdGiven { made: Raw; id?: string; was?: string; message?: string; left?: (typeof ASK_IDS_LEFT)[number] }

const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const last = <T,>(xs: readonly T[]): T | undefined => xs[xs.length - 1];

/**
 * `kept` with its waiting decision and the message that asks it under one id, or itself where there is nothing to name. The card
 * with none takes the one its message holds, else one made here; a card split from its question takes that question's; a message
 * with none takes the card's. Only a message that asks the card's own question is named: the same question, or, where it kept none,
 * filed when the card began to wait or saying the card's words. A card a task report asks on (reportAsk) is left out. Pure.
 */
export function askIdGiven(kept: Raw): AskIdGiven {
  const ask = text(kept.ask), card = text(kept.askId) || undefined;
  if (kept.closed || kept.state !== 'needs' || kept.movedTo || kept.mergedInto || kept.reportAsk || !ask) return { made: kept };
  const waiting = storedReplies(kept).filter((r) => r.kind === 'ask' && !r.acted);
  const asksIt = (r: Raw): boolean => (text(r.ask) ? text(r.ask) === ask : r.at === kept.needsAt || (!!text(r.text) && r.text === kept.reply));
  let id: string, it: Raw | undefined, was: string | undefined;
  if (card) {
    const split = splitAskId(kept);
    if (split === 'several') return { made: kept, left: 'several' };
    if (split) {
      // Its choices are the card's, or it kept none: his press on another choice would be a pick no more.
      const labels = (xs: unknown): string => (Array.isArray(xs) ? xs : []).map((o) => text(isRaw(o) ? o.label : o)).join('\n');
      const sameChoices = (r: Raw): boolean => { const own = labels(r.choices ?? r.options); return !own || own === labels(kept.options); };
      it = last(waiting.filter((r) => r.askId === split.message && asksIt(r) && sameChoices(r)));
      if (!it) return { made: kept, id: split.message, was: card, left: 'other_question' };
      [id, was] = [split.message, card];
    } else {
      // The card's own question waits under its id: nothing to name. None waits under any: its message takes the card's.
      if (waiting.some((r) => text(r.askId))) return { made: kept };
      it = last(waiting.filter(asksIt));
      if (!it) return { made: kept };
      id = card;
    }
  } else {
    it = last(waiting.filter((r) => text(r.askId) && asksIt(r))) ?? last(waiting.filter((r) => !text(r.askId) && asksIt(r)));
    id = text(it?.askId) || `ak-${crypto.createHash('sha256').update(`${String(kept.id)}\n${String(kept.needsAt ?? '')}\n${ask}`).digest('hex').slice(0, 10)}`;
  }
  const choices = choicesIn({ options: Array.isArray(kept.options) ? kept.options : [] });
  const named = (r: Raw): Raw => ({ ...r, askId: id, ...(choices.length && !r.options && !r.choices ? { options: choices.map((c) => c.label), choices } : {}) });
  const made = withHeads({ ...kept, askId: id }, (h) => (it && repliesIn(h).includes(it) ? { ...h, replies: (h.replies as unknown[]).map((r) => (isRaw(r) && r === it ? named(r) : r)) } : h));
  return { made, id, ...(was ? { was } : {}), ...(typeof it?.id === 'string' ? { message: it.id } : {}) };
}

/** The step on a stored card of its node: `local`, the node's task or one above it is kept local. Pure. */
export function askIdsOn(kept: Raw, read: ReadBy, now: number, local: boolean): AskIdGiven {
  const a = askIdGiven(kept);
  if (!a.id) return a;
  const stays = (left: NonNullable<AskIdGiven['left']>): AskIdGiven => ({ ...a, made: kept, left });
  if (local) return stays('kept_local');
  const [was, is] = [read(kept), read(a.made)];
  const [saw, see] = was && is ? [sees(kept, read, now), sees(a.made, read, now)] : [];
  const alike = !!saw && !!see && (seenAlike(saw, see) || (!!a.message && onItsMessage(saw, see, a.message)));
  // Nor does any of its counts move (requests_wip, on a card with more words after its question): the runner would refuse its whole task.
  if (!was || !is || !alike || JSON.stringify(countThread(kept, was, now)) !== JSON.stringify(countThread(a.made, is, now))) return stays('would_change');
  if (!outlastsNextWrite(was, is, now)) return stays('next_write');
  return a;
}

/**
 * A card split from its message, or one of them with no id, showed that decision on itself alone, and its message as history: with one id the decision is on
 * its message (as asks_filed puts it), the same decision, and nothing else he sees moves.
 */
function onItsMessage(was: Sees, is: Sees, message: string): boolean {
  const { [ASKED]: _card, [message]: _message, ...words } = was.words;
  return was.words[ASKED] === 'decide' && is.words[message] === 'decide' && !(ASKED in is.words) && seenAlike({ ...was, words }, is);
}
