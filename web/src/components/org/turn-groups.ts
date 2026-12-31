/**
 * A card stays in the group it was drawn in while its answer is on its way (threads_card_stream with
 * threads_fold_by_state): a card open in the list when the writing starts stays open in place, so the
 * list never jumps. A follow-up filed turns the stored card Working (threads-model.ts fileMessage), so
 * while its words are written (inTurn) the groups alone (thread-groups.ts groupThreads) would move a
 * card being read in For your information into Working, a folded group: out of sight for the whole
 * write (card-stream-stays-open.spec.ts) and back at its end. The card's own fold asks
 * the same question (thread-fold.tsx useThreadFold, thread-fold-default.ts inTurn).
 *
 *   each commit: every card not in a turn --> where it is drawn (group, index), kept
 *   a card in a turn whose group moved   --> back in the group it was drawn in, at its index
 *   a message filed on it, its session   --> the same: the read that files it and "running" come by two channels,
 *   not running yet                          and a slow host starts later still (when the read comes first, the card
 *                                            would go into the folded Working group and be gone for
 *                                            the whole write). No turn comes: kept as past one, below
 *   the turn ends (its stored card took   --> still where it was drawn, until the user's next input in a
 *   over, useLiveForKey as the fold reads)     Threads list outside that card (useLetGoOnInput) or the
 *                                             node's next change of it (nodeChanged: a close after its
 *                                             answer): a stored group that differs (a reply that ends
 *                                             Working) moves then, never under a press
 *   the same with threads_ack_clear        --> still where it was drawn until the user leaves the page, a Hide all acknowledged
 *                                             or a reload, as every card done with (fold-as-he-leaves.ts): no input in the
 *                                             list and no write of the node moves it (else a press on the next card
 *                                             would shift every card up)
 *   a stay held it and let it go at a      --> where its row puts it, at once: nothing above holds it a second time
 *   Clear all (threads_ack_clear)              (freedByStay, taken off all of them in one place), wherever the
 *                                             pointer rests or the press landed
 */
import { useEffect, useMemo, useState } from 'react';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { THREAD_GROUPS, type ThreadGroup } from '@open-walnut/thread-groups';
import type { OrgThread } from '@/api/org-threads';
import { useCardStreamSession, useLiveForKey } from './card-stream';
import { inTurn, keptMarkOf, keptStep } from './thread-fold-default';
import { useSessionRunning } from './thread-fold';
import type { AckStays } from './ack-stay';
import { onClearAll } from './ack-stay-release';
import { greysTillHeLeaves } from './fold-as-he-leaves';
import { useLetGoOnInput } from './let-go-input';
import { cardsWithWords } from './stay-writing';
import { useExperimental } from '@/hooks/useExperimental';

/** The cards held past their turn: '' while in it, then the card's keptMarkOf as it ended. */
type Past = ReadonlyMap<string, string>;
const NO_PAST: Past = new Map();

/** Where a card was drawn: its group and its index there. */
export interface DrawnAt { group: ThreadGroup; index: number }
type Groups<T> = Record<ThreadGroup, T[]>;

/** Each card's place in `groups`. Pure. */
export function drawnAt<T extends { id: string }>(groups: Groups<T>): Map<string, DrawnAt> {
  const out = new Map<string, DrawnAt>();
  for (const group of THREAD_GROUPS) groups[group].forEach((t, index) => out.set(t.id, { group, index }));
  return out;
}

/**
 * `groups` with every card in a turn (`turn`) whose group moved since it was drawn (`was`) put back in
 * the group it was drawn in, at its index there (or last); a card of `exact` also when only its index
 * moved. `groups` itself when none moved. Pure.
 */
export function keepTurnGroups<T extends { id: string }>(groups: Groups<T>, was: ReadonlyMap<string, DrawnAt>, turn: ReadonlySet<string>, exact: ReadonlySet<string> = NO_IDS): Groups<T> {
  const now = drawnAt(groups);
  const moved = [...turn].filter((id) => { const a = was.get(id), b = now.get(id); return !!a && !!b && (a.group !== b.group || (exact.has(id) && a.index !== b.index)); });
  if (!moved.length) return groups;
  // Lowest place first, so one put back moves no other past its own place.
  moved.sort((a, b) => was.get(a)!.index - was.get(b)!.index);
  const out = { ...groups } as Groups<T>;
  for (const id of moved) {
    const from = now.get(id)!.group, to = was.get(id)!;
    const t = out[from].find((x) => x.id === id)!;
    out[from] = out[from].filter((x) => x.id !== id);
    const list = [...out[to.group]];
    list.splice(Math.min(to.index, list.length), 0, t);
    out[to.group] = list;
  }
  return out;
}

const NO_IDS: ReadonlySet<string> = new Set();

/**
 * The cards a stay held and let go (`seen`: the cards stays held at the last read, `placed`: those they hold
 * now), by a Clear all (threads_ack_clear, where nothing else ends a stay): each goes where its row puts it, and none of the
 * holds here (`wanted`: the cards they hold now, whatever the reason) holds it a second time
 * (kept-order.ts Entered `stayed`, the same rule for the section it is drawn in). A Clear all is a press inside
 * the card when the key on it is pressed, and a press inside a card past its turn keeps that card (useLetGoOnInput):
 * without this rule the cleared card would stay, drawn live in the group it had left, while every other greyed card
 * of the list goes. The same for an answered card: the stay draws it as at the press, so its message shows as just
 * written only once the stay ends, and that would hold it in Needs you, saying WIP (freshAsks). One is
 * forgotten once nothing here wants it, or a stay holds it again. `freed` itself when nothing changed. Pure.
 */
export function freedByStay(freed: ReadonlySet<string>, seen: ReadonlySet<string>, placed: ReadonlySet<string>, wanted: { has: (id: string) => boolean }): ReadonlySet<string> {
  const letGo = [...seen].filter((id) => !placed.has(id) && !freed.has(id));
  const still = [...freed].filter((id) => !placed.has(id) && wanted.has(id));
  return !letGo.length && still.length === freed.size ? freed : new Set([...still, ...letGo]);
}

/** `wanted` without the cards of `out`: `past` itself when it is that already (a card freed in its turn is wanted anew each time). Pure. */
const heldBut = (wanted: Past, out: ReadonlySet<string>, past: Past): Past => { const m = out.size ? new Map([...wanted].filter(([id]) => !out.has(id))) : wanted; return samePast(m, past) ? past : m; };
const samePast = (a: Past, b: Past): boolean => a === b || (a.size === b.size && [...a].every(([id, m]) => b.get(id) === m));

/**
 * The node's groups as the list draws them, each card in a turn kept in the group it was drawn in
 * (keepTurnGroups). `placed`: the cards a press holds that only hold their place now (news ended
 * their grey: ack-stay-draw.ts placedIds), drawn live: each stays in its group and at its index as
 * drawn before the news, till the next input lets it go (useAckStay.tsx letPlacesGo): else the
 * answer to a reply would take the card from Needs you to the end of the list, far out of view.
 * `shown`: the groups open on the page. A card in a folded one is not in view, so no turn holds it there: one that
 * comes to need the user goes to Needs you at once. `greyed`: the list's set, for a press still out (useLiveForKey).
 */
export function useTurnGroups(groups: Groups<OrgThread> | null, all: readonly OrgThread[] | null, placed: ReadonlySet<string> = NO_IDS, back: ReadonlySet<string> = NO_IDS, shown?: ReadonlySet<ThreadGroup>, greyed?: AckStays): Groups<OrgThread> | null {
  const liveKey = useLiveForKey(all, greyed);
  const sid = useCardStreamSession();
  const running = useSessionRunning(sid);
  const now = useMemo(() => {
    const live = new Set(liveKey ? liveKey.split(' ') : []);
    return new Set((all ?? []).filter((t) => inTurn(t, live.has(t.id), running)).map((t) => t.id));
  }, [all, liveKey, running]);
  // Every card in a turn since his last input in a list: one whose turn ended stays held until then,
  // or until the node changes it.
  const [past, setPast] = useState<Past>(NO_PAST);
  // Where each card was last drawn: noted after each commit for the next draw to read, and no draw of its own (the groups made
  // from it are the ones just drawn; as a state it would draw the whole list once more after every move).
  const [places] = useState<{ was: ReadonlyMap<string, DrawnAt> }>(() => ({ was: new Map() }));
  const was = places.was;
  // The cards a message of his waits on, as last drawn: one not among them is one he just wrote on.
  const [asked, setAsked] = useState('');
  const asks = useMemo(() => (all ?? []).filter((t) => inTurn(t, false, true)).map((t) => t.id).join(' '), [all]);
  useEffect(() => { if (asks !== asked) setAsked(asks); }, [asks, asked]);
  const fresh = useMemo(() => (sid ? freshAsks(asks, asked, was) : NO_IDS), [sid, asks, asked, was]);
  // A card a stay held and let go is in no turn here: it goes where its row puts it (freedByStay).
  const [stays, setStays] = useState<StaysRead>({ seen: placed, freed: NO_IDS, left: new Map() });
  // Only where he has the Clear all key (threads_ack_clear): there a stay ends by his Clear all alone. Without it a stay
  // also ends at his input elsewhere (letPlacesGo), which must not take a card its session still writes on.
  const clearOn = useExperimental('threads_ack_clear');
  // Every card in a turn, past one or just written on: all that holds a card here but a stay. What his Clear all freed is taken off it here, once, for whatever reason it is in it.
  const wanted = useMemo(() => heldPast(past, now, all, fresh, clearOn), [past, now, all, fresh, clearOn]);
  const freed = useMemo(() => (clearOn ? freedByStay(stays.freed, stays.seen, placed, wanted) : NO_IDS), [clearOn, stays, placed, wanted]);
  // By what they hold, not by the set: a caller may hand a new set of the same cards at each render.
  if (stays.freed !== freed || stays.seen.size !== placed.size || [...placed].some((id) => !stays.seen.has(id))) {
    const next = placesLeft(stays, placed, back, was);
    setStays({ seen: placed, freed, left: next.left });
    if (next.was !== was) places.was = next.was;
  }
  const held = useMemo(() => heldBut(wanted, freed, past), [wanted, freed, past]);
  useEffect(() => { if (held !== past) setPast(held); }, [held, past]);
  // Waits through the turn too, so a press begun in it is known at its end; an input lets go only what is past its turn (pastLetGo).
  // With the Clear all key no input of his does: he looks at the list still.
  useLetGoOnInput(past.size > 0 && !clearOn, (inside) => { if (pastLetGo(held, now, inside) !== held) setPast((p) => pastLetGo(p, now, inside)); }, () => pastLetGo(held, now, NO_IDS) !== held);
  const afterLeave = useLeanCallback((of: Past): Past => pastLetGo(of, now, cardsWithWords(of.keys())), []);
  const canGo = useLeanCallback(() => afterLeave(held) !== held, []);
  const letGo = useLeanCallback(() => setPast(afterLeave), []);
  useEffect(() => {
    if (!clearOn) return undefined;
    // `his`: the first read after he is back lets go of what others did, never of his own.
    const left = greysTillHeLeaves({ any: ({ his }) => !his && canGo(), letGo: ({ his }) => { if (!his) letGo(); } });
    const cleared = onClearAll(letGo);
    return () => { left(); cleared(); };
  }, [clearOn, canGo, letGo]);
  const turn = useMemo((): ReadonlySet<string> => {
    const seen = [...held.keys()].filter((id) => { const at = was.get(id); return !at || !shown || shown.has(at.group); });
    return seen.length || placed.size ? new Set([...seen, ...placed]) : NO_IDS;
  }, [held, placed, was, shown]);
  const kept = useMemo(() => (groups ? keepTurnGroups(groups, was, turn, placed) : null), [groups, was, turn, placed]);
  // After each commit: where every card not in a turn is drawn; a card in a turn keeps where it was, or, first drawn in it
  // (the page opened mid-turn), where it stands now: without a place nothing would hold it later.
  useEffect(() => {
    if (!kept) return;
    const next = new Map([...drawnAt(kept)].map(([id, at]) => [id, (turn.has(id) && was.get(id)) || at] as const));
    for (const id of turn) { const at = was.get(id); if (at) next.set(id, at); }
    if (!sameDrawn(next, was)) places.was = next;
  }, [kept, turn, was, places]);
  return kept;
}

/** The stays at the last read: the cards they held (`seen`), those let go (`freed`), and where each let go was drawn then (`left`). */
interface StaysRead { seen: ReadonlySet<string>; freed: ReadonlySet<string>; left: ReadonlyMap<string, DrawnAt> }

/**
 * Where the cards a stay lets go now were drawn, kept for his Undo of that Clear all; and `was` with every
 * card that Undo brings back (`back`) at that place again, whatever group its row was drawn in meanwhile. A
 * card he presses anew is none of `back`: it stays where it is drawn. `was` itself when none came back. Pure.
 */
export function placesLeft(at: Pick<StaysRead, 'seen' | 'left'>, placed: ReadonlySet<string>, back: ReadonlySet<string>, was: ReadonlyMap<string, DrawnAt>): { left: ReadonlyMap<string, DrawnAt>; was: ReadonlyMap<string, DrawnAt> } {
  const left = new Map(at.left);
  for (const id of at.seen) { const drawn = was.get(id); if (!placed.has(id) && drawn) left.set(id, drawn); }
  const came = [...placed].filter((id) => !at.seen.has(id));
  const again = came.filter((id) => back.has(id) && left.has(id));
  const next = again.length ? new Map([...was, ...again.map((id) => [id, left.get(id)!] as const)]) : was;
  for (const id of came) left.delete(id);
  return { left, was: next };
}

/** The cards of `asks` (ids a message of his waits on) not among `asked` (the same, as last drawn) that were drawn (`was`): he wrote on them since. Pure. */
export function freshAsks(asks: string, asked: string, was: ReadonlyMap<string, DrawnAt>): ReadonlySet<string> {
  if (!asks || asks === asked) return NO_IDS;
  const before = new Set(asked.split(' '));
  const ids = asks.split(' ').filter((id) => !before.has(id) && was.has(id));
  return ids.length ? new Set(ids) : NO_IDS;
}

/**
 * `past` one step on: every card in a turn now is held (''), one whose turn ended keeps its
 * keptMarkOf as it ended (keptStep), one he just wrote on (`fresh`: freshAsks) is kept the same way before
 * its turn, and one the node changed since (or gone from `all`) is let go; not where he has the Clear all key
 * (`stays`): what the node writes next is no act of his, and the card stands till he leaves. `past` itself when nothing
 * moved. Pure.
 */
export function heldPast(past: Past, now: ReadonlySet<string>, all: readonly OrgThread[] | null, fresh: ReadonlySet<string> = NO_IDS, stays = false): Past {
  if (!past.size && !now.size && !fresh.size) return past;
  const byId = new Map((all ?? []).map((t) => [t.id, t]));
  const out = new Map<string, string>();
  for (const id of now) out.set(id, '');
  for (const [id, mark] of past) {
    const t = byId.get(id);
    if (now.has(id) || !t) continue;
    // keptStep: the answer to his message that waited as the turn ended is that turn's own write, not the node's next change.
    const next = mark === '' ? keptMarkOf(t) : keptStep(mark, t) ?? (stays ? keptMarkOf(t) : null);
    if (next !== null) out.set(id, next);
  }
  for (const id of fresh) { const t = byId.get(id); if (t && !out.has(id)) out.set(id, keptMarkOf(t)); }
  return samePast(out, past) ? past : out;
}

/**
 * `past` after a user input in the cards `inside`: a card past its turn goes, one acted in stays, and so does one in its turn
 * now (`now`), which the next draw would hold again (heldPast). Were that one let go too, then while an agent works on
 * any card every key released in a list would draw the whole list twice, and the wait begun anew between the two draws would
 * read the scroll offset of every box over the list. `past` itself when nothing goes: a caller then sets nothing. Pure.
 */
export function pastLetGo(past: Past, now: ReadonlySet<string>, inside: ReadonlySet<string>): Past {
  const stays = [...past].filter(([id]) => inside.has(id) || now.has(id));
  return stays.length === past.size ? past : new Map(stays);
}

function sameDrawn(a: ReadonlyMap<string, DrawnAt>, b: ReadonlyMap<string, DrawnAt>): boolean {
  if (a.size !== b.size) return false;
  for (const [id, x] of a) { const y = b.get(id); if (!y || y.group !== x.group || y.index !== x.index) return false; }
  return true;
}
