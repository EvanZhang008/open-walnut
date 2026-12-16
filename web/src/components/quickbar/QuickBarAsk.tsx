/**
 * The quick bar's Ask mode (quickbar-modes.ts): a quick question answered in the bar by one fast
 * model call (POST /api/v1/quick/ask: no task, no session), asked again to go on with the same
 * conversation, or made a task, a normal Ask Walnut chat that carries the exchange on.
 */
import { useEffect, useRef, useState, type UIEvent } from 'react';
import { quickAsk, startAskTask } from '@/api/quick';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { AgentText } from '@/components/common/AgentText';
import { stripTurnMarker } from '@/utils/turn-end-marker';
import { useExperimental } from '@/hooks/useExperimental';
import { endGapOf, sendGoesToEnd, SEND_NEAR_PX } from '@/utils/send-keeps-place';
import { EmptyState } from '@/components/common/EmptyState';

/** What one quick question or the chat a task starts with may hold (MAX_TEXT_CHARS, quick-input-v1.ts). */
const ASK_MAX_CHARS = 20_000;

export interface AskTurn { question: string; answer: string; failed?: string; done: boolean }

export function useQuickAsk() {
  const [turns, setTurns] = useState<AskTurn[]>([]);
  const conversation = useRef<string | null>(null);
  const abort = useRef<AbortController | null>(null);

  const ask = useLeanCallback((question: string) => {
    abort.current?.abort();
    const ctl = new AbortController();
    abort.current = ctl;
    // The server keeps a conversation by the key the asker names (src/core/ai/ai-run.ts echoes it
    // back, never makes one): the bar names it on the first question, the next ones go on with it.
    // (Not crypto.randomUUID: a page served over plain http off this machine has none.)
    conversation.current ??= `quickbar-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    // A question asked before the last answer came stops waiting for it.
    setTurns((all) => [...all.map((t) => (t.done ? t : { ...t, done: true, failed: t.answer ? undefined : 'Stopped: asked again.' })), { question, answer: '', done: false }]);
    const update = (fn: (t: AskTurn) => AskTurn) => setTurns((all) => all.map((t, i) => (i === all.length - 1 ? fn(t) : t)));
    void quickAsk(question.slice(0, ASK_MAX_CHARS), conversation.current, (line) => {
      if (line.type === 'text') update((t) => ({ ...t, answer: t.answer + line.delta }));
      else if (line.type === 'result') {
        if (line.conversation) conversation.current = line.conversation;
        update((t) => ({ ...t, answer: line.text || t.answer, done: true }));
      } else update((t) => ({ ...t, failed: line.message, done: true }));
    }, ctl.signal).finally(() => { if (!ctl.signal.aborted) update((t) => ({ ...t, done: true })); });
  }, []);

  const reset = useLeanCallback(() => {
    abort.current?.abort();
    conversation.current = null;
    setTurns([]);
  }, []);

  useEffect(() => () => abort.current?.abort(), []);
  return { turns, ask, reset };
}

/** The exchange as one message, for the chat a task starts with. */
export function askTranscript(turns: readonly AskTurn[]): string {
  const lines = turns.flatMap((t) => [`Q: ${t.question}`, t.answer ? `A: ${t.answer.trim()}` : '']).filter(Boolean);
  const tail = '\n\n(From a quick question in the quick bar: carry it on from here.)';
  // The newest exchange matters most: a long one keeps its end.
  const body = lines.join('\n\n');
  return (body.length + tail.length > ASK_MAX_CHARS ? `\u2026${body.slice(body.length - (ASK_MAX_CHARS - tail.length - 1))}` : body) + tail;
}

export function QuickBarAsk({ turns, onTask }: { turns: readonly AskTurn[]; onTask: (taskId: string) => void }) {
  const [making, setMaking] = useState<'idle' | 'making' | string>('idle');
  const listHidden = useExperimental('threads_list_hidden');
  const endRef = useRef<HTMLDivElement | null>(null);
  // Experiment chat_send_keeps_place: a question sent while he reads an earlier answer leaves the
  // answers where he reads (send-keeps-place.ts). How far they were from their end when last scrolled.
  const sendKeepsPlaceOn = useExperimental('chat_send_keeps_place');
  // Read when the answers change, never a reason to move by itself (the switch turned over).
  const keepsPlace = useRef(sendKeepsPlaceOn);
  keepsPlace.current = sendKeepsPlaceOn;
  const gapSeen = useRef(0);
  const topSeen = useRef(0);
  // Only he leaves the end, by moving up: an answer growing under a write of ours is not that.
  const onScroll = useLeanCallback((e: UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    const gap = endGapOf(el);
    if (gap <= SEND_NEAR_PX || el.scrollTop < topSeen.current) gapSeen.current = gap;
    topSeen.current = el.scrollTop;
  }, []);
  useEffect(() => {
    // No answers: their box is gone, and the next ones start at their end.
    if (turns.length === 0) { gapSeen.current = 0; topSeen.current = 0; }
    if (sendGoesToEnd({ keepsPlace: keepsPlace.current, following: false, gapPx: gapSeen.current })) endRef.current?.scrollIntoView({ block: 'nearest' });
  }, [turns]);

  const makeTask = useLeanCallback(() => {
    setMaking('making');
    startAskTask(askTranscript(turns)).then((taskId) => { setMaking('idle'); onTask(taskId); })
      .catch((err: unknown) => setMaking(err instanceof Error ? err.message : 'Not started.'));
  }, [turns, onTask]);

  if (turns.length === 0) {
    return (
      <div className="qb-ask">
        <EmptyState size="row" testId="qb-ask-empty" title="No question asked yet" hint="A quick answer shows here, with no task made. Ask again to go on." />
      </div>
    );
  }
  const last = turns[turns.length - 1];
  return (
    <div className="qb-ask" data-testid="qb-ask" onScroll={onScroll}>
      <div className="qb-ask-turns">
        {turns.map((t, i) => (
          <div key={i} className="qb-ask-turn">
            <div className="qb-ask-q">{t.question}</div>
            {t.failed
              ? <div className="qb-ask-a qb-ask-failed" role="status">{t.failed}</div>
              : t.answer ? <AgentText text={stripTurnMarker(t.answer, !t.done, listHidden)} className="qb-ask-a" unknownSource compact /> : <div className="qb-ask-a">{t.done ? '' : 'Thinking…'}</div>}
          </div>
        ))}
        <div ref={endRef} />
      </div>
      {last.done && (
        <div className="qb-ask-actions">
          <button aria-busy={making === 'making' ? true : undefined} type="button" className="btn btn-sm" onClick={makeTask} disabled={making === 'making'} data-testid="qb-ask-task">
            {making === 'making' ? 'Making a task…' : 'Make it a task'}
          </button>
          {making !== 'idle' && making !== 'making' && <span className="qb-ask-failed" role="status">{making}</span>}
        </div>
      )}
    </div>
  );
}
