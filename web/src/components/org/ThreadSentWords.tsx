/**
 * His words on a thread card that the task has not answered yet, read from the thread's own record
 * (2026-11-20: a reply sent on a card vanished while the card stayed, leaving no history of it).
 * The card used to echo his reply from its own memory only, so a reload or a
 * redraw lost it. Now every card of a thread of a task below draws them from `t.messages`: the
 * messages after the node last spoke (an answer, its first post, or its summary), and any reply
 * still on its way, each with what became of it. A reply just sent and not yet in the record
 * (`justSent`) is shown the same way until the record holds it.
 *
 * His one reply is drawn once, whatever came first (2026-12-20, a card drew his reply twice): the
 * page's own guess of it (thread-drawn-now.ts heardOn) goes once the record or the server's answer
 * holds the same words (guessFiled), and a message listed twice (a read and an event) is one.
 */
import { cardView, summaryAt } from '@open-walnut/thread-view';
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import { hisWords } from './thread-card-text';
import { guessFiled } from './thread-drawn-now';
import { SENDING_WORD } from './stay-words-sent';

/** At most this many of his newest words the task already has; every reply still on its way shows. */
const SETTLED_MAX = 3;

const onItsWay = (m: Pick<OrgThreadMessage, 'delivery'>) => m.delivery?.state === 'pending' || m.delivery?.state === 'claimed';

/** His words the task has not answered yet, oldest first. Pure. */
export function wordsNotAnswered(t: OrgThread, justSent: readonly OrgThreadMessage[] = []): OrgThreadMessage[] {
  const said = summaryAt(t);
  const waiting = new Set(cardView(t).waiting.flatMap((x) => x.messages.map((m) => m.id)));
  const sent = justSent.filter((x) => !t.messages.some((m) => m.id === x.id));
  const filed = [...t.messages, ...sent];
  // A message listed twice is drawn once, as its later copy.
  const last = new Map(t.messages.map((m, i) => [m.id, i]));
  const once = (m: OrgThreadMessage, i: number): boolean => last.get(m.id) === i && !guessFiled(m, filed);
  const out = t.messages.filter((m, i) => once(m, i) && (onItsWay(m) || (waiting.has(m.id) && (!said || m.at > said))));
  out.push(...sent);
  const settled = new Set(out.filter((m) => !onItsWay(m)).slice(-SETTLED_MAX));
  return out.filter((m) => onItsWay(m) || settled.has(m));
}

/** What became of his reply on its way to `owner` (its stored `delivery`), as the card below says it; a chat card's Reply says it the same (deliveryNote). Pure. */
function note(m: OrgThreadMessage, owner: string): string {
  const d = m.delivery;
  // An agent's reply for him is never shown as his own words.
  const sent = d?.by && d.by !== 'human' ? 'Sent for you by another task' : 'Sent';
  switch (d?.state) {
    case 'delivered': return `${sent}: ${owner} has read it.`;
    case 'dropped': return d.wasRead ? `Taken back. ${owner} had read it, and was told.` : d.withdrawn ? `Taken back before ${owner} read it.` : `Not delivered: this thread settled before ${owner} read it.`;
    case 'pending':
    case 'claimed': return `${sent}: ${owner} has not read it yet.`;
    default: return `${sent} to ${owner}.`;
  }
}

export { note as deliveryNote };

/** The pictures that went with his words, as thumbnails (the server serves its own images folder). */
function SentPictures({ paths }: { paths: readonly string[] }) {
  return (
    <div className="org-thread-sent-pictures" data-testid="org-thread-popped-sent-pictures">
      {paths.map((p) => {
        const name = p.split('/').pop() ?? p;
        // A path outside the images folder (a session's own file) has no copy here: it hides.
        return <img key={p} src={`/api/images/${encodeURIComponent(name)}`} alt="Picture you sent" loading="lazy" onError={(e) => { e.currentTarget.style.display = 'none'; }} />;
      })}
    </div>
  );
}

const NOWHERE = () => false;

/** What the card just sent, `sending` until the server has it. */
export type SentMessage = OrgThreadMessage & { sending?: true };

/** `said`: the card draws that message of his in its place, so its words stand there alone; what it never says is that one did not reach the task (2026-12-26: a sentence from the foot, dropped, and the card said nothing). */
export function ThreadSentWords({ t, owner, justSent, said = NOWHERE }: { t: OrgThread; owner: string; justSent?: readonly SentMessage[]; said?: (m: OrgThreadMessage) => boolean }) {
  const elsewhere = t.messages.filter((m) => said(m) && m.delivery?.state !== 'dropped');
  const words = wordsNotAnswered(elsewhere.length ? { ...t, messages: t.messages.filter((m) => !elsewhere.includes(m)) } : t, justSent);
  if (!words.length) return null;
  return (<>
    {words.map((m) => (
      <div key={m.id} className="org-thread-sent" data-testid="org-thread-popped-sent" data-message-id={m.id} data-delivery={m.delivery?.state ?? 'none'} data-by={m.delivery?.by && m.delivery.by !== 'human' ? 'agent' : 'him'}>
        {m.text && !said(m) && <p className="org-thread-sent-words" data-testid="org-thread-popped-sent-words">{hisWords(m, t)}</p>}
        {!!m.images?.length && !said(m) && <SentPictures paths={m.images} />}
        <p className="org-thread-stand-in-note" data-testid="org-thread-unread-by-task">{(m as SentMessage).sending ? SENDING_WORD : note(m, owner)}</p>
      </div>
    ))}
  </>);
}
