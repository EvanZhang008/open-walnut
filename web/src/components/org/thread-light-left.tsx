/**
 * Words he began in a Request before each answer had a Reply of its own (threads_light_card), or on a card merged into this one:
 * each in a field of its own at the Request's end, till they go. Nothing he wrote is out of sight for the card's new look.
 */
import { useRef, useSyncExternalStore } from 'react';
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import { onDraftKeys } from '@/utils/drafts';
import { boxReplyDraftKey, draftIn, repliesIn } from './thread-box-draft';
import { boxReplyRef } from './box-reply-ref';
import { useUnopened } from './long-answer';
import { MoreReply, type BoxReplyTo } from './thread-box-reply';
import type { CardBox } from './thread-card-boxes-model';

type Box = CardBox<OrgThreadMessage>;

/** `mine`: the drafts the answers of the Request draw themselves. `over`: useBoxReply. */
export function LeftReplies({ t, run, to, mine, over }: { t: OrgThread; run: readonly Box[]; to: BoxReplyTo | null; mine: readonly string[]; over: () => readonly string[] }) {
  const now = () => repliesIn(t, run).filter((k) => !mine.includes(k));
  useSyncExternalStore(onDraftKeys, () => now().join('\n'));
  // One he sent or emptied keeps its place while the card is drawn: his caret may be in it.
  const drawn = useRef<string[]>([]), boxOf = (k: string): Box | undefined => run.find((b) => boxReplyDraftKey(t.id, b.key) === k) ?? draftIn(t, run, k)?.box;
  drawn.current = [...drawn.current, ...now().filter((k) => !drawn.current.includes(k))].filter((k) => !mine.includes(k));
  const unopened = useUnopened();
  // They name the message over them: one he has not opened is not read by words he began elsewhere (`upTo` null: he had none of it before him).
  const send: BoxReplyTo['send'] | undefined = to?.send && ((b, ...words) => to.send(unopened.has(boxReplyRef(t, b)?.reply ?? '') ? { ...b, upTo: null } as Box : b, ...words));
  return to && drawn.current.map((k) => <MoreReply key={k} t={t} b={boxOf(k) ?? run[run.length - 1]!} to={{ ...to, send: send! }} run={run} draft={k} over={over} />);
}
