/**
 * The threads he watches, one key each, in the middle of the bar over the Threads list (experiment threads_watch_bar; 2026-12-28,
 * the user: "show each watched one in the global bar, so that when I want to monitor some thread I can"). A key has the thread's
 * name and, from the first word written on it for him until he has it in sight here, the red dot (core/org/thread-watch-news.ts). A press
 * opens the thread's whole card under the key (ThreadRefCard.tsx); the list under it stays as it is.
 *
 * Nothing here moves by itself: the keys stand in the order he watched them, or dragged them into, whatever happens on them; the
 * dot has its seat while it is out; and the bar stays one line tall, for the keys with no room stand under "+3" at the end (with a
 * dot of its own while one of them has news). Where not one key fits, one eye stands for all of them.
 */
import { createContext, memo, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { DndContext, closestCenter, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core';
import { horizontalListSortingStrategy, useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import type { OrgThread } from '@/api/org-threads';
import { ContextMenu, type ContextMenuItem } from '@/components/common/ContextMenu';
import { ICON_EYE, ICON_EYE_FILLED } from '@/components/common/Icons';
import { MenuCaret } from '@/components/controls/Disclosure';
import { SameOrderSortableContext } from '@/components/common/SameOrderSortableContext';
import { useMenuButton } from '@/components/settings/sections/useMenuButton';
import { useExperimental } from '@/hooks/useExperimental';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { PointerSensor } from '@/utils/dnd-pointer-sensor';
import { log } from '@/utils/log';
import { hasWatchNews, newsHasWords, newsSince } from '../../../../src/core/org/thread-watch-news';
import { useCardIds } from './card-ids';
import { watchingReorder } from './OrgThreadsWatching';
import type { OrgThreadsState } from './useOrgThreads';
import type { BarThread, WatchWrite } from './useWatchedThreads';
import { closeWatchedOf, forgetSight, openWatched, useWatchedOpen } from './watched-card-open';
import { watchKeysThatFit } from './thread-watch-fit';
import '@/styles/thread-watch-bar.css';

export const useWatchBar = (): boolean => useExperimental('threads_watch_bar');

/** A drag here is the pointer's alone: Space and Enter open the card. */
const SAYS = { screenReaderInstructions: { draggable: 'Opens the thread. Drag to move it in the bar.' } };
const DRAG = { activationConstraint: { distance: 5 } };

/** What the bar of the list a card is in keeps, and its write: the eyes of its cards say what the bar says, a card the list holds as it was (useAckStay.tsx) too. None: a card drawn elsewhere, which goes by its own record. */
export const WatchesContext = createContext<{ ids: ReadonlySet<string>; update: WatchWrite } | null>(null);

/** The eye beside a card's name: one press watches it, the next stops. */
export function WatchKey({ t, state }: { t: OrgThread; state: Pick<OrgThreadsState, 'update'> }) {
  const bar = useContext(WatchesContext), on = bar ? bar.ids.has(t.id) : !!t.watched;
  const label = on ? 'Stop watching' : 'Watch: keep it in the bar over the Threads list';
  return (
    <button type="button" className="btn btn-ghost btn-icon btn-sm thread-watch-key" data-testid="org-thread-watch" aria-pressed={on} aria-label={`${on ? 'Stop watching' : 'Watch'} "${t.title}"`} title={label}
      onClick={(e) => { e.stopPropagation(); log.info('thread-watch', 'watch pressed', { threadId: t.id, on: !on }); if (bar) bar.update(t.id, { watch: !on }, t.owner?.task_id); else void state.update(t.id, { watch: !on }); }}>{on ? ICON_EYE_FILLED : ICON_EYE}</button>
  );
}

const Dot = ({ on }: { on: boolean }) => <i className={`thread-watch-dot${on ? ' task-unread-dot' : ''}`} aria-hidden="true" />;

function BarKey({ t, name, news, open, out, onPress }: { t: BarThread; name: string; news: boolean; open: boolean; out: boolean; onPress: (id: string, el: HTMLElement) => void }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: t.id, disabled: out });
  // `role` and `tabIndex` are a button's own; the drag's words for a screen reader stay.
  const { role: _r, tabIndex: _t, 'aria-pressed': _p, 'aria-disabled': _d, ...words } = attributes;
  const style: CSSProperties = { transform: CSS.Translate.toString(transform), transition, ...(isDragging ? { zIndex: 1 } : {}) };
  return (
    <button ref={setNodeRef} type="button" className={`btn btn-sm btn-ghost thread-watch-name${news ? ' has-news' : ''}`} style={style} hidden={out} data-testid="thread-watch-open" data-thread-id={t.id} data-news={news ? '' : undefined}
      {...words} {...listeners} aria-expanded={open} aria-haspopup="dialog" aria-label={news ? `${name}, new` : name} title={name} onClick={(e) => onPress(t.id, e.currentTarget)}>
      <Dot on={news} /><span className="thread-watch-words">{name}</span>
    </button>
  );
}

export const ThreadWatchBar = memo(function ThreadWatchBar({ node, threads, update }: { node: string; /** The threads he watches, in his order (useWatchedThreads.ts). */ threads: readonly BarThread[]; update: WatchWrite }) {
  const root = useRef<HTMLDivElement>(null), ruler = useRef<HTMLDivElement>(null);
  const named = useCardIds();
  const ids = useMemo(() => threads.map((t) => t.id), [threads]);
  const names = useMemo(() => threads.map((t) => named(t.title)), [threads, named]);
  const [fit, setFit] = useState(threads.length);
  const opened = useWatchedOpen(), open = opened && opened.viewer === node && opened.bar === root.current ? opened : null;
  const said = names.join('\n');
  // How many keys the line has room for, by their own widths (the hidden ruler's), read as the bar or a name changes.
  useLayoutEffect(() => {
    const el = root.current, rule = ruler.current;
    if (!el || !rule || typeof ResizeObserver === 'undefined') return undefined;
    const read = () => {
      const [eye = 0, more = 0, ...keys] = [...rule.children].map((c) => (c as HTMLElement).offsetWidth);
      setFit(watchKeysThatFit(el.clientWidth, eye, more, keys));
    };
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, [said]);
  const seen = useLeanCallback((id: string) => {
    const t = threads.find((x) => x.id === id);
    if (!t || !hasWatchNews(t)) return;
    update(id, { watch_seen: true });
    forgetSight(id);
  }, [threads, update]);
  const newsOf = useLeanCallback((id: string) => { const t = threads.find((x) => x.id === id); return t ? newsSince(t) : null; }, [threads]);
  const wordsOn = useLeanCallback((id: string) => { const t = threads.find((x) => x.id === id); return !!t && newsHasWords(t); }, [threads]);
  const press = useLeanCallback((id: string, at: HTMLElement) => {
    // Written while he had it open: a press brings that up; else a second press closes it, with what he has not scrolled to still new.
    const t = threads.find((x) => x.id === id), again = open?.id === id;
    if (again && !(t && hasWatchNews(t) && t.watched?.newsAt !== open.newsAt)) { openWatched(null); return; }
    log.info('thread-watch', 'watched thread opened from the bar', { threadId: id, node });
    openWatched({ id, ...(again ? { again } : {}), viewer: node, node: t?.owner?.task_id ?? node, at, bar: root.current, pane: root.current?.closest<HTMLElement>('.session-threads-pane, [data-testid="org-rail"]') ?? null, since: newsOf(id) ?? '', newsAt: t?.watched?.newsAt, news: () => newsOf(id), words: () => wordsOn(id), seen: () => seen(id) });
  }, [open, seen, newsOf, wordsOn, node, threads]);
  // The list gone from the page (another node, another page) takes its card with it.
  useEffect(() => { const bar = root.current; return () => closeWatchedOf(bar); }, [node]);
  const sensors = useSensors(useSensor(PointerSensor, DRAG));
  const onDragEnd = useLeanCallback((e: DragEndEvent) => {
    const to = e.over ? ids.indexOf(String(e.over.id)) : -1;
    if (to < 0 || e.active.id === e.over?.id) return;
    for (const w of watchingReorder(threads, String(e.active.id), to, Date.now())) update(w.id, { watch_at: w.watch_at });
  }, [ids, threads, update]);
  if (!threads.length) return <div ref={root} className="thread-watch-bar" />;
  const n = Math.min(fit, threads.length);
  const rest = threads.slice(n);
  return (
    <div ref={root} className="thread-watch-bar" role="group" aria-label="Watching" data-testid="thread-watch-bar">
      <div ref={ruler} className="thread-watch-ruler" aria-hidden="true">
        <span className="thread-watch-eye">{ICON_EYE_FILLED}</span>
        <span className="btn btn-sm btn-ghost thread-watch-more"><Dot on={false} /><span className="thread-watch-words">+{threads.length}</span><MenuCaret /></span>
        {names.map((name, i) => <span key={ids[i]} className="btn btn-sm btn-ghost thread-watch-name"><Dot on={false} /><span className="thread-watch-words">{name}</span></span>)}
      </div>
      {n > 0 && <span className="thread-watch-eye" title="Watching" aria-hidden="true">{ICON_EYE_FILLED}</span>}
      <DndContext accessibility={SAYS} sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
        <SameOrderSortableContext items={ids} strategy={horizontalListSortingStrategy}>
          {threads.map((t, i) => <BarKey key={t.id} t={t} name={names[i]!} news={hasWatchNews(t)} open={open?.id === t.id} out={i >= n} onPress={press} />)}
        </SameOrderSortableContext>
      </DndContext>
      {rest.length > 0 && <MoreKey rest={rest} all={n === 0} names={names.slice(n)} onPick={press} />}
    </div>
  );
});

/** The ones with no room: "+3", or a round eye with the dot on it where it holds them all. */
function MoreKey({ rest, all, names, onPick }: { rest: readonly BarThread[]; all: boolean; names: readonly string[]; onPick: (id: string, el: HTMLElement) => void }) {
  const key = useRef<HTMLButtonElement>(null);
  const button = useLeanCallback(() => key.current, []);
  const { menu, buttonProps, close } = useMenuButton(button);
  const news = rest.some(hasWatchNews), says = all ? `${rest.length} watched` : `${rest.length} more watched`;
  const items = rest.map<ContextMenuItem>((t, i) => ({ key: t.id, label: names[i]!, icon: <Dot on={hasWatchNews(t)} />, title: names[i]!, onSelect: () => { if (key.current) onPick(t.id, key.current); } }));
  return (<>
    <button ref={key} type="button" className={`btn btn-ghost btn-sm ${all ? 'btn-icon thread-watch-all' : 'thread-watch-more'}${news ? ' has-news' : ''}`} data-testid="thread-watch-more" data-news={news ? '' : undefined} aria-label={news ? `${says}, new` : says} title={says} {...buttonProps} aria-haspopup="menu" aria-expanded={!!menu}>
      {all ? <>{ICON_EYE_FILLED}<Dot on={news} /></> : <><Dot on={news} /><span className="thread-watch-words">{`+${rest.length}`}</span><MenuCaret /></>}
    </button>
    {menu && <ContextMenu point={menu} anchorRef={key} ariaLabel={says} testId="thread-watch-menu" returnFocus={button()} highlightFirst={menu.keys} onClose={close} items={items} />}
  </>);
}

