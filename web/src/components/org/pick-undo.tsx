/**
 * Undo of the option he picked, on the lighter card (threads_light_card): in the seat the decision's Acknowledge has, for as long as another
 * option could be pressed (pick-change.ts). It takes the choice back (src/core/org/thread-pick-back.ts): the question waits on him
 * again, and words and pictures he sent with the pick are in its field again. Where the agent wrote meanwhile his pick stands, and it says so.
 */
import { createContext, useContext, useLayoutEffect, useRef, useState } from 'react';
import type { OrgThread, SentWithPick } from '@/api/org-threads';
import { keptAttachmentsKey, parseSavedAttachments, type ComposerAttachment } from '@/components/common/composer-attachments';
import { draftSentBack, shownDraft } from '@/utils/drafts';
import type { ThreadReply } from '../../../../src/core/org/thread-requests';
import { decisionOf } from './card-field-target';
import { besidePick } from './decision-answer';
import { DecisionAckPlace, DecisionSeat } from './decision-ack-key';
import { askedAs } from './kept-question';
import { useLightCard } from './light-card';
import { decisionDraftKey } from './thread-box-draft';

export const PICK_STANDS = 'Not undone: the agent has answered your choice already.';
export const PICK_NOT_UNDONE = 'Not undone. Try again.';

/** Takes his pick on the decision `askId` back. `draft`: the field of that question, where the place knows it. What to say when it did not go; null: it went. */
export type Unpick = (askId: string, draft?: string) => Promise<string | null>;
/** The card's own way to take a pick back, beside ChangePickContext. None: this card sends nothing. */
export const UnpickContext = createContext<Unpick | null>(null);

/** `askId`: the decision he picked on, while his pick can be taken back; undefined: none. */
export function PickUndo({ askId, draft }: { askId: string | undefined; draft?: string }) {
  const place = useContext(DecisionAckPlace), unpick = useContext(UnpickContext), light = useLightCard(), can = light && !!unpick && !!askId;
  const [why, setWhy] = useState<string | null>(null), out = useRef(false);
  const press = async () => {
    if (!unpick || !askId || out.current) return;
    out.current = true;
    setWhy(null);
    setWhy(await unpick(askId, draft).catch(() => PICK_NOT_UNDONE));
    out.current = false;
  };
  const latest = useRef(press);
  latest.current = press;
  useLayoutEffect(() => {
    if (!place || !can) return;
    place({ undo: () => void latest.current() });
    return () => place(null);
  }, [place, can]);
  return <>
    {can && !place && <div className="org-answer-ack"><DecisionSeat seat={{ undo: () => void press() }} /></div>}
    {light && why && <div className="org-answer-error" role="alert" data-testid="org-thread-pick-stands">{why}</div>}
  </>;
}

/** The field of the question `askId` of `t`, by the key that question keeps his words under. Pure. */
export function fieldOfAsk(t: OrgThread, askId: string): string | undefined {
  if (t.askId === askId || t.heldAsk?.id === askId) return decisionDraftKey(t.id, decisionOf(t));
  for (const m of t.messages) {
    const r = (m as { replies?: ThreadReply[] }).replies?.find((x) => x.kind === 'ask' && x.askId === askId && !x.acted);
    if (r) return decisionDraftKey(t.id, decisionOf(askedAs(t, r, m.id)));
  }
  return undefined;
}

const PICTURES: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };
/** A picture of his stored on the server, as a field keeps one beside its words. Pure. */
function keptPicture(path: string): ComposerAttachment {
  const name = path.split('/').pop()!, mediaType = PICTURES[name.split('.').pop()!.toLowerCase()] ?? 'image/png', url = `/api/images/${encodeURIComponent(name)}`;
  return { id: `back-${name}`, kind: 'image', name, size: 0, mediaType, status: 'done', sent: 0, image: { data: '', mediaType, name, url } };
}

/** What he sent with a pick he took back, in the field `draft` again: before what that holds, and never twice. */
export function wordsBackWith(sent: readonly SentWithPick[], draft: string): void {
  const words = sent.map((s) => besidePick(s.text, s.pick)).filter((w, i) => w.trim() && w.trim() !== sent[i]!.pick.trim()).join('\n\n'), pictures = sent.flatMap((s) => s.images ?? []).map(keptPicture);
  if (!words && !pictures.length) return;
  const key = keptAttachmentsKey(draft)!;
  if (pictures.length) try {
    const had = parseSavedAttachments(localStorage.getItem(key));
    localStorage.setItem(key, JSON.stringify([...pictures.filter((p) => !had.some((x) => x.id === p.id)), ...had]));
  } catch { /* storage off: his words come back all the same */ }
  draftSentBack(draft, words, Date.now(), undefined, shownDraft(draft));
}
