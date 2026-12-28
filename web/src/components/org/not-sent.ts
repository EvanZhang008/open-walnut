/**
 * Words of his a thread card could not send (threads_light_card; the page the user picked, 2026-12-27): said on their field, and
 * counted by the bar over the list ("1 not sent"), until he sends them or drops them. The words themselves are the field's draft
 * (a send that did not go puts them back there); that they did not go is kept beside it, so a reload says it too (2026-12-28: it was
 * gone while the words stood there as if never sent). One record per draft: `<draft>:failed`.
 */
import { useSyncExternalStore } from 'react';
import { clearDraft, draftHolds, draftKey, draftKeysWith, onDraftKeys, readDraftJson, writeDraftJson } from '@/utils/drafts';

/** Beside a draft, as `:seen` is (thread-box-draft.ts BESIDE). */
export const NOT_SENT = 'failed';
const beside = (draft: string): string => `${draft}:${NOT_SENT}`;
/** Where a thread's fields keep their words, and a held ask's (thread-box-draft.ts askReplyDraftKey). */
const FIELDS = [draftKey('thread-follow', ''), draftKey('ask-reply', '')];

export interface NotSent { draft: string; thread: string; why: string }

/** The record of `draft`, whatever its field holds at this moment: his words come back to it just after. */
function recordOf(draft: string): NotSent | null {
  const v = readDraftJson<Partial<NotSent> | null>(beside(draft));
  return v && typeof v.thread === 'string' && typeof v.why === 'string' ? { draft, thread: v.thread, why: v.why } : null;
}
/** The words of `draft`, for `thread`, did not go. False: this browser keeps nothing, so the field says it by itself. */
export function sayNotSent(draft: string, thread: string, why: string): boolean {
  writeDraftJson(beside(draft), { thread, why });
  return !!recordOf(draft);
}
/** They are on their way again, or he dropped them. */
export const forgetNotSent = (draft: string): void => { if (recordOf(draft)) clearDraft(beside(draft)); };
/** His words go to another field: that they did not go, with them. */
export function moveNotSent(from: string, to: string): void {
  const was = recordOf(from);
  forgetNotSent(to);
  if (was) writeDraftJson(beside(to), { thread: was.thread, why: was.why });
  forgetNotSent(from);
}

/** All of them whose words still wait. A chat card's own field is no part of a list. */
export const allNotSent = (): NotSent[] => FIELDS.flatMap((of) => draftKeysWith(of)).filter((k) => k.endsWith(`:${NOT_SENT}`)).flatMap((k) => { const r = recordOf(k.slice(0, -NOT_SENT.length - 1)); return r && !r.draft.startsWith(`${FIELDS[0]}${r.thread}:chat:`) && draftHolds(r.draft) ? [r] : []; });

/** Why the words of `draft` did not go, or null. `on`: the card is drawn lighter. */
export const useNotSent = (draft: string, on: boolean): string | null => useSyncExternalStore(onDraftKeys, () => (on ? recordOf(draft)?.why ?? null : null), () => null);

/** Those of the threads `of` says are in the list, by their drafts; the same array while they are the same. */
export function useNotSentIn(of: (thread: string) => boolean): readonly NotSent[] {
  const said = useSyncExternalStore(onDraftKeys, () => JSON.stringify(allNotSent().filter((r) => of(r.thread))), () => '[]');
  return JSON.parse(said) as NotSent[];
}

/** A plain refusal is two words beside its keys; one that has a reason says it. Pure. */
export const notSentWords = (why: string): string => (/^Not sent[.:]? (Your words|Try again)/.test(why) ? 'Not sent' : why);
