/**
 * The foot of the Card view (OneCardView.tsx): what he did last and the way back to it, and each message
 * of his whose voice could not be made words, with its recording. It has its room from the start, so what
 * comes in it moves nothing.
 */
import { useEffect, useReducer, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react';
import { useSecondNow } from '@/utils/working-clock';
import { approvalBox, choseWordOf, DECISION_BOX, undoOf, type AckStays } from './ack-stay';
import { useAckStaysOf } from './ack-stay-store';
import { decisionWaits, onAckWaits, useDecisionWaits } from './ack-grace';
import type { Shown } from './one-card-things';
import { ACK_WORD, SNOOZED_WORD } from './stay-words';
import { dropUnheard, heldUntil, keptWrites, onKeptChange, retryUnheard, unheardWrites, type KeptWrite } from '@/api/kept-writes';
import { clipOf, type KeptVoice } from '@/voice/kept-voice';
import type { OrgThread } from '@/api/org-threads';
import { discardDraft, draftKey, draftKeysWith, onDraftKeys, shownDraft } from '@/utils/drafts';
import { cardDraftKey } from './thread-box-draft';

/** What he did last here. */
export interface Did { /** The thing as he left it, for the way back to it. */ was: Shown; /** One row each: the thing's id, and for a part of it that part. */ key: string; id: string; /** A part of it, the rest still waited. */ part?: true; thread: string; name: string; ack: string | undefined; /** What it said as he did it: the list lets go of that after a minute. */ word: string; /** What it said he chose before that: said again once he takes it back. */ had?: string; /** When (ms). */ at: number; /** He wrote; else he pressed. */ sent?: true; /** The press that waits before it goes (kept-writes.ts claimHold). */ hold?: string; /** It did not go, and is in the line again. */ failed?: true }

/** What a press of his here says. */
export const didWord = (m: AckStays, d: Omit<Did, 'word'>): string => choseWordOf(m, d.thread, d.ack) ?? choseWordOf(m, d.thread) ?? (m.stays.get(d.thread)?.snoozed ? SNOOZED_WORD : undoOf(m, d.thread, d.ack, true) ? ACK_WORD : d.sent ? 'Sent' : d.ack && d.ack !== DECISION_BOX && !d.ack.startsWith(approvalBox('')) ? ACK_WORD : '');

/** Calls `f` when an answer of his that waits, or an Acknowledge of a decision, goes or is taken back. */
const onNotGone = (f: () => void): (() => void) => { const offs = [onKeptChange(f), onAckWaits(f)]; return () => { for (const off of offs) off(); }; };

/** What he did last and the way back to it, and beside it each that has not gone yet: its Undo outlives his next press. */
export function OneCardDid({ did, at, onBack }: { did: readonly Did[]; /** The one on show. */ at: string | null; onBack: (d: Did) => void }) {
  const goes = useSyncExternalStore(onNotGone, () => did.slice(0, -1).filter((d) => (d.hold && heldUntil(d.hold) !== null) || decisionWaits(d.thread, d.ack)).map((d) => d.key).join('\n'), () => '').split('\n');
  const rows = did.filter((d, i) => i === did.length - 1 || goes.includes(d.key)), most = useRef(0);
  // One that went leaves its room till the next card (the caller's key): nothing above moves by itself.
  most.current = Math.max(most.current, rows.length, 1);
  return <div className="one-card-did" data-testid="one-card-did" style={{ '--rows': most.current } as CSSProperties}>{rows.map((d) => <DidOne key={d.key} d={d} here={!!d.part && d.id === at} onBack={onBack} />)}</div>;
}

/** One of them: its press undone where it can be, else the card with what he chose, to change. */
function DidOne({ d, here, onBack }: { d: Did; /** A part of the one on show: nothing to go back to but its Undo. */ here: boolean; onBack: (d: Did) => void }) {
  const [, again] = useReducer((n: number) => n + 1, 0), until = d.hold ? heldUntil(d.hold) : null, now = useSecondNow(until !== null, undefined, until ?? undefined);
  useEffect(() => onKeptChange(again), []);
  const word = useAckStaysOf((m) => didWord(m, d) || d.word), undo = useAckStaysOf((m) => !!undoOf(m, d.thread, d.ack, true) || (d.word === ACK_WORD && m.stays.has(d.thread))), waits = useDecisionWaits(d.thread, d.ack), voice = useVoiceSent(d.thread);
  const said = voice === 'way' ? 'Sending your voice' : voice === 'unheard' ? 'Voice not sent' : d.failed ? 'Not sent' : word;
  return (
    <div className="one-card-did-one" data-thing={d.id}>
      <span className="one-card-did-words" title={said ? `${d.name}: ${said}` : d.name}><b>{d.name}</b>{said && ` \u00b7 ${said}`}</span>
      {until !== null && <span className="one-card-did-goes" data-testid="one-card-goes">{`goes out in ${Math.max(1, Math.ceil((until - now) / 1000))} s`}</span>}
      {(!here || undo || waits || until !== null) && <button type="button" className="btn btn-sm btn-link" data-testid="one-card-back" onClick={() => onBack(d)}>{undo || waits || until !== null ? 'Undo' : 'Back'}</button>}
    </div>
  );
}

/** What became of the voice he sent on `thread`: still on its way to being words, or not heard; none: it went, or he typed. */
export function useVoiceSent(thread: string | undefined): 'way' | 'unheard' | '' {
  const now = () => { const w = thread ? keptWrites().filter((x) => x.thread === thread && x.voice).pop() : undefined; return !w ? '' : w.unheard ? 'unheard' : 'way'; };
  return useSyncExternalStore(onKeptChange, now, now);
}

/** The words of one that was heard and then refused. */
const wordsIn = (w: KeptWrite): string => { const b = w.body ?? {}; const x = b.text ?? b.freeText ?? b.message; return typeof x === 'string' ? x : ''; };

const unheardNow = (): string => unheardWrites().filter((w) => !!w.thread).map((w) => w.id).join(' ');

/** Messages said and sent whose voice could not be made words: each stays, with its recording, till he hears it again or lets it go. */
export function UnheardVoices({ nameOf, onOpen }: { /** The thread's name; undefined: it is not one of this list. */ nameOf: (thread: string) => string | undefined; onOpen: (thread: string) => void }) {
  useSyncExternalStore(onKeptChange, unheardNow, unheardNow);
  const all = unheardWrites().filter((w) => w.thread && nameOf(w.thread) !== undefined);
  return all.length === 0 ? null : (
    <ul className="one-card-unheard" data-testid="one-card-unheard">
      {all.map((w) => (
        <li key={w.id} data-thread-id={w.thread}>
          <span className="one-card-unheard-name" title={w.unheard!.why}><b>{nameOf(w.thread!)}</b> {'\u00b7'} {w.voice ? 'Your voice could not be turned into words. Not sent.' : `Not sent: \u201c${wordsIn(w)}\u201d`}</span>
          <button type="button" className="btn btn-sm btn-link" onClick={() => onOpen(w.thread!)}>Open</button>
          {w.voice && <PlayClip voice={w.voice} />}
          <button type="button" className="btn btn-sm" data-testid="one-card-unheard-retry" onClick={() => { void retryUnheard(w.id)?.catch(() => undefined); }}>Try again</button>
          <button type="button" className="btn btn-sm btn-link" data-testid="one-card-unheard-drop" onClick={() => dropUnheard(w.id)}>Discard</button>
        </li>
      ))}
    </ul>
  );
}

/** How long after a thread closed the words he left on it are still said. */
const LEFT_MS = 3 * 86_400_000;
/** Every thread's words not sent, listed once for all of them. */
const FOLLOWS = draftKey('thread-follow', '');
const leftKeys = (id: string): string[] => draftKeysWith(FOLLOWS).filter((k) => k.startsWith(cardDraftKey(id)));
const leftOn = (id: string): string => [...new Set(leftKeys(id).map((k) => shownDraft(k).trim()).filter(Boolean))].join(' ');

/** Words he began on a thread that an agent closed before he sent them: it is in the line no more, and they are not lost. */
export function LeftWords({ every, at, onOpen }: { every: readonly OrgThread[]; /** The one on show has them in sight. */ at: string | undefined; onOpen: (t: OrgThread) => void }) {
  const shut = every.filter((t) => t.closed && t.closed.by !== 'human' && t.id !== at && Date.now() - Date.parse(t.closed.at) < LEFT_MS);
  const read = () => shut.filter((t) => leftOn(t.id)).map((t) => t.id).join(' '), ids = useSyncExternalStore(onDraftKeys, read, read).split(' ');
  const left = shut.filter((t) => ids.includes(t.id));
  return left.length === 0 ? null : (
    <ul className="one-card-unheard" data-testid="one-card-left-words">
      {left.map((t) => (
        <li key={t.id} data-thread-id={t.id}>
          <span className="one-card-unheard-name"><b>{t.title}</b> {'\u00b7'} {`Closed meanwhile. Not sent: \u201c${leftOn(t.id)}\u201d`}</span>
          <button type="button" className="btn btn-sm btn-link" onClick={() => onOpen(t)}>Open</button>
          <button type="button" className="btn btn-sm btn-link" data-testid="one-card-left-drop" onClick={() => { for (const k of leftKeys(t.id)) discardDraft(k); }}>Discard</button>
        </li>
      ))}
    </ul>
  );
}

function PlayClip({ voice }: { voice: KeptVoice }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => () => { if (src) URL.revokeObjectURL(src); }, [src]);
  return src ? <audio src={src} controls autoPlay data-testid="one-card-unheard-audio" />
    : <button type="button" className="btn btn-sm btn-link" data-testid="one-card-unheard-play" onClick={() => { void clipOf(voice).then((b) => { if (b) setSrc(URL.createObjectURL(b)); }); }}>Play</button>;
}
