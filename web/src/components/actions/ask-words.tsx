/**
 * The words he writes in a task's ask (ActionNeeded.tsx) belong to the question he writes them for, as on a thread's card, and are kept
 * by the same record (org/thread-box-draft.ts keepAsked, goneWords): a task is the place, its ask's id names the question.
 *
 * - Once the task asks that question no more, they stand under the card in a field of their own, which says what they were written for,
 *   with his caret in it if he was in that field (WordsLeft). They go by his press alone, and name that question, so they answer no other.
 * - Letters an input method still composes, and a recording, would end with their field: the card stays on its question till they are
 *   written (useHeldAsk).
 * - Another ask that comes beside his leaves the page where he writes.
 */
import { useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore, type RefObject } from 'react';
import type { Task } from '@open-walnut/core';
import type { ActionItem } from '@open-walnut/user-status';
import type { ImageAttachment } from '@/api/chat';
import type { OrgThread } from '@/api/org-threads';
import { ReplyComposer } from '@/components/chat/ReplyComposer';
import { FieldNote } from '@/components/org/thread-sending';
import { questionOf } from './ask-pages';
import { AskedContext, useDecisionField } from '@/components/org/card-field-slot';
import { LOOK_MS, writesIn } from '@/components/org/answer-held';
import { WENT_LINE, decisionOf, writtenForLine, type OpenDecision } from '@/components/org/card-field-target';
import { answerMessage } from '@/components/org/org-ask-form';
import { asAsked } from '@/components/org/kept-question';
import { askedDrafts, begunFor, draftOfAsked, goneWords, keepAsked } from '@/components/org/thread-box-draft';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { useSessionSend } from '@/hooks/useSessionSend';
import { composesIn } from '@/utils/composer-caret-keep';
import { draftHolds, onDraftKeys } from '@/utils/drafts';
import { log } from '@/utils/log';
import { resolveTaskSessionId } from '@/utils/session-status';

/** Where the words for a task's asks are kept: no thread has such an id. */
const placeOf = (taskId: string): string => `task-${taskId}`;
const askedBy = (i: ActionItem): OpenDecision => ({ id: questionOf(i), ask: i.summary, question: i.summary });
/** What an item's field is told it answers (org/card-field-slot.ts AskedContext). */
export const useAskedOf = (taskId: string, i: ActionItem | undefined) => {
  const id = i && questionOf(i), words = i?.summary ?? '';
  return useMemo(() => (id === undefined ? null : { id: placeOf(taskId), asked: { id, ask: words, question: words }, named: true as const }), [taskId, id, words]);
};

/** The words he writes for the task's ask on the card of the thread that holds it (ThreadAskCard.tsx, a task with no Threads) are this task's too: kept by the same record, they are found here once it asks something else. */
export function useThreadAskWords(taskId: string, held: { t: OrgThread; it: ActionItem } | null): void {
  const at = held && JSON.stringify([held.t.id, decisionOf(asAsked(held.t)), askedBy(held.it)]);
  useEffect(() => {
    if (!at) return undefined;
    const [thread, its, asked] = JSON.parse(at) as [string, OpenDecision, OpenDecision];
    let draft = draftOfAsked(thread, its);
    const keep = () => { draft = draftOfAsked(thread, its) ?? draft; if (draft) keepAsked(placeOf(taskId), asked, draft, true); };
    keep();
    return onDraftKeys(keep);
  }, [taskId, at]);
}

/** The fields of the card in `root` that take words. */
const fieldsOf = (root: Element | null): HTMLTextAreaElement[] => [...(root?.querySelectorAll<HTMLTextAreaElement>('.ask-card .org-answer-words textarea[data-draft-key]') ?? [])];
const records = (f: HTMLTextAreaElement): boolean => !!f.closest('.org-answer-words')?.querySelector('[data-at-work]');

/**
 * The ask this block draws: `next`, the page as it is, or the one drawn before, which he writes in. `stepped`: `next` is the page he,
 * or another place of this task, chose. `stay` makes the page he writes on the chosen one. Read off the page as drawn last.
 */
export function useHeldAsk(holder: RefObject<HTMLElement | null>, pages: readonly ActionItem[], next: ActionItem | undefined, { answered, stepped, stay }: {
  answered: (id: string) => boolean; stepped: boolean; stay: (id: string) => void;
}): ActionItem | undefined {
  const drawn = useRef<ActionItem | undefined>(undefined), [, look] = useReducer((n: number) => n + 1, 0);
  const was = drawn.current, moves = !!was && !!next && !stepped && !answered(was.id) && questionOf(was) !== questionOf(next);
  const there = moves ? pages.find((p) => questionOf(p) === questionOf(was)) : undefined;
  const beside = there && !answered(there.id) && fieldsOf(holder.current).some(writesIn) ? there : undefined;
  // Its question is over, and it stands for the letters or the recording on their way into it.
  const over = moves && !there && fieldsOf(holder.current).some((f) => composesIn(f) || records(f));
  const item = beside ?? (over ? was : next);
  useLayoutEffect(() => { drawn.current = item; if (beside) stay(beside.id); });
  useEffect(() => {
    if (!over) return undefined;
    const soon = () => { setTimeout(look, 0); }, id = setInterval(look, LOOK_MS);
    document.addEventListener('compositionend', soon, true);
    return () => { clearInterval(id); document.removeEventListener('compositionend', soon, true); };
  }, [over]);
  // Its words name the question they are for, or they would be read as his answer to the one the task asks now (sessions/hold-box.ts).
  const named = useMemo(() => (over && was && !was.hold ? { ...was, hold: questionOf(was) } : undefined), [over, was]);
  return named ?? item;
}

interface Left { draft: string; /** The question, where the card that asked it was drawn here. */ of?: OpenDecision; /** His caret was in its field as the question went. */ caret?: true }

/** The words he wrote here for questions the task asks no more: each keeps its place for as long as this block is drawn, sent or emptied too, till its question is asked again. */
export function useWordsLeft(holder: RefObject<HTMLElement | null>, taskId: string, all: readonly ActionItem[], item: ActionItem | undefined): { left: readonly Left[]; drop: (draft: string) => void } {
  const place = placeOf(taskId), drawn = useRef<{ of?: OpenDecision; left: readonly Left[] }>({ left: [] });
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const shown = item && askedBy(item), asked = [...all, ...(item ? [item] : [])].map(askedBy);
  useSyncExternalStore(onDraftKeys, () => goneWords(place, asked).join('\n'));
  const open = askedDrafts(place, asked), now = drawn.current;
  // The card turns to another question in this draw: what its fields hold counts before it is saved, and a field with his caret though it is empty,
  // or his next key would go nowhere, or press a choice of the new question.
  const was = now.of, going: Left[] = was && was.id !== shown?.id && !asked.some((a) => a.id === was.id)
    ? fieldsOf(holder.current).filter((f) => f.value.trim() || f === document.activeElement).map((f) => ({ draft: f.dataset.draftKey!, of: was, ...(f === document.activeElement ? { caret: true as const } : {}) })) : [];
  const left = [...now.left.filter((l) => !open.has(l.draft) && !asked.some((a) => a.id === l.of?.id)), ...[...going, ...goneWords(place, asked).map((draft): Left => ({ draft }))]].filter((l, i, each) => each.findIndex((x) => x.draft === l.draft) === i);
  // The caret is given once: a field drawn anew later takes it from nobody.
  useLayoutEffect(() => { drawn.current = { ...(shown ? { of: shown } : {}), left: left.map(({ caret: _once, ...l }) => l) }; });
  const drop = useLeanCallback((draft: string) => { drawn.current = { ...drawn.current, left: drawn.current.left.filter((l) => l.draft !== draft) }; redraw(); }, []);
  return { left, drop };
}

/** One field of words left over, and where they go. */
function LeftField({ task, sessionId, at, onEmpty }: { task: Task; sessionId: string | null; at: Left; onEmpty: () => void }) {
  const { send } = useSessionSend(sessionId);
  // As it was when this field was drawn: what it says stays once the words went.
  const [{ draft, of, caret }] = useState(() => ({ ...at, of: at.of ?? begunFor(at.draft) }));
  const [said, setSaid] = useState<{ sent?: true; failed?: string }>({}), [holds, setHolds] = useState(() => draftHolds(draft));
  const root = useRef<HTMLDivElement>(null), onWay = useRef(0);
  useLayoutEffect(() => {
    const el = root.current, field = el?.querySelector('textarea');
    if (!el || !field) return undefined;
    if (caret && document.activeElement === document.body) field.focus({ preventScroll: true });
    // While he writes in it, it is whole in the room the block has, with its line: the card over it is drawn first, and its words wrap.
    const inSight = () => { if (document.activeElement === field) el.scrollIntoView({ block: 'nearest' }); };
    inSight();
    const sizes = new ResizeObserver(inSight);
    for (const x of [el, el.closest('.action-needed')]) if (x) sizes.observe(x);
    return () => sizes.disconnect();
  }, [caret]);
  const go = async (text: string, images?: ImageAttachment[]): Promise<boolean> => {
    const fail = (failed: string) => { setSaid({ failed }); return false; };
    if (!sessionId) return fail('It has no session to send to. Open it to start one.');
    if (!text.trim()) return fail('Add a few words to go with the picture.');
    setSaid({});
    onWay.current++;
    const ok = await send(sessionId, of ? answerMessage(undefined, of.question, { words: text }) : text, images, of ? { threadPress: { ask: of.id } } : undefined).catch(() => false).finally(() => { onWay.current--; });
    log.info('action-needed', 'words for a question no longer asked sent', { taskId: task.id, sessionId, ok, images: images?.length ?? 0 });
    if (!ok) return fail('Not sent. Try again.');
    setSaid({ sent: true });
    return true;
  };
  const asked = useMemo(() => (of ? { id: placeOf(task.id), asked: of, named: true as const } : null), [task.id, of]);
  return (
    <AskedContext.Provider value={asked}>
      <div ref={root} className="ask-words-left-one" onBlur={(e) => { if (!said.sent && !onWay.current && !draftHolds(draft) && !e.target.closest('textarea')?.value && !root.current?.contains(e.relatedTarget as Node | null)) onEmpty(); }}>
        <KeptBeside draft={draft} />
        <ReplyComposer placeholder={'Reply\u2026'} draftKey={draft} onSend={go} sessionId={sessionId} taskId={task.id} onValueChange={(v) => { setHolds(!!v.trim()); if (v.trim() && said.sent) setSaid({}); }} />
        <FieldNote failure={said.failed ?? null} note={said.sent ? { text: WENT_LINE } : { text: writtenForLine(of?.question), ...(holds ? {} : { hidden: true }) }} />
      </div>
    </AskedContext.Provider>
  );
}
/** The record that finds the words again after a reload, as the question's own field keeps it. */
function KeptBeside({ draft }: { draft: string }) { useDecisionField(draft); return null; }

/** Under the card of what the task asks now. `sessionId`: the chat it stands above; on a row, the task's own. */
export function WordsLeft({ task, sessionId, left, drop }: { task: Task; sessionId: string | undefined; left: readonly Left[]; drop: (draft: string) => void }) {
  if (!left.length) return null;
  return <div className="ask-words-left" data-testid="ask-words-left">{left.map((l) => <LeftField key={l.draft} task={task} sessionId={sessionId ?? resolveTaskSessionId(task)} at={l} onEmpty={() => drop(l.draft)} />)}</div>;
}
