/**
 * The words of one answer on the lighter card: whole, or, long and not read yet, its opening with one key under it,
 *
 *     Both fit your list. The gas one gives a higher heat; the induction one is cheaper to run.
 *     14 more lines · a table, a list v
 *
 * which shows the rest in place, and then "Show less". What goes out of sight is whole blocks (long-answer.ts cutOf), measured
 * before the card's first paint. Its own Acknowledge reads it as it stands: he pressed on that very message.
 */
import { useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import { DisclosureButton } from '@/components/controls/Disclosure';
import { OPENS_ABOVE } from '@/hooks/scroll-anchor-rows';
import { holdInBox, scrollerOf } from '@/hooks/scroll-jump';
import { isString } from '@/hooks/usePersistentState';
import { STAY_LIVE } from '@/utils/stay-live';
import { viewOf } from '@/utils/clip-ancestors';
import { usePageViewOf } from '@/utils/view-memory';
import { mayBeLong } from '../../../../src/core/org/long-answer';
import { LongAnswersOf, OPENED, UNOPENED, blocksIn, cutKnown, holdCut, isToRead, keepCut, measureCut, messageOf, moreWords, opensBy, type Cut } from './long-answer';
import type { Each } from './request-each';
import type { CardBox } from './thread-card-boxes-model';
import { bringUnderBar, listBarOf } from './thread-focus';
import '@/styles/thread-light-long.css';

interface Props { t: OrgThread; /** The box it is drawn in. */ box: string; each: Each; p: CardBox<OrgThreadMessage>; live: boolean; children: ReactNode }

export function LightOpening({ t, box, each, p, live, children }: Props) {
  const of = useContext(LongAnswersOf), id = messageOf(each), text = p.text ?? '';
  // Said once for a message, as it is first drawn: his press on it, or the end of its stream, changes nothing.
  const long = useRef<{ key: string; is: boolean } | null>(null), key = `${t.id}\n${id}\n${p.at}`;
  if (live) of?.written.add(box);
  if (long.current?.key !== key) long.current = { key, is: !!of && !!id && !live && mayBeLong(text) && (cutKnown(key) !== undefined || (isToRead(t, each, p) && !of.written.has(box))) };
  const { is } = long.current, unread = each.status === 'read', says = !is && unread && !live && mayBeLong(text);
  // One that stands whole says so: a press that reads cards by the day leaves what it does not know of.
  useLayoutEffect(() => (of && id && says ? of.say(id, 'whole') : undefined), [of, id, says]);
  return is ? <Opening key={key} name={key} thread={t.id} id={id!} text={text} unread={unread}>{children}</Opening> : <>{children}</>;
}

/** The key's room, till it is drawn (thread-light-long.css). */
const KEY_ROOM = 'data-key-room';
/** Of the blocks in `el`, those past the opening out of sight (`shut`), or all in it. */
const hideFrom = (el: Element, cut: Cut, shut: boolean): void => blocksIn(el).forEach((b, i) => { b.hidden = shut && i >= cut.shown; b.toggleAttribute('data-opening-end', shut && i === cut.shown - 1); });

function Opening({ name, thread, id, text, unread, children }: { name: string; thread: string; id: string; text: string; unread: boolean; children: ReactNode }) {
  const of = useContext(LongAnswersOf)!, root = useRef<HTMLDivElement>(null);
  const [cut, setCut] = useState<Cut | null | undefined>(() => cutKnown(name));
  const [kept, setKept, forget] = usePageViewOf<string>(OPENED.page, OPENED.name, id, '', isString);
  // Opened by a search in this drawing of it: what he looked for is in sight, and elsewhere it is as he left it. That is no opening of his:
  // no press reads it by that.
  const [found, setFound] = useState(false);
  const open = found || kept.startsWith('+'), opened = !!kept, shut = !!cut && !open;
  useLayoutEffect(() => {
    const el = root.current!;
    if (cut !== undefined) return undefined;
    const measure = () => { const c = cutKnown(name) ?? measureCut(el); keepCut(name, c); setCut(c); return c; };
    if (el.getBoundingClientRect().width > 0) { measure(); return undefined; }
    if (typeof ResizeObserver === 'undefined') return undefined;
    // Drawn on a page that is out of sight: as it comes in, before it is painted. React draws nothing inside an observer's callback
    // (tests/web/session-header-fit.test.ts), so the blocks go here, and the key, drawn a moment later, has its room from the first paint.
    const seen = new ResizeObserver(() => {
      if (!(el.getBoundingClientRect().width > 0)) return;
      seen.disconnect();
      const c = measure();
      if (c) { hideFrom(el, c, !open); el.toggleAttribute(KEY_ROOM, true); }
    });
    seen.observe(el);
    return () => seen.disconnect();
  }, [cut, name]); // eslint-disable-line react-hooks/exhaustive-deps -- `open` as it is drawn: what he opened is known before it is measured
  useLayoutEffect(() => (cut === undefined ? undefined : holdCut(name)), [cut, name]);
  // What is past the opening is on the page and out of sight, for whatever draws the words anew too (a name in them that came).
  useLayoutEffect(() => {
    const el = root.current!;
    if (!cut) return undefined;
    const hide = () => hideFrom(el, cut, shut);
    hide();
    el.toggleAttribute(KEY_ROOM, false);
    const anew = new MutationObserver(hide);
    anew.observe(el, { childList: true, subtree: true });
    return () => anew.disconnect();
  }, [cut, shut, text]);
  useLayoutEffect(() => (cut === undefined || !unread ? undefined : of.say(id, cut && !opened ? 'unopened' : 'whole')), [of, id, cut, opened, unread]);
  useLayoutEffect(() => { opensBy(root.current!, name, () => setFound(true)); }, [name]);
  // Read, it is no more one he left open: once nothing draws it, for his press can take its card to another group.
  const read = useRef(!unread);
  read.current = !unread;
  useEffect(() => () => { if (read.current) setTimeout(() => { if (cutKnown(name) === undefined) forget(); }, 0); }, [forget, name]);
  const turn = () => {
    // What he reads stays: the list holds this answer, not the one at the middle of the view, which the words he asked for push down.
    if (shut) { const at = root.current!, box = scrollerOf(at); if (box) holdInBox(box, { el: at }); setKept(`+${thread}`); return; }
    flushSync(() => { setFound(false); if (opened) setKept(`-${thread}`); });
    // Its start is over what he sees: he is at the end of words that went. Its opening comes under the bar.
    const el = root.current!.closest<HTMLElement>('.org-request-response') ?? root.current!, list = el.closest('.org-threads');
    if (!list || el.getBoundingClientRect().top >= Math.max(viewOf(el).top, listBarOf(list)?.getBoundingClientRect().bottom ?? 0)) return;
    bringUnderBar(list, el);
    el.style.scrollMarginTop = '';
  };
  return (
    <div ref={root} className="light-opening" data-opening={shut ? '' : undefined} {...(cut && !opened ? { [UNOPENED]: id } : {})}>
      {children}
      {cut && <DisclosureButton expanded={!shut} className="light-opening-key" data-testid="org-answer-more" {...{ [OPENS_ABOVE]: '' }} {...STAY_LIVE} onClick={turn}>{shut ? moreWords(cut) : 'Show less'}</DisclosureButton>}
    </div>
  );
}
