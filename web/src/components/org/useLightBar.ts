/**
 * What the two keys of the lighter bar say and do (threads_light_card): "N to decide" and "N to acknowledge". The one number
 * of cards that need the user (the tab, the rail) stays what it is; these say how many messages those very cards hold for the
 * user, by the one status rule (core thread-sweep.ts sweepAsks), so together they are every answer not acted on yet. A press
 * counts at once, as it greys (thread-pressed.ts asksLeft). In By conversation a thread stands as several items: it is
 * counted once.
 */
import { useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import { flushSync } from 'react-dom';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { scrollBoxOf } from '@/utils/open-at-newest';
import { frameLater } from '@/utils/frame-later';
import type { SweepAsks } from '../../../../src/core/org/thread-sweep';
import { needsHim5 } from '../../../../src/core/org/thread-status5';
import type { ServedStatus5 } from './conversation-status';
import { GONE_ON, asksIn, cardOf, isNews, keepWalks, lineOf, nextStop, offOf, turnOf, waits, type AskKind, type Column, type Here, type KeptWalks, type LightSweep, type Stop } from './light-bar-land';
import { goToLost, lostIsUp, nextLost, rowOfLost } from './light-bar-lost';
import { SIGHT } from './had-on-screen';
import { useNotSentIn } from './not-sent';
import { asksLeft } from './thread-pressed';
import { NEWS_IN_BAR, nextNews } from './thread-light-news';
import { NEWS_SHOWN, newsHeard } from './useNewsLater';
import { heldBy } from './thread-sweep-page-model';
import { LIGHT_HERE as HERE, stopIdOf, sweepFrameOf } from './thread-sweep-frame';

/** What the bar counts: over the whole list, its cards that need him as drawn, and how many of each those that have some hold. */
export interface LightCount extends SweepAsks { cards: readonly string[]; have: Record<AskKind, ReadonlyMap<string, number>> }

/** `s` counted by the message. A card that asks by its own status, or by an older server's none, with no message that says so is one thing for him, of the kind the count says; one the server says nothing is his on is none, so the bar never says more than the page has keys for. Pure. */
export function lightCount({ sweep, rows, stays, now }: Pick<LightSweep, 'sweep' | 'rows' | 'stays' | 'now'>): LightCount {
  const held = heldBy(stays), decisions = new Set(sweep.count.decisions), choices = sweep.decides && new Set(sweep.decides);
  const have = { decide: new Map<string, number>(), read: new Map<string, number>() };
  const out: LightCount = { decide: 0, read: 0, cards: sweep.count.needs, have };
  const met = new Map<string, SweepAsks>();
  for (const id of sweep.count.needs) {
    const thread = sweep.of?.[id] ?? id;
    let asks = met.get(thread);
    if (!asks) {
      const t = rows.find((x) => x.id === thread && !x.closed) ?? rows.find((x) => x.id === thread), by = held(thread);
      asks = t ? asksLeft(t, by && by !== 'whole' ? by : [], now) : { decide: 0, read: 0 };
      const says = (t as ServedStatus5 | undefined)?.status5?.thread;
      if (!asks.decide && !asks.read && (!says || needsHim5(says))) asks = decisions.has(thread) ? { decide: 1, read: 0 } : { decide: 0, read: 1 };
      met.set(thread, asks);
      out.decide += asks.decide;
      out.read += asks.read;
    }
    // Which of a thread's conversations has the question is the list's to say; one not drawn yet that has it is not gone to for an answer.
    if (asks.decide && (!choices || choices.has(id))) have.decide.set(id, asks.decide);
    if (asks.read && !(choices?.has(id) && sweep.count.needs.some((x) => x !== id && (sweep.of?.[x] ?? x) === thread))) have.read.set(id, asks.read);
  }
  return out;
}

const NO_CARDS: ReadonlyMap<string, number> = new Map();
const NOTHING: LightCount = { decide: 0, read: 0, cards: [], have: { decide: NO_CARDS, read: NO_CARDS } };
/** On the card of the answer a press brought him to, which has HERE (thread-light-bar.css). */
const HERE_CARD = 'data-light-landed';

/** What a key of the bar goes to: what waits for him, or words of his that did not go. */
type BarKey = AskKind | 'lost';
export interface LightBar { count: LightCount; /** The next one of each kind is over what he sees. */ up: Record<BarKey, boolean>;
  /** How many of his messages in this list were not sent (not-sent.ts), and to the next of them. */
  lost: number; nextLost: () => void;
  /** Something came that he has not had on his screen, and whether the next of it is over what he sees; null: nothing. And to it. */
  fresh: 'up' | 'down' | null; nextFresh: () => void;
  /** Which one of its kind the mark stands on: "3 of 8 to acknowledge". Null while none is marked. */
  turn: { kind: AskKind; n: number } | null;
  next: (kind: AskKind) => void;
  /** To the answer `el` of `card`, as a press of its kind's key goes. */
  land: (card: HTMLElement, el: HTMLElement, kind: AskKind) => void;
  /** What else reads the list in the bar's one look a frame (ThreadLightWhere.tsx): told its root, the card of the answer a press just brought him to, and the list's cards. Last in it, for it writes. */
  look: MutableRefObject<((root: HTMLElement | null, landed: HTMLElement | null, column?: () => Column) => void) | null> }

export function useLightBar(light: LightSweep | null): LightBar {
  const { sweep, rows, stays, now } = light ?? {};
  const count = useMemo(() => (sweep && rows && stays ? lightCount({ sweep, rows, stays, now: now! }) : NOTHING), [sweep, rows, stays, now]);
  const lost = useNotSentIn((thread) => !!rowOfLost(rows, thread)), lostAt = useRef<string | null>(null);
  const at = useRef({ light, count, lost });
  at.current = { light, count, lost };
  const here = useRef<Here | null>(null);
  const [up, setUp] = useState<Record<BarKey, boolean>>({ decide: false, read: false, lost: false });
  const said = useRef(up);
  const [turn, setTurn] = useState<LightBar['turn']>(null), turned = useRef(turn);
  const look: LightBar['look'] = useRef(null);
  const [fresh, setFresh] = useState<LightBar['fresh']>(null), freshWas = useRef(fresh);
  const drop = useLeanCallback(() => {
    const el = here.current?.el;
    here.current = null;
    el?.removeAttribute(HERE);
    el?.closest(`[${HERE_CARD}]`)?.removeAttribute(HERE_CARD);
  }, []);
  const kept = useRef<KeptWalks | null>(null);
  /** The places the keys go through in `root`, as it is drawn now. */
  const walks = useLeanCallback((root: HTMLElement) => {
    if (kept.current?.root !== root) { kept.current?.stop(); kept.current = keepWalks(root); }
    return kept.current.of(at.current.count);
  }, []);
  // Where each key would go now: its arrow says up when that is over what he sees; and which of its kind the marked one is. Read a frame after something moved, never in a commit; after a scroll it reads places alone, and as few in a long list.
  const read = useLeanCallback(() => {
    const { light: l, count: c } = at.current, root = l?.root.current;
    if (!root) return;
    const h = here.current, landed = h?.el.isConnected && Math.abs(offOf(root, h.el) - h.off) < 4 ? cardOf(h.el) : null;
    if (h && (!h.el.isConnected || Math.abs(offOf(root, h.el) - h.off) > GONE_ON)) drop();
    else if (h?.el.hasAttribute(HERE) && h.el.closest('.org-thread, .thread-time-item') !== h.el && !waits(h.el, h.kind)) h.el.removeAttribute(HERE);
    const all = walks(root);
    const on = here.current?.el.hasAttribute(HERE) ? here.current : null, n = on ? turnOf(all[on.kind].stops, on.el, c.have[on.kind]) : 0, now = on && n ? { kind: on.kind, n } : null;
    if (now?.kind !== turned.current?.kind || now?.n !== turned.current?.n) { turned.current = now; setTurn(now); }
    const of = (kind: AskKind) => !!nextStop(root, all[kind], kind, here.current)?.up, is = { decide: of('decide'), read: of('read'), lost: lostIsUp(root, at.current.lost, lostAt.current) };
    const came = nextNews(root, lineOf(root)), to1 = came && (came.up ? 'up' : 'down');
    if (to1 !== freshWas.current) { freshWas.current = to1; setFresh(to1); }
    look.current?.(root, landed, kept.current!.column);
    if (is.decide === said.current.decide && is.read === said.current.read && is.lost === said.current.lost) return;
    said.current = is;
    setUp(is);
  }, [drop, walks]);
  const later = useRef<ReturnType<typeof frameLater> | null>(null);
  useEffect(() => {
    const root = light?.root.current, box = root ? scrollBoxOf(root) : null;
    if (!root || !box) return undefined;
    const go = frameLater(read);
    later.current = go;
    // While he scrolls the bar looks as often as what is in sight is looked at (had-on-screen.ts), and once more at the end: what it says changes far less often than a frame.
    let lookedAt = -Infinity, due: ReturnType<typeof setTimeout> | undefined;
    const looks = () => { due = undefined; lookedAt = performance.now(); go(); };
    const scrolled = () => { const left = SIGHT.every - (performance.now() - lookedAt); if (left <= 0) { clearTimeout(due); looks(); } else due ??= setTimeout(looks, left); };
    box.addEventListener('scroll', scrolled, { passive: true });
    // Cards drawn since, or his answer opened: what is under the bar moved with no scroll.
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => go());
    ro?.observe(root, { box: 'border-box' }); // the keeper's room is a padding of it
    newsHeard.add(go);
    root.setAttribute(NEWS_IN_BAR, '');
    return () => { root.removeAttribute(NEWS_IN_BAR); clearTimeout(due); box.removeEventListener('scroll', scrolled); newsHeard.delete(go); ro?.disconnect(); go.cancel(); drop(); kept.current?.stop(); kept.current = null; look.current?.(null, null); };
  }, [light?.root, !light, read, drop]); // eslint-disable-line react-hooks/exhaustive-deps -- once the list has a sweep
  useEffect(() => { later.current?.(); }, [count, lost.length]);

  const land = useLeanCallback((l: LightSweep, { card, el, drawn }: Stop, kind: AskKind) => {
    const root = l.root.current!;
    // Behind "1 new": shown first, then gone to as any.
    let shown: HTMLElement | undefined;
    if (el && isNews(el)) {
      const is = (e: Event) => { shown = (e as CustomEvent<HTMLElement>).detail; };
      root.addEventListener(NEWS_SHOWN, is);
      flushSync(() => el.click());
      root.removeEventListener(NEWS_SHOWN, is);
    }
    l.go(card, {
      id: card,
      find: () => {
        if (shown?.isConnected) return shown;
        if (drawn && el?.isConnected) return el;
        const frame = sweepFrameOf(root, card);
        return frame ? asksIn(frame, kind)[0] ?? frame : null;
      },
      landed: (a) => {
        const was = here.current;
        if (was?.el !== a) drop();
        here.current = { kind, el: a, off: offOf(root, a) };
        const frame = cardOf(a);
        if (was?.el !== a && frame !== a) { a.setAttribute(HERE, ''); frame?.setAttribute(HERE_CARD, ''); }
        later.current?.();
      },
      end: drop,
      // The next of its kind, then of the other; never the one he just acted on, which the page may still draw as his to do.
      next: () => {
        const now = at.current.light;
        for (const k of [kind, kind === 'read' ? 'decide' : 'read'] as const) {
          const to = nextStop(root, walks(root)[k], k, here.current)?.stop;
          if (!now || !to || to.el === here.current?.el || (to.card === card && !to.drawn)) continue;
          land(now, to, k);
          return true;
        }
        return false;
      },
    });
  }, [drop, walks]);
  const next = useLeanCallback((kind: AskKind) => {
    const { light: l } = at.current, root = l?.root.current;
    const to = root ? nextStop(root, walks(root)[kind], kind, here.current) : null;
    if (!l || !root || !to) return;
    land(l, to.stop, kind);
  }, [land, walks]);
  const landAt = useLeanCallback((card: HTMLElement, el: HTMLElement, kind: AskKind) => {
    const l = at.current.light, id = stopIdOf(card);
    if (l && id) land(l, { card: id, el, drawn: true }, kind);
  }, [land]);
  const nextOfLost = useLeanCallback(() => {
    const { light: l, lost: all } = at.current, root = l?.root.current, to = root ? nextLost(root, all, lostAt.current) : null;
    if (!l || !root || !to) return;
    drop();
    lostAt.current = to.lost.draft;
    goToLost(l, root, to);
  }, [drop]);
  const nextFresh = useLeanCallback(() => { const root = at.current.light?.root.current; if (root) nextNews(root, lineOf(root))?.show(); }, []);
  return { count, up, turn, fresh, nextFresh, lost: lost.length, nextLost: nextOfLost, next, land: landAt, look };
}
