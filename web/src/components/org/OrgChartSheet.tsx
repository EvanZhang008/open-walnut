/**
 * The org chart: Main and its VPs, one screen.
 *
 *   Main · CEO
 *   └ each router first (its own node beside the VPs, never under one: its area, Paused or
 *     Ready and its VP links, a click opens it), then
 *   └ one card per VP: its avatar, name, how many it has open and what it is doing, then the
 *     projects it leads (its own included) (OrgChartVp.tsx); an open card holds Open chat and
 *     its menu, an open project every task in it as a tree with each one's status icon, and a
 *     task opens beside the Org page (OrgChartProject.tsx)
 *
 * Drag a project onto another VP's card to put it under that VP (or use the move menu: a
 * right-click on it); drag it
 * onto "Own VP" to give it back. The card says what a drop would do before it happens, and
 * every change is confirmed first. No task changes project: the server only changes who
 * leads it (POST /api/v1/org/vp), and the VP that lets go sums up its work for the new one.
 * The cards are the Org page's own rows (org-chart-model.ts), so both say the same thing.
 * A click outside the sheet closes it, as × and Escape do; the move menu and the question
 * close first (the same order as Escape).
 */
import { useMemo, useRef, useState, type DragEvent } from 'react';
import { createPortal } from 'react-dom';
import type { Task } from '@open-walnut/core';
import { projectKey } from '@open-walnut/org-tree';
import { setProjectVp } from '@/api/org';
import { projectDisplayName, projectGroupKey } from '@/utils/project-display';
import { useModalOverlay } from '@/hooks/useModalOverlay';
import { usePhoneLayout } from '@/hooks/usePhoneLayout';
import { useDialogFocus } from '@/hooks/useDialogFocus';
import { useMasonryRows } from '@/hooks/useMasonryRows';
import { log } from '@/utils/log';
import { ContextMenu, type ContextMenuItem } from '@/components/common/ContextMenu';
import { orgNodeMember, topicMenuItems } from '@/components/topics/topic-entry';
import { OrgChartProject } from './OrgChartProject';
import { OrgChartCeo, OrgChartVp, pressable } from './OrgChartVp';
import { OrgLeaders } from './OrgLeaders';
import { askNewDirector } from './director-actions';
import { leaderGroups, sourcesOf } from './org-leaders';
import { useExperimental } from '@/hooks/useExperimental';
import { OrgEditableName } from './OrgEditableName';
import { OrgNodeEditor, type OrgNodeEditorMode } from './OrgNodeEditor';
import { useOrgSettings } from './useOrgSettings';
import { cardOf, ceoLine, dropPlan, nowLine, theVp, vpCards, type DropPlan, type VpCard, type VpProject } from './org-chart-model';
import type { ChannelRow } from './org-channels-model';
import '@/styles/org-chart.css';
import { ICON_CLOSE, ICON_PLUS, ICON_MORE } from '../common/Icons';
import { EmptyState } from '@/components/common/EmptyState';
import { focusStopFrom } from '@/utils/focus-walk';
import '@/styles/header-fit.css';

/** A question the sheet opens on: put `project` (a project row key) under `to`'s VP (a card key; null = its own). */
export interface ChartStart {
  project: string;
  to: string | null;
}

interface Props {
  main: ChannelRow;
  /** One row per project (OrgChannels.projects). */
  rows: readonly ChannelRow[];
  /** One row per open router (OrgChannels.routers): drawn beside the VPs, not as one. */
  routers?: readonly ChannelRow[];
  tasks: readonly Task[];
  onClose: () => void;
  /** Open a card on the Org page (a channel row's key): the page's own navigation between its
   *  nodes, not a task reference (a task in a card opens beside the page, OrgChartProject). */
  onPick: (key: string) => void;
  /** Open on this move's question (the Org list's right-click menu). */
  startWith?: ChartStart;
}

const DRAG_TYPE = 'application/x-walnut-org-project';

/** The drop zone that gives a project a dedicated VP again. */
const OWN = '__own__';

export function OrgChartSheet({ main, rows, routers = [], tasks, onClose, onPick, startWith }: Props) {
  const [panel, setPanel] = useState<HTMLDivElement | null>(null);
  // On a phone its keys take the finger's size (is-phone-layer, as every portalled layer).
  const phone = usePhoneLayout();
  const [dragKey, setDragKey] = useState<string | null>(null);
  const [overKey, setOverKey] = useState<string | null>(null);
  const [pending, setPending] = useState<DropPlan | null>(() => {
    if (!startWith) return null;
    const all = vpCards(rows);
    const p = all.flatMap((c) => c.projects).find((x) => x.key === startWith.project);
    const target = startWith.to ? all.find((c) => c.key === startWith.to) ?? null : null;
    return p && (startWith.to === null || target) ? dropPlan(all, p, target) : null;
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState('');
  const [menu, setMenu] = useState<{ project: VpProject; x: number; y: number; from: HTMLElement } | null>(null);
  // A VP card's or the CEO's own menu (card null = the CEO), and the form it opens.
  const [nodeMenu, setNodeMenu] = useState<{ card: VpCard | null; x: number; y: number; from: HTMLElement } | null>(null);
  const [editor, setEditor] = useState<OrgNodeEditorMode | null>(null);
  // What opened the form (a ⋯ or a "+ New" button): focus goes back there when it closes.
  const editorFrom = useRef<HTMLElement | null>(null);
  // A save in flight: Escape waits for its answer, which may be a refusal to show.
  const editorBusy = useRef(false);
  const openEditor = (mode: OrgNodeEditorMode, from: HTMLElement | null) => { editorFrom.current = from; setEditor(mode); };
  const closeEditor = () => {
    setEditor(null);
    const from = editorFrom.current;
    editorFrom.current = null;
    if (from?.isConnected) requestAnimationFrame(() => from.focus());
  };
  // Escape closes the innermost thing first: a menu, then the form or the question, then the sheet.
  // (This listener runs before the menu's own and stops the key, so it closes the menu too.)
  useModalOverlay(() => {
    if (menu) { setMenu(null); menu.from.focus(); return; }
    if (nodeMenu) { setNodeMenu(null); nodeMenu.from.focus(); return; }
    if (editor) { if (!editorBusy.current) closeEditor(); return; }
    if (pending) { if (!busy) cancelAsk(); return; }
    onClose();
  });
  useDialogFocus(panel, 'Org chart');
  const cards = vpCards(rows);
  const { settings, save } = useOrgSettings();
  const byId = useMemo(() => new Map(tasks.map((t) => [t.id, t] as const)), [tasks]);
  const leadersOn = useExperimental('org_leaders');
  const pick = (key: string) => { onClose(); onPick(key); };
  // A click outside the sheet: pressed and released on the backdrop itself (a press inside that
  // ends outside is a selection or a drag, not a click outside). What was open at the press
  // closes first, as Escape does: the menu (it closes itself on that press), then the question.
  const pressedOutside = useRef<{ menu: boolean; pending: boolean; editor: boolean } | null>(null);
  const pressAt = (target: EventTarget, layer: EventTarget) => {
    pressedOutside.current = target === layer ? { menu: !!menu || !!nodeMenu, pending: !!pending, editor: !!editor } : null;
    if (pressedOutside.current?.menu) { setMenu(null); setNodeMenu(null); }
  };
  const projectOf = (key: string | null) => (key ? cards.flatMap((c) => c.projects).find((p) => p.key === key) ?? null : null);
  const dragged = projectOf(dragKey);
  // The drag's project, known from dragstart on: the state above is set a tick later, and a
  // quick drop lands before it.
  const dragRef = useRef<string | null>(null);
  // The cards flow by their own height (useMasonryRows): no tall gap under a short card.
  const vpsRef = useRef<HTMLUListElement>(null);
  useMasonryRows(vpsRef);
  const planFor = (target: VpCard | null) => {
    const p = projectOf(dragRef.current ?? dragKey);
    return p ? dropPlan(cards, p, target) : null;
  };

  const ask = (plan: DropPlan | null) => {
    if (!plan) return;
    setError('');
    setPending(plan);
  };
  // The question closed unanswered: the focus goes back to the project it was about.
  const cancelAsk = () => {
    const about = pending?.project;
    setPending(null);
    if (about === undefined) return;
    panel?.querySelector<HTMLElement>(`[data-testid="org-chart-project"][data-project="${CSS.escape(projectGroupKey(about))}"] [data-testid="org-chart-project-toggle"]`)?.focus();
  };

  const apply = async () => {
    if (!pending || busy) return;
    setBusy(true);
    setError('');
    try {
      const res = await setProjectVp(pending.project, pending.vp);
      log.info('org-chart', 'project vp changed', { project: res.project, vp: res.vp, leadTaskId: res.lead?.id, moved: res.moved.length, handover: res.handover.length });
      // The VP as its card names it (the user may have named it), else its project.
      const to = cards.find((c) => projectKey(c.project) === projectKey(res.vp))?.name ?? res.vp;
      // The answer says '' for the Inbox (the /api/v1 wire): shown by its name.
      const moved = projectDisplayName(res.project);
      setDone(res.vp ? `${moved} is now under ${theVp(to)}.` : `${moved} has a dedicated VP again.`);
      setPending(null);
    } catch (err) {
      // The server's own words when it answered; a dropped connection is just "try again".
      const answered = typeof (err as { status?: unknown }).status === 'number';
      const detail = err instanceof Error ? err.message : String(err);
      log.warn('org-chart', 'project vp change failed', { project: pending.project, vp: pending.vp, error: detail });
      setError(answered ? detail : 'Try again.');
    } finally {
      setBusy(false);
    }
  };

  const onDragStart = (e: DragEvent, p: VpProject) => {
    e.stopPropagation();
    e.dataTransfer.setData(DRAG_TYPE, p.key);
    // WebKit starts a drag only with some data set.
    e.dataTransfer.setData('text/plain', p.name);
    e.dataTransfer.effectAllowed = 'move';
    dragRef.current = p.key;
    // After the event: a render inside dragstart that moves the page under the pointer makes
    // Chromium drop the drag.
    window.setTimeout(() => {
      if (dragRef.current !== p.key) return;
      setDone('');
      setDragKey(p.key);
    }, 0);
  };
  // Enter/leave fire for every child the pointer crosses, and Safari gives dragleave no
  // relatedTarget: a count per zone says when the pointer really left it.
  const depth = useRef(new Map<string, number>());
  const endDrag = () => { dragRef.current = null; depth.current.clear(); setDragKey(null); setOverKey(null); };
  const dropZone = (key: string, target: VpCard | null) => ({
    onDragEnter: (e: DragEvent) => {
      if (!planFor(target)) return;
      e.preventDefault();
      depth.current.set(key, (depth.current.get(key) ?? 0) + 1);
      if (overKey !== key) setOverKey(key);
    },
    onDragOver: (e: DragEvent) => {
      if (!planFor(target)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      if (overKey !== key) setOverKey(key);
    },
    onDragLeave: () => {
      const left = (depth.current.get(key) ?? 1) - 1;
      depth.current.set(key, left);
      if (left <= 0) setOverKey((k) => (k === key ? null : k));
    },
    onDrop: (e: DragEvent) => {
      e.preventDefault();
      const plan = planFor(target);
      endDrag();
      ask(plan);
    },
  });

  const openMenu = (project: VpProject, from: HTMLElement, point?: { x: number; y: number }) => {
    const r = from.getBoundingClientRect();
    // A right-click lands on the row: focus comes back to its name, a control that takes it.
    const back = from.matches('button') ? from : from.querySelector<HTMLElement>('[data-testid="org-chart-project-toggle"]') ?? from;
    setMenu({ project, x: point?.x ?? r.left, y: point?.y ?? r.bottom + 4, from: back });
  };
  const menuItems = (project: VpProject): ContextMenuItem[] => {
    const own = dropPlan(cards, project, null);
    const others = cards.filter((c) => dropPlan(cards, project, c));
    const items: ContextMenuItem[] = [{ key: 'head', section: true, label: `Move ${project.name} under` }];
    for (const c of others) items.push({ key: `vp:${c.key}`, label: `${c.name} VP`, onSelect: () => ask(dropPlan(cards, project, c)) });
    if (own) {
      if (others.length) items.push({ key: 'sep', divider: true });
      items.push({ key: 'own', label: 'A dedicated VP', onSelect: () => ask(own) });
    }
    if (!others.length && !own) items.push({ key: 'none', info: true, label: 'No other VP to move to' });
    return items;
  };

  const mainTask = main.contactId ? byId.get(main.contactId) : undefined;
  const openNodeMenu = (card: VpCard | null, from: HTMLElement, point?: { x: number; y: number }) => {
    const r = from.getBoundingClientRect();
    // A right-click lands on the card head: focus comes back to its ⋯, a control that takes it.
    // (Its ⋯ shows only on an open card; else its name, the card's toggle.)
    const node = from.closest('[data-testid="org-chart-vp"], .oc-ceo-wrap');
    const more = from.matches('button') ? from
      : node?.querySelector<HTMLElement>('[data-testid="org-chart-vp-menu"], [data-testid="org-chart-ceo-menu"]')
        ?? node?.querySelector<HTMLElement>('[data-testid="org-chart-vp-toggle"], [data-testid="org-chart-ceo"]');
    setNodeMenu({ card, x: point?.x ?? r.left, y: point?.y ?? r.bottom + 4, from: more ?? from });
  };
  const nodeMenuItems = (card: VpCard | null, from: HTMLElement): ContextMenuItem[] => {
    if (!card) {
      return [
        { key: 'open', label: 'Open chat', onSelect: () => pick(main.key) },
        ...topicMenuItems(orgNodeMember(main)),
        ...(mainTask ? [{ key: 'edit', label: 'Edit instructions…', onSelect: () => openEditor({ kind: 'edit', task: mainTask }, from) }] : []),
      ];
    }
    const lead = card.leadId ? byId.get(card.leadId) : undefined;
    return [
      { key: 'open', label: 'Open chat', onSelect: () => pick(card.key) },
      // Its Directors' fold opens on a name input (director-actions.ts), for a VP with none yet too.
      ...(leadersOn && card.projects.length ? [{ key: 'director', label: 'New director…', onSelect: () => askNewDirector(card.key, 'chart') }] : []),
      ...topicMenuItems(orgNodeMember(card.row)),
      {
        key: 'edit', label: 'Edit name and instructions…',
        onSelect: () => openEditor({ kind: 'edit', ...(lead ? { task: lead } : {}), project: card.project, name: card.name }, from),
      },
    ];
  };
  const nodeMore = (card: VpCard | null, label: string) => (
    <button
      type="button"
      className="btn btn-icon btn-sm oc-more"
      data-testid={card ? 'org-chart-vp-menu' : 'org-chart-ceo-menu'}
      aria-label={label}
      title={label}
      aria-haspopup="menu"
      aria-expanded={!!nodeMenu && (nodeMenu.card?.key ?? null) === (card?.key ?? null)}
      onClick={(e) => { e.stopPropagation(); openNodeMenu(card, e.currentTarget); }}
    >{ICON_MORE}</button>
  );

  const draggingUnder = dragged ? cardOf(cards, dragged.key) : undefined;
  // Shown while some VP leads a project besides its own, so a drag never moves the cards.
  const hasGroups = cards.some((c) => c.projects.some((p) => p !== c.home));
  const ownActive = !!(dragged && draggingUnder && draggingUnder.key !== dragged.key);

  const sheet = (
    <div
      className={`org-sheet-layer wn-scrim${phone ? ' is-phone-layer' : ''}`}
      data-testid="org-chart"
      // Not part of the board: a pointer here must never start the home page's drag sensors.
      onPointerDown={(e) => { e.stopPropagation(); pressAt(e.target, e.currentTarget); }}
      // WebKit sends no pointerdown for the first press after a drag, only mousedown (both come
      // for any other press, and say the same).
      onMouseDown={(e) => pressAt(e.target, e.currentTarget)}
      onClick={(e) => {
        const press = pressedOutside.current;
        pressedOutside.current = null;
        if (!press || e.target !== e.currentTarget || press.menu) return;
        // A form keeps what was typed: only its Cancel and Escape close it.
        if (press.editor) return;
        if (press.pending) { if (!busy) cancelAsk(); return; }
        onClose();
      }}
    >
      <div ref={setPanel} className="org-sheet wn-dialog" role="dialog" aria-modal="true" aria-label="Org chart" tabIndex={-1}>
        <header className="org-sheet-head wn-dialog-head" data-fit-header="" data-fit-top="">
          <div className="org-sheet-intro">
            <h2 className="pane-title org-sheet-title" data-fit-title="">Org chart</h2>
            <p className="org-sheet-hint">Drag a project onto another VP to put it under that VP. Nothing changes until you confirm.</p>
          </div>
          <button type="button" className="btn btn-icon wn-dialog-close" onClick={onClose} aria-label="Close the org chart" title="Close">{ICON_CLOSE}</button>
        </header>
        {done && <p className="oc-done" role="status" data-testid="org-chart-done">{done}</p>}

        <div className="oc-tree">
          {/* The user, above the CEO: a person, and the role the user gives themselves. */}
          <div className="oc-card oc-founder" data-testid="org-chart-founder">
            <span className="oc-person" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="8" r="4" />
                <path d="M4 21c0-4.4 3.6-7 8-7s8 2.6 8 7" />
              </svg>
            </span>
            <span className="oc-card-text">
              <span className="oc-card-name">
                <OrgEditableName value={settings.founderTitle} label="your role" onSave={(v) => save({ founderTitle: v })} className="oc-card-title" testId="org-chart-founder-title" maxLength={40} />
              </span>
              <span className="oc-card-line">You</span>
            </span>
          </div>
          <div className="oc-stem" aria-hidden="true" />
          <div className="oc-ceo-wrap" onContextMenu={(e) => { e.preventDefault(); openNodeMenu(null, e.currentTarget as HTMLElement, { x: e.clientX, y: e.clientY }); }}>
            <OrgChartCeo main={main} line={ceoLine(cards)} onOpenChat={() => pick(main.key)} more={nodeMore(null, 'More for the CEO')} />
          </div>
          <div className="oc-stem" aria-hidden="true" />
          {hasGroups && (
            <div
              className={`oc-own${ownActive ? ' is-active' : ''}${overKey === OWN ? ' is-over' : ''}`}
              data-testid="org-chart-own"
              {...dropZone(OWN, null)}
            >
              {overKey === OWN ? planFor(null)?.hint
                : ownActive ? `Drop here to create a dedicated VP for ${dragged!.name}`
                  : 'Drag a project here to create a dedicated VP for it'}
            </div>
          )}
          {cards.length === 0 && routers.length === 0 && (
            <EmptyState size="pane" title="No open work yet" hint="Ask the CEO to start something, or make a VP or a project here." testId="org-chart-empty" />
          )}
          <ul ref={vpsRef} className="oc-vps" data-testid="org-chart-vps">
            {cards.map((c) => {
              const plan = dragged ? planFor(c) : null;
              const over = overKey === c.key && !!plan;
              const single = c.projects.length === 1;
              const home = c.home;
              return (
                <OrgChartVp
                  key={c.key}
                  card={c}
                  className={`oc-vp${over ? ' is-over' : ''}${dragged && plan ? ' can-drop' : ''}${dragKey === c.key && single ? ' is-dragging' : ''}`}
                  zone={dropZone(c.key, c)}
                  draggable={!c.vpOnly}
                  onDragStart={(e) => onDragStart(e, home)}
                  onDragEnd={endDrag}
                  onContextMenu={(from, point) => openNodeMenu(c, from, point)}
                  onOpenChat={() => pick(c.key)}
                  line={nowLine(c.projects, byId)}
                  more={nodeMore(c, `More for ${theVp(c.name)}`)}
                  {...(leadersOn ? { leaders: <OrgLeaders groups={leaderGroups(sourcesOf(c.projects), byId)} projects={c.projects} showProjects={settings.directorsShowProjects !== false} vpKey={c.key} vpName={c.name} onLeave={onClose} /> } : {})}
                >
                  <ul className="oc-projects" data-testid="org-chart-projects" aria-label={`Projects ${theVp(c.name)} leads`} hidden={c.projects.length === 0}>
                    {c.projects.map((p) => (
                      <OrgChartProject
                        key={p.key}
                        project={p}
                        tasks={byId}
                        dragging={dragKey === p.key}
                        onDragStart={onDragStart}
                        onDragEnd={endDrag}
                        onLeave={onClose}
                        onMove={(from: HTMLElement, point?: { x: number; y: number }) => openMenu(p, from, point)}
                      />
                    ))}
                  </ul>
                  {over && <div className="oc-hint" data-testid="org-chart-hint">{plan!.hint}</div>}
                </OrgChartVp>
              );
            })}
            {/* The routers after the VPs: they sit beside the VPs, never among them, and fill the short columns. */}
            {routers.map((r) => (
              <li key={r.key} className="oc-vp oc-router" data-testid="org-chart-router" data-key={r.key}>
                <div className="oc-card-btn" data-testid="org-chart-router-open" title={`Open ${r.name}`} {...pressable(() => pick(r.key))}>
                  <span className="oc-card-main">
                    <span className="oc-card-headline">
                      <span className="oc-card-title wn-title" data-testid="org-chart-router-name">{r.name}</span>
                      <span className="badge oc-role">Router</span>
                    </span>
                    <span className="oc-doing wn-title" data-testid="org-chart-router-line">{r.latest}</span>
                  </span>
                </div>
              </li>
            ))}
            <li className="oc-vp-new" data-testid="org-chart-new">
              <button type="button" className="btn btn-sm" data-testid="org-chart-new-vp" onClick={(e) => openEditor({ kind: 'new-vp' }, e.currentTarget)}>{ICON_PLUS}New VP</button>
              <button type="button" className="btn btn-sm" data-testid="org-chart-new-project" onClick={(e) => openEditor({ kind: 'new-project' }, e.currentTarget)}>{ICON_PLUS}New project</button>
            </li>
          </ul>
        </div>

        {editor && (
          <OrgNodeEditor mode={editor} onClose={closeEditor} onBusy={(b) => { editorBusy.current = b; }} onDone={(message) => { closeEditor(); setDone(message); }} />
        )}
        {pending && (
          <div className="oc-confirm-layer">
            <div
              className="oc-confirm wn-dialog"
              role="alertdialog"
              aria-modal="true"
              aria-label={pending.title}
              data-testid="org-chart-confirm"
              // Tab stays in the question: the chart behind it (its ×) is not reachable until it is answered.
              onKeyDown={(e) => {
                if (e.key !== 'Tab') return;
                const btns = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
                const i = btns.indexOf(document.activeElement as HTMLButtonElement);
                e.preventDefault();
                focusStopFrom(btns, e.shiftKey ? (i < 0 ? -1 : i - 1) : i + 1, e.shiftKey);
              }}
            >
              <h3 className="app-modal-title oc-confirm-title">{pending.title}</h3>
              <ul className="oc-confirm-lines">
                {pending.lines.map((l) => <li key={l}>{l}</li>)}
              </ul>
              {error && <p className="oc-confirm-error" role="alert" data-testid="org-chart-error">Not changed. {error}</p>}
              <div className="oc-confirm-actions wn-dialog-foot">
                <button type="button" className="btn btn-sm btn-ghost" onClick={cancelAsk} disabled={busy}>Cancel</button>
                <button aria-busy={busy ? true : undefined} type="button" className="btn btn-sm btn-primary" data-testid="org-chart-apply" onClick={() => { void apply(); }} disabled={busy} autoFocus>
                  {busy ? 'Working…' : pending.confirm}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
      {menu && (
        <ContextMenu
          point={{ x: menu.x, y: menu.y }}
          items={menuItems(menu.project)}
          onClose={() => setMenu(null)}
          returnFocus={menu.from}
          testId="org-chart-move-menu"
        />
      )}
      {nodeMenu && (
        <ContextMenu
          point={{ x: nodeMenu.x, y: nodeMenu.y }}
          items={nodeMenuItems(nodeMenu.card, nodeMenu.from)}
          onClose={() => setNodeMenu(null)}
          returnFocus={nodeMenu.from}
          testId="org-chart-node-menu"
        />
      )}
    </div>
  );
  return createPortal(sheet, document.body);
}
