/**
 * The card above a chat draws one question, and stays on the one he answers. Another question the agent puts meanwhile, on
 * the same thread, took its place: the options and the field he was writing in went from under him (2026-12-31). While that
 * question still waits on him, and its field has his caret, words he has not sent or a dictation, the thread's row stays as it
 * was drawn; the bar says that another one waits (TopThread.tsx). It lets go once he answered, once he emptied the field and
 * left it, or as he steps on with the bar's keys. A question that is over (the agent named the one that takes its place) holds
 * nothing: his words stand under the new one, his caret with them (thread-box-reply.tsx WordsAtEnd).
 * The Threads page needs none of it: its cards draw every question that waits, each with its own field.
 */
import { useEffect, useLayoutEffect, useMemo, useReducer, useRef } from 'react';
import type { OrgThread } from '@/api/org-threads';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { draftHolds } from '@/utils/drafts';
import { decisionOf } from './card-field-target';
import { asAsked, besideBox } from './kept-question';
import { askedDrafts } from './thread-box-draft';
import type { OrgThreadsState } from './org-threads-state';

/** How often a held row is asked whether he still answers it. */
export const LOOK_MS = 500;

/** `now` asks another question first, and the one `was` asks still waits beside it. Pure. */
export function asksOther(was: OrgThread, now: OrgThread): boolean {
  const his = asAsked(was);
  return !!his.askId && asAsked(now).askId !== his.askId && besideBox(now, true).some(({ r }) => r.askId === his.askId);
}

/** `rows`, each one he answers (`answers`, asked of the row as last drawn) as it was drawn while its question waits beside another. `rows` itself with none. Pure. */
export function answerRows(rows: OrgThread[] | null, drawn: readonly OrgThread[] | null, answers: (was: OrgThread) => boolean): OrgThread[] | null {
  if (!rows || !drawn) return rows;
  let held = false;
  const out = rows.map((t) => {
    const was = drawn.find((d) => d.id === t.id && d.owner?.task_id === t.owner?.task_id);
    if (!was || was === t || !asksOther(was, t) || !answers(was)) return t;
    held = true;
    return was;
  });
  return held ? out : rows;
}

/** Words of his stand in the field `f`, or his caret or a dictation is in it. */
export const writesIn = (f: HTMLTextAreaElement): boolean => !!f.value.trim() || f === document.activeElement || !!f.closest('.wn-input, .chat-input-box')?.querySelector('[data-at-work]');

/** He answers what `t` asks: words he has not sent wait in its field, or his caret or a dictation is in it. */
function answersNow(t: OrgThread): boolean {
  const keys = askedDrafts(t.id, [decisionOf(asAsked(t))]);
  if ([...keys].some(draftHolds)) return true;
  return [...document.querySelectorAll<HTMLTextAreaElement>('textarea[data-draft-key]')].some((f) => keys.has(f.dataset.draftKey!) && writesIn(f));
}

/** `state` with the row he answers held (above). `live`: such a row as the server has it now, by its thread. `stepOn`: he goes on to what waits. */
export function useAnswerHeld(state: OrgThreadsState): { state: OrgThreadsState; live: (id: string) => OrgThread | undefined; stepOn: () => void } {
  const rows = state.threads, drawn = useRef<readonly OrgThread[] | null>(null), on = useRef(false);
  const [looks, look] = useReducer((n: number) => n + 1, 0);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `looks`: he may be through with it, with no new row
  const out = useMemo(() => answerRows(rows, drawn.current, (was) => !on.current && answersNow(was)), [rows, looks]);
  useLayoutEffect(() => { drawn.current = out; on.current = false; }, [out, looks]);
  const holds = out !== rows;
  useEffect(() => {
    if (!holds) return;
    const id = setInterval(look, LOOK_MS);
    return () => clearInterval(id);
  }, [holds]);
  const stepOn = useLeanCallback(() => { on.current = true; look(); }, []);
  const live = useLeanCallback((id: string) => (out === rows ? undefined : rows?.find((t) => t.id === id && !out?.includes(t))), [out, rows]);
  return { state: useMemo(() => (out === rows ? state : { ...state, threads: out }), [state, out, rows]), live, stepOn };
}
