/**
 * Words of his that were sent, waited, and were taken back where no box of this page had sent them (tried again from the Card view's
 * foot, or sent by a page that ended): they go back into the field of the question they answer, else into the thread's own.
 */
import type { KeptWrite } from '@/api/kept-writes';
import type { OrgThread } from '@/api/org-threads';
import { shownDraft, writeDraft } from '@/utils/drafts';
import { decisionOf } from './card-field-target';
import { askedNow } from './kept-question';
import { cardDraftKey, decisionDraftKey } from './thread-box-draft';

/** The words one kept write carries. */
export const wordsIn = (w: Pick<KeptWrite, 'body'>): string => { const b = w.body ?? {}, x = b.text ?? b.freeText ?? b.message; return typeof x === 'string' ? x : ''; };

/** True: `w`'s words stand in a field of its thread (`t`, where this page has it). False: it is not words alone (a pick, a picture, a voice not heard), or they could not be kept there: whoever has it keeps it. */
export function wordsToField(w: KeptWrite, t: OrgThread | undefined): boolean {
  const words = wordsIn(w).trim(), b = w.body ?? {};
  if (!w.thread || w.voice || !words || w.pictures?.length || b.imageRefs || b.threadPick !== undefined) return false;
  const ask = b.threadAsk ?? b.ask_id, of = ask !== undefined && t ? askedNow(t, true).find((x) => x.askId === ask) : undefined;
  const key = of ? decisionDraftKey(w.thread, decisionOf(of)) : cardDraftKey(w.thread), all = [shownDraft(key).trim(), words].filter(Boolean).join('\n');
  writeDraft(key, all);
  return shownDraft(key).trim() === all;
}
