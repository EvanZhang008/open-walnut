/**
 * The editor's style panel (stroke, background, font, opacity, layers) sits at the bottom left of
 * the canvas, above the zoom bar, and folds away: a "Style" key under it hides or shows it, and the
 * choice is kept (usePageView). The panel is the editor's own (`.App-menu__left`); only its place
 * is Walnut's, in drawing-workspace.css (`.drawing-canvas-host[data-styles]`).
 *
 * The key shows only while the editor would show the panel. That rule is the editor's
 * `showSelectedShapeActions` (not exported by the package), copied here for its 0.18 release.
 */
/** The parts of the editor's state the rule reads (its types stay in ExcalidrawCanvas). */
interface PanelState {
  viewModeEnabled: boolean;
  openDialog: { name: string } | null;
  activeTool: { type: string };
  editingTextElement: unknown;
  selectedElementIds: Readonly<Record<string, true>>;
}
type Elements = readonly { id: string; isDeleted: boolean }[];

/** The editor shows its style panel: a tool other than select, hand, eraser or laser, a text box
 *  being typed in, or something selected. */
export function stylePanelWanted(elements: Elements, appState: PanelState): boolean {
  if (appState.viewModeEnabled || appState.openDialog?.name === 'elementLinkSelector') return false;
  const tool = appState.activeTool.type;
  if (tool !== 'custom' && (appState.editingTextElement || !['selection', 'eraser', 'hand', 'laser'].includes(tool))) return true;
  const ids = appState.selectedElementIds;
  for (const el of elements) if (!el.isDeleted && ids[el.id]) return true;
  return false;
}

const ICON_STYLE = 'M12 3a9 9 0 1 0 0 18c1.1 0 2-.9 2-2 0-.5-.2-1-.5-1.3-.3-.4-.5-.8-.5-1.3 0-1.1.9-2 2-2h2.3A4.7 4.7 0 0 0 22 9.7C22 5.9 17.5 3 12 3zM7 12.5a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3zM9.5 8a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3zM14.5 8a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3z';
const ICON_FOLD = 'M6 9l6 6 6-6';

/** The key under the panel: "Style" with the panel folded, "Hide style" with it open. */
export function StylePanelToggle({ shown, onToggle }: { shown: boolean; onToggle(): void }) {
  return (
    <button type="button" className="btn btn-sm drawing-style-toggle" aria-expanded={shown}
      data-choice-exempt="a key on the canvas that folds the editor's style panel away, beside its zoom bar"
      aria-label={shown ? 'Hide style panel' : 'Show style panel'} title={shown ? 'Hide style panel' : 'Show style panel'}
      // The keyboard stays with the editor (its tool keys: R, T, O...): a press here never takes focus.
      onPointerDown={(e) => e.stopPropagation()} onMouseDown={(e) => e.preventDefault()} onClick={onToggle}>
      <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d={shown ? ICON_FOLD : ICON_STYLE} />
      </svg>
      <span>{shown ? 'Hide style' : 'Style'}</span>
    </button>
  );
}
