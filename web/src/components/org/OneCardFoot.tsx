/**
 * The foot of the Card view (OneCardView.tsx): what he did last and the way back to it, and each message
 * of his whose voice could not be made words, with its recording. It has its room from the start, so what
 * comes in it moves nothing.
 */
import { useEffect, useReducer, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react';
import { useSecondNow } from '@/utils/working-clock';
import { approvalBox, choseWordOf, DECISION_BOX, undoOf, type AckStays } from './ack-stay';
import { useAckStaysOf } from './ack-stay-store';
import { ackWaits, decisionWaits, onAckWaits, useAckWaits, useDecisionWaits } from './ack-grace';
import type { Shown } from './one-card-things';
import { ACK_WORD, CHOSE_WORD, REPLIED_WORD, SNOOZED_WORD } from './stay-words';
import { dropUnheard, heldUntil, onKeptChange, retryUnheard, TakenBack, unheardWrites, type KeptWrite } from '@/api/kept-writes';
import { clipOf, type KeptVoice } from '@/voice/kept-voice';
import type { OrgThread } from '@/api/org-threads';
import { discardDraft, draftNow, onDraftKeys, saveOwedWords, shownDraft, writeDraft } from '@/utils/drafts';
import { cardDraftKey, unsentOn } from './thread-box-draft';
import { wordsIn, wordsToField } from './words-taken-back';
import { useVoiceSent } from './voice-sent';
import { whyNotSent } from './kept-press';
import { forgetBegun } from './words-begun';

/** A press of his: the question it was on, if any (one-card-question.ts questionAt), and when (ms). */
export interface PressOn { of: string | undefined; at: number }
/** What he did last here. */
export interface Did { /** What it says he did, where no press of a box does. */ say?: string; /** An Acknowledge of a question beside the thread's own, which waits still (ack-grace.ts). */ grace?: string; /** What he had chosen there before, and had gone: with this taken back, it is the last he did again. */ before?: Did; /** The thing as he left it, for the way back to it. */ was: Shown; /** His press that it came of: the question it was on, by its id, and when (ms). None: a press of a page that ended. */ press?: PressOn; /** It asked him to decide as he answered: `was` is after it. */ asked?: true; /** One row each: the thing's id, and for a part of it that part. */ key: string; id: string; /** A part of it, the rest still waited. */ part?: true; thread: string; name: string; ack: string | undefined; /** What it said as he did it: the list lets go of that after a minute. */ word: string; /** What it said he chose before that: said again once he takes it back. */ had?: string; /** When (ms). */ at: number; /** He wrote; else he pressed. */ sent?: true; /** The press that waits before it goes (kept-writes.ts claimHold). */ hold?: string; /** It did not go, and is in the line again. */ failed?: true }

/** What a press of his here says. */
export const didWord = (m: AckStays, d: Omit<Did, 'word'>): string => choseWordOf(m, d.thread, d.ack) ?? choseWordOf(m, d.thread) ?? (m.stays.get(d.thread)?.snoozed ? SNOOZED_WORD : undoOf(m, d.thread, d.ack, true) ? ACK_WORD : d.sent ? 'Sent' : d.ack && d.ack !== DECISION_BOX && !d.ack.startsWith(approvalBox('')) ? ACK_WORD : '');

/** Words of his to an older question, heard of after his pick, say "Replied" on the thread: what he picked stands. */
const liveWord = (live: string, picked: string): string => (live === REPLIED_WORD && picked.startsWith(CHOSE_WORD) ? picked : live || picked);

/** What the foot says he did on it, as it stands now. */
export const saysNow = (m: AckStays, d: Did): string => d.say ?? liveWord(didWord(m, d), d.word);

/** Calls `f` when an answer of his that waits, or an Acknowledge of a decision, goes or is taken back. */
const onNotGone = (f: () => void): (() => void) => { const offs = [onKeptChange(f), onAckWaits(f)]; return () => { for (const off of offs) off(); }; };

/** What he did last and the way back to it, and beside it each that has not gone yet: its Undo outlives his next press. */
export function OneCardDid({ did, changed, at, onBack, threadOf, told }: { threadOf: ThreadOf; /** Those UnheardVoices says on this card, with a Try again of their own. */ told: (w: KeptWrite) => boolean; /** Those whose thread an agent wrote on or closed since. */ changed: ReadonlySet<string>; did: readonly Did[]; /** The one on show. */ at: string | null; onBack: (d: Did) => void }) {
  const goes = useSyncExternalStore(onNotGone, () => did.slice(0, -1).filter((d) => (d.hold && heldUntil(d.hold) !== null) || decisionWaits(d.thread, d.ack) || (!!d.grace && ackWaits(d.grace))).map((d) => d.key).join('\n'), () => '').split('\n');
  const rows = did.filter((d, i) => i === did.length - 1 || goes.includes(d.key)), most = useRef(0);
  // One that went leaves its room till the next card (the caller's key): nothing above moves by itself.
  most.current = Math.max(most.current, rows.length, 1);
  return <div className="one-card-did" data-testid="one-card-did" style={{ '--rows': most.current } as CSSProperties}>{rows.map((d) => <DidOne key={d.key} d={d} last={d === did.at(-1)} here={!!d.part && d.id === at} changed={changed.has(d.key)} onBack={onBack} threadOf={threadOf} told={told} />)}</div>;
}

/** The filed press of his Acknowledge `d`, which its Undo takes back. None for what he chose or wrote: that went, and another press the server took on the same card is not it. */
export const ackFiled = (m: AckStays, d: Did): boolean => !d.sent && !saysNow(m, d).startsWith(CHOSE_WORD) && !!undoOf(m, d.thread, d.ack, true);

/** One of them: its press undone where it can be, else the card with what he chose, to change. */
function DidOne({ d, last, here, changed, onBack, threadOf, told }: { threadOf: ThreadOf; told: (w: KeptWrite) => boolean; d: Did; /** What the key Z takes back. */ last: boolean; changed: boolean; /** A part of the one on show: only its Undo, or what he chose, further down. */ here: boolean; onBack: (d: Did) => void }) {
  const [, again] = useReducer((n: number) => n + 1, 0), until = d.hold ? heldUntil(d.hold) : null, now = useSecondNow(until !== null, undefined, until ?? undefined);
  useEffect(() => onKeptChange(again), []);
  const word = useAckStaysOf((m) => saysNow(m, d)), undo = useAckStaysOf((m) => ackFiled(m, d) || (d.word === ACK_WORD && m.stays.has(d.thread))), waits = [useDecisionWaits(d.thread, d.ack), useAckWaits(d.grace ?? '')].some(Boolean), sent = useVoiceSent(d.thread);
  // One he tried again and can still take back says that alone: an older one not heard has its own line (UnheardVoices).
  const voice = sent === 'unheard' && until !== null ? '' : sent, unheard = voice === 'unheard' ? unheardWrites(d.thread).pop() : undefined;
  const said = voice === 'way' ? 'Sending your voice' : voice === 'unheard' ? [word.startsWith(CHOSE_WORD) ? word : '', 'Voice not sent'].filter(Boolean).join(', ') : d.failed ? whyNotSent(d.thread) : word;
  return (
    <div className="one-card-did-one" data-thing={d.id}>
      <span className="one-card-did-words" data-failed={(d.failed && !voice) || undefined} title={[d.name, d.was.part, said].filter(Boolean).join(', ')}><b className="one-card-did-name">{d.name}</b>{said && <span className="one-card-did-what">{`\u00a0\u00b7 ${said}`}</span>}</span>
      {changed && until === null && waits && <span className="one-card-did-changed" data-testid="one-card-changed" title="Something was said on it since">Changed</span>}
      {until !== null && <span className="one-card-did-goes" data-testid="one-card-goes" {...(changed ? { 'data-changed': '', title: 'Something was said on it since' } : {})}>{`${changed ? 'Changed, sends' : 'sends'} in ${Math.max(1, Math.ceil((until - now) / 1000))} s`}</span>}
      {/* The next card says it again with its Play and Discard (UnheardVoices): here, where nothing moves, the one press that mends it. */}
      {unheard && !told(unheard) && <button type="button" className="btn btn-sm btn-link" data-testid="one-card-did-retry" onClick={() => tryAgain(unheard.id, threadOf)}>Try again</button>}
      {(!here || undo || waits || until !== null || word.startsWith(CHOSE_WORD)) && <button type="button" className="btn btn-sm btn-link" data-testid="one-card-back" {...(last ? { 'data-cap': 'z' } : {})} onClick={() => onBack(d)}>{undo || waits || until !== null ? 'Undo' : 'Back'}</button>}
    </div>
  );
}

type ThreadOf = (thread: string) => OrgThread | undefined;

/** Sent once more. Taken back before it goes, its words return to their field (words-taken-back.ts): the box they came from let go of them as they first went. */
function tryAgain(id: string, threadOf: ThreadOf): void {
  void retryUnheard(id)?.catch((err: unknown) => {
    const w = err instanceof TakenBack ? unheardWrites().find((x) => x.id === id) : undefined;
    if (w?.thread && wordsToField(w, threadOf(w.thread))) dropUnheard(id);
  });
}

const unheardNow = (): string => unheardWrites().filter((w) => !!w.thread).map((w) => w.id).join(' ');

/** The recording goes; what he typed beside it goes back to the thread's own field, not sent. */
function letGo(id: string): void {
  const w = unheardWrites().find((x) => x.id === id);
  if (!w) return;
  const typed = [w.voice?.before, w.voice?.after].map((x) => x?.trim()).filter(Boolean).join(' '), key = cardDraftKey(w.thread!);
  if (typed) writeDraft(key, [shownDraft(key).trim(), typed].filter(Boolean).join('\n'));
  dropUnheard(id);
}

/** Messages said and sent whose voice could not be made words: each stays, with its recording, till he hears it again or lets it go. */
export function UnheardVoices({ nameOf, threadOf, onOpen, shows }: { threadOf: ThreadOf; /** Those said so far, and one of the thread on show, whose field is empty: a new one comes with the next card, for it would move what he reads. */ shows: (w: KeptWrite) => boolean; /** The thread's name; undefined: it is not one of this list. */ nameOf: (thread: string) => string | undefined; onOpen: (thread: string) => void }) {
  useSyncExternalStore(onKeptChange, unheardNow, unheardNow);
  // Let go of with the next card, or as he leaves: till then one press has it back.
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set()), going = useRef(gone);
  going.current = gone;
  useEffect(() => () => { for (const id of going.current) letGo(id); }, []);
  const drop = (id: string, on: boolean) => setGone((g) => { const next = new Set(g); if (on) next.add(id); else next.delete(id); return next; });
  const all = unheardWrites().filter((w) => w.thread && nameOf(w.thread) !== undefined && shows(w));
  return all.length === 0 ? null : (
    <ul className="one-card-unheard" data-testid="one-card-unheard">
      {all.map((w) => (
        <li key={w.id} data-thread-id={w.thread}>
          <span className="one-card-unheard-name" title={w.unheard!.why}><b>{nameOf(w.thread!)}</b> {'\u00b7'} {gone.has(w.id) ? 'Discarded' : w.voice ? 'Your voice could not be turned into words. Not sent.' : `Not sent: \u201c${wordsIn(w)}\u201d`}</span>
          {gone.has(w.id) ? <button type="button" className="btn btn-sm btn-link" data-testid="one-card-unheard-undo" onClick={() => drop(w.id, false)}>Undo</button> : <>
            <button type="button" className="btn btn-sm btn-link" onClick={() => onOpen(w.thread!)}>Open</button>
            {w.voice && <PlayClip voice={w.voice} />}
            <button type="button" className="btn btn-sm" data-testid="one-card-unheard-retry" onClick={() => tryAgain(w.id, threadOf)}>Try again</button>
            <button type="button" className="btn btn-sm btn-link" data-testid="one-card-unheard-drop" onClick={() => drop(w.id, true)}>Discard</button>
          </>}
        </li>
      ))}
    </ul>
  );
}

const wordsLeft = (id: string): string => { const all = [...new Set(unsentOn(id).map((k) => shownDraft(k).trim()).filter(Boolean))].join(' '); return all ? `\u201c${all}\u201d` : 'a picture'; };

/** The drafts he discarded go, each but one he wrote in since (`held`: what it held at his press). What a box has not kept yet is kept first: typed in it a moment ago, it is such a one. */
export function discardStood(held: ReadonlyArray<readonly [key: string, held: string]>): void {
  saveOwedWords();
  for (const [k, was] of held) if (draftNow(k) === was) { discardDraft(k); forgetBegun(k); }
}

/** Words he began here on a thread that is in the line no more: an agent closed it, or he went on. They are not lost, and nothing else here would say so. */
export function LeftWords({ of, onOpen }: { of: readonly OrgThread[]; onOpen: (t: OrgThread) => void }) {
  const read = () => of.filter((t) => unsentOn(t.id).length > 0).map((t) => t.id).join(' '), ids = useSyncExternalStore(onDraftKeys, read, read).split(' ');
  // Let go of with the next card, or as he leaves: till then it is one press to have them back.
  const [gone, setGone] = useState<ReadonlyMap<string, ReadonlyArray<readonly [key: string, held: string]>>>(new Map()), going = useRef(gone), [all, setAll] = useState(false);
  going.current = gone;
  // Only what stood here at his press: words he wrote there since, from another place, are kept.
  const ends = useRef(() => {});
  ends.current = () => { if (going.current.size) discardStood([...going.current.values()].flat()); };
  // A page that is reloaded or closed ends with no unmount. Before the drafts' mirror sends what this page still owes (draft-mirror.ts), or the other devices had them till the next load here.
  useEffect(() => { const go = () => ends.current(); window.addEventListener('pagehide', go, true); return () => { window.removeEventListener('pagehide', go, true); go(); }; }, []);
  const drop = (id: string, on: boolean) => setGone((g) => { const next = new Map(g); if (on) next.set(id, unsentOn(id).map((k) => [k, draftNow(k)] as const)); else next.delete(id); return next; });
  const left = of.filter((t) => ids.includes(t.id)), shown = all ? left : left.slice(-2);
  return left.length === 0 ? null : (
    <ul className="one-card-unheard one-card-left" data-testid="one-card-left-words">
      {shown.map((t) => (
        <li key={t.id} data-thread-id={t.id}>
          <span className="one-card-left-name" title={`${t.title}: ${wordsLeft(t.id)}`}><b>{t.title}</b><span className="one-card-left-said">{'\u00b7'} {gone.has(t.id) ? 'Discarded' : <><span className="one-card-left-not">Not sent</span>: {wordsLeft(t.id)}{t.closed ? ' \u00b7 Closed meanwhile' : ''}</>}</span></span>
          {gone.has(t.id) ? <button type="button" className="btn btn-sm btn-link" data-testid="one-card-left-undo" onClick={() => drop(t.id, false)}>Undo</button> : <>
            <button type="button" className="btn btn-sm btn-link" data-testid="one-card-left-open" onClick={() => onOpen(t)}>Open</button>
            <button type="button" className="btn btn-sm btn-link" data-testid="one-card-left-drop" onClick={() => drop(t.id, true)}>Discard</button>
          </>}
        </li>
      ))}
      {left.length > shown.length && <li><button type="button" className="btn btn-sm btn-link" onClick={() => setAll(true)}>{`${left.length - shown.length} more not sent`}</button></li>}
    </ul>
  );
}

function PlayClip({ voice }: { voice: KeptVoice }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => () => { if (src) URL.revokeObjectURL(src); }, [src]);
  return src ? <audio src={src} controls autoPlay data-testid="one-card-unheard-audio" />
    : <button type="button" className="btn btn-sm btn-link" data-testid="one-card-unheard-play" onClick={() => { void clipOf(voice).then((b) => { if (b) setSrc(URL.createObjectURL(b)); }); }}>Play</button>;
}
