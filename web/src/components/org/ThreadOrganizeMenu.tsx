/**
 * The Organize menu of a node's Threads (experiment threads_organize; the key is
 * ThreadOrganizeKey.tsx): one row per action of the server's registry, in its order. A row is TWO
 * controls, each its own stop for Tab and the arrow keys and each with its own name: the action
 * (its name, its one line, what a run would touch now) and "View prompt". Under the rows "Run all
 * four…", then "Merges" while the node has a proposal to check or a merge to split back, and at the
 * foot the one thing no action here does.
 *
 * It reads the actions and the preview when it opens: "Loading…" until both are in, and a failure
 * in plain words with Retry, never an empty menu. The node's merges are read beside them and never
 * waited for: the menu draws at once, and the "Merges" row comes in when that read answers. A row
 * with nothing to do is dimmed, says why (nothing to do, Compact switched off, an agent not running)
 * and does nothing when pressed; it stays in the arrow order with `aria-disabled`, so its count is
 * still read. A row whose count the server could not finish in time says "Could not count in time"
 * and CAN be pressed (a cut 0 is not "nothing"), with one line under the heading saying so. Nothing
 * here runs anything: a press closes the menu and tells the key.
 *
 * The box is the menu family's (wn-overlay wn-menu), placed by useMenuPlacement against the key, so
 * it never leaves the view and is whole wherever the window can hold it; Escape and a press outside are the overlay layer's (useOverlayLayer).
 * Only the rows are inside `role="menu"`: the loading line, the failure with its Retry and the foot
 * are lines of the box around it, which the box and the menu name as their description (a menu
 * holds menu items only, as ContextMenu's info row says).
 */
import { useEffect, useId, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { fetchOrganizeActions, fetchOrganizeMerges, fetchOrganizePreview, organizeServerWords, organizeUnreached, type OrganizeActionId, type OrganizeActionRow, type OrganizeMergeList, type OrganizePreview } from '@/api/org-organize';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { useMenuPlacement, menuPlacementStyle } from '@/hooks/useMenuPlacement';
import { useOverlayLayer } from '@/hooks/useOverlayLayer';
import { usePhoneLayout } from '@/hooks/usePhoneLayout';
import { log } from '@/utils/log';
import { LoadingState } from '../common/EmptyState';
import { MERGES_ROW_LINE, MERGES_ROW_NAME, NONE_SEEN_WORDS, ORGANIZE_MENU_HEADING, PARTIAL_NOTE, RUN_ALL_LINE, VIEW_PROMPT_WORDS, menuRows, mergesRowWords, nothingAtAll, runAllWords, type MenuKnows } from './thread-organize-model';
import '@/styles/thread-organize.css';

/** What the menu read when it opened: the actions with their prompts, and what each would touch. */
export interface OrganizeMenuData { actions: OrganizeActionRow[]; preview: OrganizePreview }

export const MENU_FAILED_WORDS = 'Organize could not be read.';
export const MENU_UNREACHED_WORDS = 'Organize could not be read: Walnut could not reach the server.';
export const MENU_BUSY_WORDS = 'A run is on its way. Its steps are in the panel under the key.';

/** The least height the menu is shrunk to: none, it keeps its own height while the window holds it (useMenuPlacement minHeight). */
const WHOLE = Infinity;

/** The box's controls a key can land on, in the order they are drawn. A row with nothing to do is one of them: it is read, and does nothing. */
const stops = (menu: HTMLElement): HTMLElement[] => Array.from(menu.querySelectorAll<HTMLElement>('[role="menuitem"], [data-menu-stop]'));

/** A row's own control: a name over its one line, with what it holds at the right. `off`: dimmed, read, and a press does nothing. */
function Act({ name, line, count, off, testId, action, onPress }: { name: string; line: string; count?: string; off: boolean; testId: string; action?: string; onPress: () => void }) {
  return (
    <button type="button" role="menuitem" className="org-organize-act" aria-disabled={off || undefined} data-testid={testId} data-action={action} onClick={() => { if (!off) onPress(); }}>
      <span className="org-organize-act-name">{name}</span>
      <span className="org-organize-act-line">{line}</span>
      {count !== undefined && <span className="org-organize-act-count" data-testid="thread-organize-count">{count}</span>}
    </button>
  );
}

export function ThreadOrganizeMenu({ node, keyRef, busy, knows, onRun, onRunAll, onMerges, onPrompt, onClose }: {
  node: string;
  /** The key it hangs from. */
  keyRef: RefObject<HTMLButtonElement | null>;
  /** A run is on its way: no row starts another. */
  busy: boolean;
  /** What the page knows beside the preview (Compact switched off). */
  knows?: MenuKnows;
  onRun: (id: OrganizeActionId, data: OrganizeMenuData) => void;
  onRunAll: (data: OrganizeMenuData) => void;
  /** Open the node's merges (the proposals, and the merges to split back). */
  onMerges?: () => void;
  onPrompt: (action: OrganizeActionRow) => void;
  /** `back`: the focus goes back to the key (Escape, a pick); false for a press elsewhere on the page. */
  onClose: (back: boolean) => void;
}) {
  const menuRef = useRef<HTMLDivElement>(null);
  const dom = useId();
  // On a phone its keys take the finger's size (is-phone-layer, as every portalled layer with family keys).
  const phone = usePhoneLayout();
  const [data, setData] = useState<OrganizeMenuData | null>(null);
  const [merges, setMerges] = useState<OrganizeMergeList | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  // Never shrunk while the window can hold it whole (WHOLE): in a short pane or on a phone the room under
  // the key is less than the menu, and a menu cut there hid its last rows behind a scroll while the
  // window had the room; it then stands as low as it fits, over its key if it must. The whole window is
  // its bounds (no field is in it, so no keyboard is up), since a phone's own bounds cap that height.
  const placement = useMenuPlacement(true, keyRef, menuRef, { align: 'right', minHeight: WHOLE, bounds: 'layout', onAnchorLost: () => onClose(false) });
  useOverlayLayer({ open: true, refs: [menuRef, keyRef], onClose: (reason) => onClose(reason === 'escape') });

  const read = useLeanCallback(() => {
    let live = true;
    setFailure(null);
    // The merges only decide whether their row is offered: the menu never waits for them, and a read
    // of them that fails leaves the row out, never the menu.
    fetchOrganizeMerges(node)
      .then((listed) => { if (live) setMerges(listed); })
      .catch((err: unknown) => { log.warn('org-threads', 'organize merges not read for the menu', { taskId: node, error: err instanceof Error ? err.message : String(err) }); });
    Promise.all([fetchOrganizeActions(), fetchOrganizePreview(node)])
      .then(([actions, preview]) => { if (live) setData({ actions, preview }); })
      .catch((err: unknown) => {
        log.warn('org-threads', 'organize menu not read', { taskId: node, error: err instanceof Error ? err.message : String(err) });
        if (live) setFailure(organizeUnreached(err) ? MENU_UNREACHED_WORDS : organizeServerWords(err) ?? MENU_FAILED_WORDS);
      });
    return () => { live = false; };
  }, [node]);
  useEffect(() => read(), [read]);

  // The keys land in the box when it opens, and on its first row once the rows are in.
  useEffect(() => { menuRef.current?.focus({ preventScroll: true }); }, []);
  const loaded = !!data || !!failure;
  useEffect(() => {
    const menu = menuRef.current;
    if (!menu || !loaded || (document.activeElement !== menu && menu.contains(document.activeElement))) return;
    stops(menu)[0]?.focus({ preventScroll: true });
  }, [loaded]);

  // Up and Down walk every control in order; Left and Right go between the two controls of a row.
  const onKeys = (e: KeyboardEvent<HTMLDivElement>): void => {
    const menu = menuRef.current;
    if (!menu || e.altKey || e.ctrlKey || e.metaKey) return;
    const all = stops(menu);
    const at = all.indexOf(document.activeElement as HTMLElement);
    let to: HTMLElement | undefined;
    if (e.key === 'ArrowDown') to = all[(at + 1) % all.length];
    else if (e.key === 'ArrowUp') to = all[(at <= 0 ? all.length : at) - 1];
    else if (e.key === 'Home') to = all[0];
    else if (e.key === 'End') to = all[all.length - 1];
    else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      const row = (document.activeElement as HTMLElement | null)?.closest('[data-organize-row]');
      to = row ? stops(menu).filter((el) => row.contains(el)).find((el) => el !== document.activeElement) : undefined;
    } else return;
    e.preventDefault();
    e.stopPropagation();
    to?.focus({ preventScroll: false });
  };

  const rows = data ? menuRows(data.actions, data.preview, knows) : [];
  const nothing = data ? nothingAtAll(data.actions, data.preview, knows) : true;
  const mergesCount = mergesRowWords(merges);
  const headId = `${dom}-head`;
  const footId = `${dom}-foot`;
  const noteId = `${dom}-note`;
  const partialId = `${dom}-partial`;
  // Some count was cut by the server's deadline: said once, for every row.
  const partial = !!data?.preview.partial;
  // What is said with the box's name, and with the menu's: the line that holds now, then the foot, which holds for every row.
  const described = `${!loaded || (busy && data) ? `${noteId} ` : ''}${partial ? `${partialId} ` : ''}${footId}`;
  return createPortal(
    <div
      ref={menuRef}
      className={`org-organize-menu wn-menu wn-overlay${phone ? ' is-phone-layer' : ''}`}
      role="group"
      tabIndex={-1}
      aria-labelledby={headId}
      aria-describedby={described}
      aria-busy={!loaded || undefined}
      data-testid="thread-organize-menu"
      style={menuPlacementStyle(placement)}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={onKeys}
    >
      <div className="wn-menu-heading" role="presentation" id={headId}>{ORGANIZE_MENU_HEADING}</div>
      {/* The shared loading line. The box says it as its description (the wrapper's id), so the line itself is no second live region. */}
      {!loaded && <div className="org-organize-menu-loading" id={noteId} data-testid="thread-organize-loading"><LoadingState size="row" role="presentation" /></div>}
      {failure && (
        <div className="org-organize-menu-note is-failed" role="alert" data-testid="thread-organize-failed">
          <span>{failure}</span>
          <button type="button" className="btn btn-sm" data-menu-stop="" data-testid="thread-organize-retry" onClick={() => read()}>Retry</button>
        </div>
      )}
      {busy && data && <p className="org-organize-menu-note" id={noteId} data-testid="thread-organize-menu-busy">{MENU_BUSY_WORDS}</p>}
      {partial && <p className="org-organize-menu-note" id={partialId} data-testid="thread-organize-partial">{PARTIAL_NOTE}</p>}
      {data && (
        <div className="org-organize-rows" role="menu" aria-labelledby={headId} aria-describedby={described} data-testid="thread-organize-rows">
          {rows.map((r) => {
            const action = data.actions.find((a) => a.id === r.id)!;
            return (
              <div key={r.id} className="org-organize-row" role="presentation" data-organize-row={r.id} data-nothing={r.nothing ? 'true' : undefined} data-uncounted={r.uncounted ? 'true' : undefined} data-testid="thread-organize-row">
                <Act name={r.name} line={r.line} count={r.count} off={r.nothing || busy} testId="thread-organize-run" action={r.id} onPress={() => onRun(r.id, data)} />
                {/* It opens a dialog: drawn as the inline link key. A menu item of the button family is also the quiet full-width key, so the keyboard's fill reaches it (buttons.css); its cell keeps it at the row's end. */}
                <span className="org-organize-prompt-cell" role="presentation">
                  <button type="button" role="menuitem" className="btn btn-ghost btn-block btn-link btn-link-inline org-organize-prompt-key" aria-label={r.promptLabel} data-testid="thread-organize-view-prompt" data-action={r.id} onClick={() => onPrompt(action)}>{VIEW_PROMPT_WORDS}</button>
                </span>
              </div>
            );
          })}
          <div className="org-organize-row is-all" role="presentation" data-organize-row="all" data-nothing={nothing ? 'true' : undefined}>
            <Act name={runAllWords(data.actions.length)} line={RUN_ALL_LINE} off={nothing || busy} testId="thread-organize-run-all" onPress={() => onRunAll(data)} />
          </div>
          {mergesCount && onMerges && (
            <div className="org-organize-row" role="presentation" data-organize-row="merges">
              <Act name={MERGES_ROW_NAME} line={MERGES_ROW_LINE} count={mergesCount} off={busy} testId="thread-organize-merges-row" onPress={onMerges} />
            </div>
          )}
        </div>
      )}
      <p className="org-organize-menu-foot" id={footId} data-testid="thread-organize-foot">{NONE_SEEN_WORDS}</p>
    </div>,
    document.body,
  );
}
