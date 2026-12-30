/**
 * The launch bar's last row, directly above the composer:
 *   [Folder/Host: walnut · Local] [Project: Walnut] More
 *
 * Both carry a label, since a bare value does not explain itself. The folder
 * pill asks the one real question, where the session runs, host included. The
 * project is not asked: it follows the folder, so the row only states it once
 * there is one, and a project Start will create reads "New project: x". Changing
 * it lives in More (the chip opens that menu); a draft without More (a bound or
 * repair draft) opens the project list straight from the chip, and a bound
 * draft's pick moves its existing task right away, since its launch never
 * refiles it. A fork's folder and project are facts, so both render disabled.
 */
import { useEffect, useRef, useState, type RefObject } from 'react';
import { ProjectPickerFlyout } from '@/components/tasks/TaskKebabMenu';
import { serverNow, useHostStatus, useHostStatusHydration } from '@/hooks/useHostStatus';
import { hostDotOf } from '@open-walnut/host-problem';
import { HostStatusDot } from './path-selector/HostStatusDot';
import { CLOUD_BOX_ALIAS, hostDisplayLabel, localHostLabel } from '@/utils/host-display-label';
import { useServerPlatform } from '@/hooks/useHostDisplayLabel';
import type { DraftColumn } from './draft-column';
import { homeFolderWords, shownFolderName } from '@/utils/home-folder';
import type { DraftDecisionMenu } from './DraftDecisionRow';
import { DRAFT_MENU_OWNER_ATTR, menuTriggerProps } from './DraftDecisionRow';
import type { DraftProjectChipModel } from './draft-project-chip';
import '@/styles/draft-launch-pills.css';
import { MenuCaret } from '@/components/controls';

function AiBadge({ on }: { on: boolean }) {
  return on ? <span className="draft-ai-badge" aria-label="AI suggested">✦</span> : null;
}

export function DraftFolderPill({ draft, pillRef, pickerOpen, ai, onOpenPicker, emptyFolder, pod }: {
  draft: DraftColumn;
  pillRef: RefObject<HTMLButtonElement | null>;
  pickerOpen: boolean;
  ai: boolean;
  onOpenPicker: () => void;
  /** What the pill says with no folder picked, where a start without one is fine (the browser
   *  extension's New task runs in the task's own directory). Absent: a folder is asked for. */
  emptyFolder?: string;
  /** It runs in a Kubernetes pod of its own made from this folder's repository (draft-pod.ts). `full`: none opens now, so it starts on the folder's machine. */
  pod?: { label: string; line: string; full: boolean };
}) {
  const isFork = !!draft.forkOf;
  useServerPlatform();
  const status = useHostStatus(draft.host);
  const hydration = useHostStatusHydration();
  const hostName = hostDisplayLabel(draft.host, status?.label, draft.hostLabel);
  // The picker tab's own verdict and sentence (hostDotOf), so the two never disagree.
  const hostDot = draft.host
    ? hostDotOf(status, { hydrating: hydration === 'never' || hydration === 'pending', now: serverNow(), label: hostName })
    : null;
  const dot = hostDot?.kind ?? 'unknown';
  const saysSomething = !!hostDot && ['warn', 'failed', 'off', 'connecting', 'checking'].includes(dot);
  const cls = `btn btn-sm session-action-chip draft-folder-pill${pickerOpen ? ' session-action-chip-active' : ''}${ai ? ' session-action-chip-ai' : ''}`;
  let title: string;
  if (isFork) title = `A fork continues the source session, so it runs in its folder: ${draft.cwd}`;
  else if (!draft.cwd) title = emptyFolder
    ? 'With no folder picked, the task works in a folder of its own. Pick one to run it in a folder of yours, on this machine or a remote host'
    : 'Pick the folder this session runs in, on this machine or a remote host';
  else {
    // An SSH alias that differs from its label is worth knowing; the cloud box's alias is internal.
    const alias = draft.host && draft.host !== CLOUD_BOX_ALIAS && hostName !== draft.host ? ` (alias ${draft.host})` : '';
    const lines = [`Folder: ${draft.cwd}`, `Host: ${draft.host ? hostName : localHostLabel()}${alias}`];
    if (ai) lines.push('Walnut picked this folder from what you typed.');
    // A host with something to say: the same one sentence as its picker tab.
    if (pod) lines.push(`Runs in: ${pod.label}. ${pod.line}. Pick a machine in the picker to run it there instead.`);
    title = saysSomething ? hostDot!.title : lines.join('\n');
  }
  return (
    // OPEN-only, never a toggle (matches the chat launcher pill): the picker's
    // own document-level mousedown closer has already fired by the time this
    // click runs, so a toggle would read the freshly-closed state and re-open.
    <button
      ref={pillRef}
      type="button"
      className={cls}
      onClick={isFork ? undefined : onOpenPicker}
      disabled={isFork}
      aria-haspopup={isFork ? undefined : 'dialog'}
      aria-expanded={isFork ? undefined : pickerOpen}
      title={title}
      aria-label={draft.cwd ? `Folder and host: ${draft.cwd} on ${pod?.label ?? hostName}. Change` : emptyFolder ? `Folder: ${emptyFolder}. Choose folder and host` : 'Choose folder and host'}
    >
      {draft.cwd ? (
        <>
          {/* The spaces are text for copy and specs; flex drops them visually. */}
          <span className="draft-pill-key">Folder/Host:</span>{' '}
          <span className="draft-pill-name btn-value">{homeFolderWords(shownFolderName(draft.cwd, draft.host))}</span>{' '}
          <span className="draft-pill-host" data-testid={pod ? 'draft-pill-pod' : undefined}>· {!pod ? hostName : pod.full ? `${pod.label} is full, starts on ${hostName}` : pod.label}</span>
          {saysSomething && <HostStatusDot dot={hostDot!} host={draft.host ?? undefined} className="draft-pill-dot" />}
        </>
      ) : emptyFolder ? (
        <>
          <span className="draft-pill-key">Folder:</span>{' '}
          <span className="draft-pill-name btn-value">{emptyFolder}</span>
        </>
      ) : 'Choose folder and host…'}
      <AiBadge on={ai} />
      {!isFork && <MenuCaret />}
    </button>
  );
}

export function DraftProjectChip({ chip, menu, project, onPick }: {
  chip: DraftProjectChipModel;
  /** The draft menu: required when `chip.action === 'menu'`. */
  menu?: DraftDecisionMenu;
  /** The value the flyout ticks ('' = Inbox). */
  project: string;
  /** A pick from the direct flyout (`chip.action === 'flyout'`). */
  onPick: (project: string) => void;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  const [flyoutOpen, setFlyoutOpen] = useState(false);
  // The flyout owns no outside closer (its usual host is a kebab menu that has
  // one), so the chip does, exempting the flyout's own portal.
  useEffect(() => {
    if (!flyoutOpen) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Element | null;
      if (ref.current?.contains(t)) return;
      if (t?.closest?.('.task-kebab-project-flyout')) return;
      setFlyoutOpen(false);
    };
    // Window capture, consumed: this Escape closes the list and nothing else
    // (the page's own Escape would also clear the focused task).
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      setFlyoutOpen(false);
      ref.current?.focus({ preventScroll: true });
    };
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [flyoutOpen]);

  const viaMenu = chip.action === 'menu' && !!menu;
  const menuActive = viaMenu && menu.anchor !== null && menu.anchor === ref.current;
  const active = menuActive || flyoutOpen;
  const cls = ['btn', 'btn-sm', 'session-action-chip', 'draft-project-chip'];
  if (chip.isNew) cls.push('draft-project-chip-new');
  if (chip.ai) cls.push('session-action-chip-ai');
  if (active) cls.push('session-action-chip-active');
  return (
    <>
      <button
        ref={ref}
        type="button"
        className={cls.join(' ')}
        {...(viaMenu ? { [DRAFT_MENU_OWNER_ATTR]: menu.ownerId } : {})}
        disabled={chip.action === 'none'}
        title={chip.title}
        aria-haspopup={viaMenu ? 'dialog' : 'listbox'}
        aria-expanded={active}
        // WebKit (the Mac app) blurs the composer on a button mousedown even
        // though the button never takes focus; the caret must stay put.
        {...(chip.action === 'none' ? {}
          : viaMenu ? menuTriggerProps(menu!)
          : { onClick: () => setFlyoutOpen((o) => !o) })}
      >
        <span className="draft-pill-key">
          {chip.isNew ? <>New project<span className="draft-pill-key-more"> (auto-created)</span>:</> : chip.key}
        </span>{' '}
        <span className="draft-pill-name btn-value">{chip.name}</span>
        <AiBadge on={chip.ai} />
        {chip.action !== 'none' && <MenuCaret />}
      </button>
      {flyoutOpen && (
        <ProjectPickerFlyout
          open
          anchorRef={ref}
          current={project}
          onPick={(name) => { if (name !== project) onPick(name); }}
          onClose={() => setFlyoutOpen(false)}
          // UPWARD like the folder picker beside it: both live at the column's
          // bottom, and one row opening two directions reads broken.
          preferSide="up"
        />
      )}
    </>
  );
}

/** The narrow layout's forced wrap point (CSS shows it under 421px). */
export function DraftPillsBreak() {
  return <span className="draft-pills-break" aria-hidden="true" />;
}
