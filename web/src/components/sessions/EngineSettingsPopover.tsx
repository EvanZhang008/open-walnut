/**
 * Engine settings popover for ONE session: the rows a running session reads,
 * a write-scope switch (the engine's own default layer, or this project only),
 * and every sentence about where a value comes from and where a save lands.
 *
 * Shape rules, each one a design decision recorded in the slice spec:
 * - A dialog, not a menu. Rows hold native <select>s whose popup produces
 * pointer events a role=menu closer would take as "outside"; this root has
 * an explicit Close and an outside closer that only reacts to a pointerdown
 * whose target is outside the root.
 * - Fixed height (min(720px, the space above the composer)), flex column, and
 * ONLY the rows area scrolls. The placement hook measures the root's
 * scrollHeight, which never changes when the inner scroller's content does,
 * so the skeleton, the dense list, a filtered list and the empty state all
 * keep the same height and the same top. Inside, the chrome is kept
 * lean: the rows get more than half of the box at 1280x800.
 * - Opening asks for the remembered scope on its FIRST request when the
 * session's cwd is known (one round trip, not two); the memory is per
 * engine + host + cwd and only ever written after that engine's view said
 * the project layer exists, so a session without a cwd never sends
 * scope=project, and a first load that still answers 400 falls back
 * to the default scope and forgets the memory.
 * - Focus returns to the "+" button only for Escape, Close and opening a
 * settings file. An outside pointerdown leaves focus where the user clicked,
 * after blurring the active element so an uncommitted text draft is
 * committed before the node unmounts.
 */
import {
  useCallback, useEffect, useId, useRef, useState,
  type CSSProperties, type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { LOCAL_HOST, type EngineSettingsWriteScope } from '@/api/engine-settings';
import { useMenuPlacement } from '@/hooks/useMenuPlacement';
import { useOverlayLayer } from '@/hooks/useOverlayLayer';
import { usePhoneLayout } from '@/hooks/usePhoneLayout';
import { findItem, sessionsGroup } from '@/hooks/engine-settings-model';
import {
  aboutScopeLine, dialogAriaLabel, hostLabel, scopeUnavailableReason, shortenCwd, splitCwdShort,
} from '@/utils/engine-settings-copy';
import { log } from '@/utils/log';
import { committedValueOf, focusInside, isTextEntry, keyTargetOf, quietFocus, refocusAfterSave, visibleFocusable } from './engine-settings-popover-focus';
import {
  EngineSettingsFilterBar,
  EngineSettingsFooter,
  EngineSettingsRowsArea,
  EngineSettingsScopeNotes,
} from './EngineSettingsPopoverBody';
import { AboutButton, ScopeLockIcon } from './EngineSettingsPopoverChrome';
import { ICON_CLOSE } from '@/components/common/Icons';
import { SegmentedControl, type SegmentedOption } from '@/components/controls';
import { useScopedEngineSettings } from './engine-settings-scope-memory';
import '@/styles/engine-settings.css';
import '@/styles/engine-settings-popover.css';
import '@/styles/engine-settings-popover-rows.css';
import '@/styles/engine-settings-popover-footer.css';
import { hasActiveModalOverlay } from '@/hooks/useModalOverlay';
import { useServerPlatform } from '@/hooks/useHostDisplayLabel';
import { focusStopFrom } from '@/utils/focus-walk';

export type EngineSettingsCloseReason = 'escape' | 'close' | 'outside' | 'link' | 'anchor-lost';

export interface EngineSettingsPopoverProps {
  sessionId: string;
  engine: string;
  /** Product label of the engine ("Claude Code", "Codex"); the view's own name is shorter. */
  displayName: string;
  host: string | undefined;
  cwd: string | undefined;
  anchorRef: RefObject<HTMLElement | null>;
  /** When set, the popover's bottom edge clears this box instead of the anchor's row (useEngineSettingsEntry decides). */
  composerRef?: RefObject<HTMLElement | null>;
  open: boolean;
  onClose: (reason: EngineSettingsCloseReason) => void;
  /** Local host only: a file path in the Files list opens the panel's Files view. */
  onOpenPath?: (path: string) => void;
}

const DRAFT_GUARD_SENTENCE = 'Press Enter to save the value first, or Escape to discard.';
const DRAFT_GUARD_MS = 3000;

export function EngineSettingsPopover(props: EngineSettingsPopoverProps) {
  useServerPlatform();
  // On a phone the popover is a phone layer: its keys hang on body, outside the shell's 44 px rule.
  const phone = usePhoneLayout();
  const { sessionId, engine, displayName, host, cwd, anchorRef, composerRef, open, onClose, onOpenPath } = props;
  const rootRef = useRef<HTMLDivElement>(null);
  const rowsRef = useRef<HTMLDivElement>(null);
  const filterRef = useRef<HTMLInputElement>(null);
  const reasonId = useId();

  const [filter, setFilter] = useState('');
  const [draftGuard, setDraftGuard] = useState<string | null>(null);
  // The scope memory owns the scope and the load for it (engine-settings-scope-memory.ts).
  const { scope, pick: rememberScope, settings } = useScopedEngineSettings({ sessionId, engine, host, cwd, open });
  const { view, loading, refreshing, loadError, banner, savingKeys, lastWrite } = settings;

  /**: how the user last drove the dialog; a save that lands after a mouse action moves focus without a ring. */
  const modalityRef = useRef<'pointer' | 'keyboard'>('pointer');
  /** `exists` per file id when the popover opened: a flip to true reads "created just now". */
  const existedAtOpenRef = useRef<Map<string, boolean> | null>(null);
  /** The first visible row before a scope switch and its offset from the scroller's top; restored after the new view paints. */
  const restoreRowRef = useRef<{ key: string; offset: number } | null>(null);
  /** A guarded pointerdown still produces a click; that click must not switch the scope. */
  const suppressClickRef = useRef(false);
  const guardTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** The last row control that had the focus: a save that disables it leaves the user's keys for it (keyTargetOf). */
  const lastControlRef = useRef<HTMLElement | null>(null);
  /** Escape stepped out of a select to the dialog: a save that finishes after it leaves the focus there. */
  const steppedOutRef = useRef(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const close = useCallback((reason: EngineSettingsCloseReason) => { onCloseRef.current(reason); }, []);
  // edgeOverflow 'clamp': from the rightmost column's "+" the 620px box
  // does not fit start-aligned; the hook's default would flip it right-aligned
  // at the anchor, over the neighbouring column. Clamping to the viewport edge
  // keeps it over the session it belongs to. The bottom edge clears the
  // composer BOX while the owner passes it (a short draft: the textarea stays
  // clickable and that click is the outside click that closes the popover and
  // lands the caret); a tall draft would squeeze the rows, so the owner
  // then withholds the box and the bottom sits on the "+" row.
  const placement = useMenuPlacement(open, anchorRef, rootRef, {
    preferSide: 'up', align: 'start', edgeOverflow: 'clamp', verticalAnchorRef: composerRef, margin: 12, minHeight: 320,
    onAnchorLost: () => close('anchor-lost'),
  });
  /** "About these settings" is an overlay over the rows: opening it moves neither the filter nor the rows. */
  const [aboutOpen, setAboutOpen] = useState(false);
  const aboutButtonRef = useRef<HTMLButtonElement>(null);
  const aboutId = useId();

  const effectiveCwd = view?.cwd ?? cwd ?? '';
  const cwdShort = effectiveCwd ? shortenCwd(effectiveCwd) : '';
  const cwdParts = splitCwdShort(cwdShort);
  const hostText = hostLabel(host);
  const saving = savingKeys.length > 0;
  const projectAvailable = view?.projectScopeAvailable ?? false;
  const switchLocked = saving || loadError?.phase === 'initial' || (!view && !loadError);
  const group = sessionsGroup(view);
  const dataState = loadError ? 'error' : !view ? 'loading' : view.groups.every((g) => g.items.length === 0) ? 'empty' : 'ready';

  // Reset per open (the scope itself is the memory hook's): the filter empty,
  // the file baseline taken from the first answer.
  useEffect(() => {
    if (open) return;
    setFilter('');
    setDraftGuard(null);
    setAboutOpen(false);
    existedAtOpenRef.current = null;
  }, [open]);

  useEffect(() => {
    if (view && !existedAtOpenRef.current) existedAtOpenRef.current = new Map(view.files.map((f) => [f.id, f.exists]));
  }, [view]);

  useEffect(() => {
    if (!lastWrite) return;
    log.info('settings', 'engine settings save landed from session popover', {
      sessionId, engine, key: lastWrite.key, scope: lastWrite.scope, changed: lastWrite.result.changed.join(','),
    });
  }, [lastWrite, sessionId, engine]);

  // The scroller keeps the first visible row where it was across a scope switch
  //by DELTA, so a row that started 80px above the fold stays 80px
  // above it and only the rows' own new "Saves to" lines move content.
  useEffect(() => {
    const remembered = restoreRowRef.current;
    const rows = rowsRef.current;
    if (!remembered || !rows || !view || view.scope !== scope) return;
    restoreRowRef.current = null;
    const row = rows.querySelector<HTMLElement>(`.engine-settings-popover-row[data-key="${CSS.escape(remembered.key)}"]`);
    if (!row) return;
    const offsetNow = row.getBoundingClientRect().top - rows.getBoundingClientRect().top;
    rows.scrollTop += offsetNow - remembered.offset;
  }, [view, scope]);

  const showGuard = useCallback(() => {
    setDraftGuard(DRAFT_GUARD_SENTENCE);
    if (guardTimerRef.current) clearTimeout(guardTimerRef.current);
    guardTimerRef.current = setTimeout(() => setDraftGuard(null), DRAFT_GUARD_MS);
  }, []);
  useEffect(() => () => { if (guardTimerRef.current) clearTimeout(guardTimerRef.current); }, []);

  const pickScope = useCallback((next: EngineSettingsWriteScope) => {
    if (next === scope || switchLocked) return;
    if (next === 'project' && !projectAvailable) return;
    const rows = rowsRef.current;
    restoreRowRef.current = null;
    if (rows) {
      const top = rows.getBoundingClientRect().top;
      const first = Array.from(rows.querySelectorAll<HTMLElement>('.engine-settings-popover-row'))
        .find((el) => el.getBoundingClientRect().bottom > top + 1);
      if (first?.dataset.key) restoreRowRef.current = { key: first.dataset.key, offset: first.getBoundingClientRect().top - top };
    }
    settings.clearLastWrite();
    rememberScope(next);
    log.info('settings', 'engine settings popover scope switched', { sessionId, engine, scope: next });
  }, [scope, switchLocked, projectAvailable, settings, rememberScope, sessionId, engine]);

  /**: a text draft the user has not committed must not be swept into the old scope by the blur a click causes. */
  const onScopePointerDown = useCallback((e: ReactPointerEvent) => {
    suppressClickRef.current = false;
    const active = document.activeElement;
    if (!isTextEntry(active) || !rootRef.current?.contains(active)) return;
    const committed = committedValueOf(active, (key) => findItem(view, key)?.value);
    if (committed === undefined || active.value === committed) return;
    e.preventDefault();
    suppressClickRef.current = true;
    showGuard();
  }, [view, showGuard]);

  // A segment is a label over a hidden radio: its mouse press focuses the label and its click
  // focuses and checks the radio (label activation). Both would blur the draft into the old scope,
  // so a guarded press cancels them before the segment sees them.
  const onScopeMouseDown = useLeanCallback((e: ReactMouseEvent) => {
    if (suppressClickRef.current) e.preventDefault();
  }, []);
  const onScopeClickCapture = useLeanCallback((e: ReactMouseEvent) => {
    if (!suppressClickRef.current) return;
    suppressClickRef.current = false;
    e.preventDefault();
    e.stopPropagation();
  }, []);

  const placed = placement !== null;
  // Focus lands on the dialog itself so a screen reader announces its name.
  useEffect(() => {
    if (open && placement) rootRef.current?.focus({ preventScroll: true });
  }, [open, placed]);

  const returnFocusAndClose = useCallback((reason: EngineSettingsCloseReason) => {
    const anchor = anchorRef.current;
    close(reason);
    anchor?.focus({ preventScroll: true });
  }, [anchorRef, close]);

  // One overlay layer for Escape and the outside press. The anchor is NOT exempt and the click
  // goes through: a press on "+" closes this and the click that follows opens the menu, one state
  // flip each (the composer's textarea takes its caret the same way). Escape steps out one thing at
  // a time: the About overlay, a focused native select (its popup, when open, took the key before
  // the page; a select a save disabled under him counts: keyTargetOf), the filter's text, and only
  // then the popover. A row's input whose Escape has work of
  // its own (discard a typed draft, close the "Custom..." box: EngineSettingRows) keeps the key:
  // `closeOnEscape` is read when the key is pressed, so the layer lets that one through to it. The
  // layer listens on the window, so a key pressed while focus fell to <body> (a saving row disables
  // its <fieldset>) still closes it. Tab stays the root's own (visibleFocusable, below).
  const rowOwnsEscape = (): boolean => {
    const el = document.activeElement;
    if (!isTextEntry(el) || !rootRef.current?.contains(el)) return false;
    if (el.classList.contains('engine-setting-custom')) return true;
    if (!el.closest('.engine-settings-popover-row')) return false;
    const committed = committedValueOf(el, (key) => findItem(view, key)?.value);
    return committed === undefined || el.value !== committed;
  };
  useOverlayLayer({
    open,
    refs: [rootRef],
    closeOnEscape: () => !rowOwnsEscape(),
    trapFocus: false,
    passOutsideClick: true,
    onEscape: (e) => {
      const root = rootRef.current;
      const target = root ? keyTargetOf<Element>(root, document.activeElement, lastControlRef.current, document.body) : e.target as Element;
      if (aboutOpen) { setAboutOpen(false); aboutButtonRef.current?.focus(); return true; }
      if (target instanceof HTMLSelectElement) {
        target.blur();
        root?.focus({ preventScroll: true });
        steppedOutRef.current = true;
        return true;
      }
      if (target === filterRef.current && filter) { setFilter(''); return true; }
      return false;
    },
    onClose: (reason) => {
      if (reason === 'escape') { returnFocusAndClose('escape'); return; }
      (document.activeElement as HTMLElement | null)?.blur?.();
      requestAnimationFrame(() => close('outside'));
    },
  });

  // A saving row disables its <fieldset>; Chromium then drops focus to
  // <body> with no event, and a key pressed there never reaches the root's own
  // handler. Two answers. (a) Tab pressed while focus is outside the dialog
  // re-enters it (Escape there is the layer's, above).
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const root = rootRef.current;
      // A dialog opened over the popover (an approval) takes the keys first.
      if (e.key !== 'Tab' || !root || focusInside(root) || hasActiveModalOverlay()) return;
      const stops = visibleFocusable(root);
      if (stops.length === 0) return;
      e.preventDefault();
      focusStopFrom(stops, e.shiftKey ? -1 : 0, e.shiftKey);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open]);

  // (b) When a save finishes and focus is not on a control, put it on that row's
  // control. "Not on a control" includes the dialog ROOT: WebKit does
  // not focus a button on click, so after a mouse toggle the root, focused at
  // open, is still the active element and a keyboard user would Tab from the top.
  // Never from where he put it: a control, the root after an Escape out of a select, or outside
  // the dialog (refocusAfterSave).
  // (c) The footer may have grown with that answer (a three-line saved sentence,
  // a failed save's banner) and the rows area shrinks from the bottom: the row
  // the user just acted on is scrolled back into view so its control never
  // disappears under the status slot.
  // (d) After a mouse action the focus move is silent: the control gets
  // a class that hides its ring until the keyboard is used or it blurs.
  const prevSavingRef = useRef<readonly string[]>([]);
  useEffect(() => {
    const finished = prevSavingRef.current.filter((k) => !savingKeys.includes(k));
    prevSavingRef.current = savingKeys;
    const root = rootRef.current;
    if (!open || finished.length === 0 || !root) return;
    const key = finished[finished.length - 1];
    const row = rowsRef.current?.querySelector<HTMLElement>(`.engine-settings-popover-row[data-key="${CSS.escape(key)}"]`);
    if (row) requestAnimationFrame(() => row.scrollIntoView({ block: 'nearest' }));
    const active = document.activeElement;
    const at = !active || active === document.body ? 'page' : active === root ? 'dialog' : root.contains(active) ? 'control' : 'elsewhere';
    if (!refocusAfterSave(at, steppedOutRef.current)) return;
    const control = row
      ? visibleFocusable(row)[0] ?? row.querySelector<HTMLElement>('[role="switch"], select, input, button') ?? undefined
      : undefined;
    if (control && modalityRef.current === 'pointer') quietFocus(control);
    (control ?? root).focus({ preventScroll: true });
  }, [savingKeys, open]);

  const onRootKeyDown = useCallback((e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'Tab' || !rootRef.current) return;
    const focusable = visibleFocusable(rootRef.current);
    if (focusable.length === 0) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (e.shiftKey && (document.activeElement === first || document.activeElement === rootRef.current)) {
      e.preventDefault(); focusStopFrom(focusable, -1, true);
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault(); focusStopFrom(focusable, 0, false);
    }
  }, []);

  // Opening a settings file in the panel's Files view is leaving the popover.
  const onOpenFilePath = useCallback((path: string) => {
    onOpenPath?.(path);
    close('link');
  }, [onOpenPath, close]);

  if (!open) return null;
  const projectLockedReason = view && !projectAvailable ? scopeUnavailableReason({ cwd: view.cwd, displayName }) : null;
  const scopeTitle = saving ? 'Wait for the current save to finish' : undefined;
  // One Tab stop for the radiogroup (the checked option); the arrows move
  // between the options (SegmentedControl). An unavailable side wears a lock
  // glyph and its reason as the tooltip, so it reads as "cannot be picked"
  // before a click, not as "merely unselected".
  const scopeOption = (value: EngineSettingsWriteScope, label: string): SegmentedOption<EngineSettingsWriteScope> => {
    const unavailable = value === 'project' && !!view && !projectAvailable;
    return {
      value,
      label: unavailable ? <><ScopeLockIcon />{label}</> : label,
      disabled: unavailable,
      className: `engine-settings-scope-option${unavailable ? ' is-unavailable' : ''}`,
      data: { 'data-scope': value },
      describedBy: unavailable ? reasonId : undefined,
      title: unavailable ? projectLockedReason ?? undefined : scopeTitle,
    };
  };

  return createPortal(
    <div
      ref={rootRef}
      className={`engine-settings-popover wn-overlay${phone ? ' is-phone-layer' : ''}`}
      role="dialog"
      tabIndex={-1}
      data-testid="engine-settings-popover"
      data-scope={scope}
      data-state={dataState}
      aria-label={dialogAriaLabel(displayName, cwdShort, hostText, view?.appliesOn)}
      aria-busy={loading || undefined}
      onFocus={(e) => {
        if (e.target === rootRef.current) return;
        steppedOutRef.current = false;
        lastControlRef.current = e.target.closest('.engine-settings-popover-row') ? e.target : null;
      }}
      onPointerDownCapture={() => { modalityRef.current = 'pointer'; steppedOutRef.current = false; }}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDownCapture={() => { modalityRef.current = 'keyboard'; }}
      onKeyDown={onRootKeyDown}
      style={{
        top: placement?.top,
        right: placement?.right,
        visibility: placement ? undefined : 'hidden',
        ['--menu-max-height' as string]: placement ? `${placement.maxHeight}px` : undefined,
      } as CSSProperties}
    >
      <header className="engine-settings-popover-header">
        <div className="engine-settings-popover-heading">
          <h2 className="engine-settings-popover-title">{displayName} settings</h2>
          {/* The subtitle has the whole width, and the last segment (the
              repo) never shrinks: the head is what the ellipsis eats. */}
          <div className="engine-settings-popover-subtitle" title={effectiveCwd || undefined}>
            <span className="engine-settings-subtitle-head">{hostText}{cwdShort ? ` · ${cwdParts.head}` : ''}</span>
            {cwdShort && <span className="engine-settings-subtitle-tail">{cwdParts.tail}</span>}
          </div>
        </div>
      </header>
      {/* The engine's note (view.note) plus the group's help as an overlay
          over the rows, never in the flow: the filter and the rows keep their
          place when it opens. Its first line names the file the switch's
          current position writes, so the note cannot contradict it. */}
      {aboutOpen && view && (
        <div className="engine-settings-about-panel" id={aboutId} role="region" aria-label="About these settings">
          <p className="engine-settings-about-scope" data-testid="engine-settings-about-scope">
            {aboutScopeLine(scope, displayName, hostText, cwdShort, view.files, view.cwd)}
          </p>
          {group?.help && <p className="engine-settings-group-help">{group.help}</p>}
          {view.note && <p className="engine-settings-about-body">{view.note}</p>}
          <button type="button" className="btn btn-sm engine-settings-about-close" onClick={() => { setAboutOpen(false); aboutButtonRef.current?.focus(); }}>
            Done
          </button>
        </div>
      )}
      <div className="engine-settings-popover-scope-block">
        <div className="engine-settings-scope-row">
          <span className="engine-settings-scope-label" aria-hidden>Save changes to</span>
          {/* The press guard runs before the segment's own press and click (onScopePointerDown). */}
          <span
            className="engine-settings-scope-press"
            onPointerDownCapture={onScopePointerDown}
            onMouseDownCapture={onScopeMouseDown}
            onClickCapture={onScopeClickCapture}
          >
            <SegmentedControl size="sm"
              className="engine-settings-scope"
              aria-label="Save changes to"
              value={scope}
              disabled={switchLocked}
              options={[scopeOption('default', `Same as ${displayName}`), scopeOption('project', 'This project only')]}
              onChange={pickScope}
            />
          </span>
        </div>
        {projectLockedReason && <p className="engine-settings-scope-reason" id={reasonId}>{projectLockedReason}</p>}
        <EngineSettingsScopeNotes
          view={view}
          scope={scope}
          displayName={displayName}
          hostText={hostText}
          draftGuard={draftGuard}
        />
      </div>
      <EngineSettingsFilterBar inputRef={filterRef} value={filter} onChange={setFilter} disabled={dataState !== 'ready'} />
      <EngineSettingsRowsArea
        rowsRef={rowsRef}
        settings={settings}
        engine={engine}
        displayName={displayName}
        hostText={hostText}
        scope={scope}
        filter={filter}
        busy={refreshing}
      />
      <EngineSettingsFooter
        view={view}
        lastWrite={lastWrite}
        banner={banner}
        onDismissBanner={settings.dismissBanner}
        scope={scope}
        hostText={hostText}
        cwdShort={cwdShort}
        isLocalHost={!host || host === LOCAL_HOST}
        existedAtOpen={existedAtOpenRef.current}
        onOpenPath={onOpenPath ? onOpenFilePath : undefined}
      />
      {/* Last in DOM order, both drawn in the header corner: Tab runs switch ->
          filter -> rows -> footer -> About (i) -> Close and wraps back to the
          switch. The (i) is in the DOM from the first frame,
          disabled until the view's note exists, so the header keeps its shape
          while loading. */}
      <AboutButton
        ref={aboutButtonRef}
        expanded={aboutOpen}
        controlsId={aboutOpen ? aboutId : undefined}
        disabled={!view}
        onToggle={() => setAboutOpen((v) => !v)}
      />
      <button type="button" className="btn btn-icon btn-sm engine-settings-popover-close" aria-label="Close" onClick={() => returnFocusAndClose('close')}>
        {ICON_CLOSE}
      </button>
    </div>,
    document.body,
  );
}
