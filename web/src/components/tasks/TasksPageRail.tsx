import { ICON_FOLDER, ICON_INBOX, ICON_LIST, ICON_PLUS, ICON_STAR_FILLED } from '@/components/common/Icons';
import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useDraft } from '@/hooks/useDraft';
import { draftKey } from '@/utils/drafts';
import {
  DndContext,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import { PointerSensor } from '@/utils/dnd-pointer-sensor';
import { useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { SameOrderSortableContext } from '@/components/common/SameOrderSortableContext';
import { ProjectSourceBadge } from './ProjectSourceBadge';
import { ProjectKebabMenu, type ProjectMenuExtra } from './ProjectHeaderMenus';
import { ProjectSourcePicker } from './ProjectSourcePicker';
import { projectDisplayName } from '@/utils/project-display';
import { MicInput } from '@/components/common/BoxMic';
import '@/styles/pick-and-nav.css';

export interface RailProjectItem {
  /** Canonical project name (registry spelling when known). */
  name: string;
  /** Provider source ('local' | 'ms-todo' | 'jira' | …); undefined renders no badge. */
  source?: string;
  favorite: boolean;
  openCount: number;
}

interface TasksPageRailProps {
  /** Ordered project list (projectOrder first, then alphabetical). Excludes Inbox. */
  projects: RailProjectItem[];
  allOpenCount: number;
  inboxOpenCount: number;
  /** False hides the Inbox row (a focus space without the Inbox in it). Default shown. */
  showInbox?: boolean;
  /** null = All Tasks, '' = Inbox, otherwise a project name. */
  activeKey: string | null;
  onSelect: (key: string | null) => void;
  /** source: 'local' (default) or a plugin id — the new project's sync claim. */
  onCreateProject: (name: string, source?: string) => void | Promise<void>;
  /** Persist a new full project order after a rail drag. */
  onReorderProjects: (order: string[]) => void;
  onToggleFavorite: (project: string) => void;
  /** A rail-menu rename/delete landed — refresh the registry and fix selection. */
  onProjectChanged: (kind: 'rename' | 'delete', project: string, newName?: string) => void;
  /** Shown at the right end of the "Projects" heading (Main's "Asking Main…" / "Not sent"). */
  titleAction?: ReactNode;
  /** Extra rows for each project's ⋮ menu (Ask Main about this project). */
  projectMenuExtras?: (project: string) => ProjectMenuExtra[];
}

const LS_RAIL_WIDTH = 'walnut-tasks-rail-width';
const RAIL_MIN = 160;
const RAIL_MAX = 420;

function readRailWidth(): number {
  try {
    const v = Number(localStorage.getItem(LS_RAIL_WIDTH));
    if (Number.isFinite(v) && v >= RAIL_MIN && v <= RAIL_MAX) return v;
  } catch { /* ignore */ }
  return 220;
}

/** One draggable project row. Drag activates after 6px so plain clicks select.
 *  A <div role=button> (from useSortable's attributes), NOT a <button>: the row
 *  hosts the kebab <button>, and buttons cannot nest. */
function SortableRailItem({ p, active, onSelect, onToggleFavorite, onProjectChanged, menuExtras }: {
  p: RailProjectItem;
  active: boolean;
  onSelect: () => void;
  onToggleFavorite: (project: string) => void;
  onProjectChanged: (kind: 'rename' | 'delete', project: string, newName?: string) => void;
  menuExtras?: ProjectMenuExtra[];
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: `railproj:${p.name}`,
    data: { type: 'rail-project', project: p.name },
  });
  return (
    <div
      ref={setNodeRef}
      className={`tp-rail-item wn-nav-item${isDragging ? ' dragging' : ''}`}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      onClick={onSelect}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(); } }}
      title={projectDisplayName(p.name)}
      data-rail-project={p.name}
      {...attributes}
      {...listeners}
      // The project the table shows: the shared Nav item's current page.
      aria-current={active ? 'page' : undefined}
    >
      <span className="tp-ri-icon wn-glyph">{ICON_FOLDER}</span>
      <span className="tp-ri-name wn-title">{projectDisplayName(p.name)}</span>
      <ProjectSourceBadge source={p.source} />
      {p.favorite && <span className="tp-ri-fav wn-text-icon">{ICON_STAR_FILLED}</span>}
      <span className="tp-ri-count">{p.openCount}</span>
      {/* Hover ⋮ + row right-click, one menu definition (ProjectKebabMenu):
          Favorite / Rename… / the page's extra rows / Delete…. */}
      <ProjectKebabMenu
        project={p.name}
        isFavorite={p.favorite}
        onToggleFavorite={onToggleFavorite}
        onChanged={onProjectChanged}
        rowSelector="[data-rail-project]"
        wrapClassName="tp-rail-kebab-wrap"
        btnClassName="btn btn-icon btn-sm"
        {...(menuExtras?.length ? { extraItems: menuExtras } : {})}
      />
    </div>
  );
}

/** Left rail of the /tasks workspace: All Tasks → projects (drag to reorder) →
 *  Inbox, a pinned "New project" key, and a drag-resizable width. */
export function TasksPageRail({
  projects,
  allOpenCount,
  inboxOpenCount,
  showInbox = true,
  activeKey,
  onSelect,
  onCreateProject,
  onReorderProjects,
  onToggleFavorite,
  onProjectChanged,
  titleAction,
  projectMenuExtras,
}: TasksPageRailProps) {
  // The new project's name is kept until it is made or cancelled with Esc; leaving the box keeps it.
  const nameDraft = useDraft(draftKey('new-project', 'tasks-rail'));
  const { text: draft, setText: setDraft } = nameDraft;
  const [creating, setCreating] = useState(() => !!nameDraft.text);
  const [draftSource, setDraftSource] = useState('local');
  const inputRef = useRef<HTMLInputElement>(null);

  // ── resizable width ──
  const [width, setWidth] = useState(readRailWidth);
  const [resizing, setResizing] = useState(false);
  const resizeRef = useRef<{ startX: number; startW: number } | null>(null);

  const startResize = useCallback((e: React.PointerEvent) => {
    e.preventDefault();
    resizeRef.current = { startX: e.clientX, startW: width };
    setResizing(true);
  }, [width]);

  useEffect(() => {
    if (!resizing) return;
    const move = (e: PointerEvent) => {
      const s = resizeRef.current;
      if (!s) return;
      const w = Math.min(RAIL_MAX, Math.max(RAIL_MIN, s.startW + (e.clientX - s.startX)));
      setWidth(w);
    };
    const up = () => {
      setResizing(false);
      resizeRef.current = null;
      setWidth((w) => {
        try { localStorage.setItem(LS_RAIL_WIDTH, String(w)); } catch { /* ignore */ }
        return w;
      });
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
  }, [resizing]);

  // ── project drag reorder — 6px activation keeps plain clicks as selects ──
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));
  const handleDragEnd = useCallback((event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const names = projects.map((p) => p.name);
    const from = names.indexOf(String(active.id).slice('railproj:'.length));
    const to = names.indexOf(String(over.id).slice('railproj:'.length));
    if (from === -1 || to === -1) return;
    const next = [...names];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    onReorderProjects(next);
  }, [projects, onReorderProjects]);

  useEffect(() => {
    if (creating) inputRef.current?.focus();
  }, [creating]);

  const cancelCreate = () => {
    setCreating(false);
    nameDraft.clear();
    setDraftSource('local');
  };

  const handleCreateKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return; // IME confirm ≠ submit
    if (e.key === 'Escape') {
      e.stopPropagation();
      cancelCreate();
    }
  };
  // Enter (through the box's send gate, so a name still being dictated is in first) makes the project.
  const createNow = () => {
    const name = draft.trim();
    const source = draftSource;
    if (!name) { cancelCreate(); return; }
    // The name goes once the project is made; a refused create keeps it for the next try.
    const sentKey = nameDraft.key;
    setCreating(false);
    setDraftSource('local');
    void Promise.resolve(onCreateProject(name, source === 'local' ? undefined : source))
      .then(() => nameDraft.clear(sentKey), () => {});
  };

  // Each row is the shared Nav item; the one the table shows is its current page.
  const current = (key: string | null) => (activeKey === key ? 'page' as const : undefined);

  return (
    <aside className="tp-rail" data-testid="tasks-rail" style={{ width }}>
      <div className="tp-rail-title pane-head"><span>Projects</span>{titleAction}</div>
      {/* Right under the title, outside the list: always in reach without scrolling, and never a
          footer under the list, where the notice stack sits (corner-stack.css). */}
      <div className="tp-rail-newproj-wrap">
        {creating ? (
          <>
            <MicInput
              ref={inputRef}
              className="tp-rail-newproj-input"
              data-draft-key={nameDraft.key ?? undefined}
              placeholder="Project name…"
              value={draft}
              setText={setDraft}
              onKeyDown={handleCreateKey}
              onEnter={createNow}
              target={nameDraft.key}
              onBlur={() => setCreating(false)}
            />
            {/* provider claim for the new project; chips preventDefault on
                pointerdown so picking one doesn't blur-cancel the input */}
            <ProjectSourcePicker value={draftSource} onChange={setDraftSource} />
          </>
        ) : (
          <button type="button" className="btn btn-block btn-ghost" onClick={() => setCreating(true)}>
            <span className="wn-text-icon" aria-hidden="true">{ICON_PLUS}</span> New project
          </button>
        )}
      </div>
      <div className="tp-rail-scroll">
        <button type="button" className="tp-rail-item wn-nav-item" aria-current={current(null)} onClick={() => onSelect(null)}>
          <span className="tp-ri-icon wn-glyph">{ICON_LIST}</span>
          <span className="tp-ri-name wn-title">All Tasks</span>
          <span className="tp-ri-count">{allOpenCount}</span>
        </button>
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
          <SameOrderSortableContext
            items={projects.map((p) => `railproj:${p.name}`)}
            strategy={verticalListSortingStrategy}
          >
            {projects.map((p) => (
              <SortableRailItem
                key={p.name}
                p={p}
                active={activeKey === p.name}
                onSelect={() => onSelect(p.name)}
                onToggleFavorite={onToggleFavorite}
                onProjectChanged={onProjectChanged}
                {...(projectMenuExtras ? { menuExtras: projectMenuExtras(p.name) } : {})}
              />
            ))}
          </SameOrderSortableContext>
        </DndContext>
        {showInbox && (
          <button type="button" className="tp-rail-item wn-nav-item" aria-current={current('')} onClick={() => onSelect('')}>
            <span className="tp-ri-icon wn-glyph">{ICON_INBOX}</span>
            <span className="tp-ri-name wn-title">Inbox</span>
            <span className="tp-ri-count">{inboxOpenCount}</span>
          </button>
        )}
      </div>

      {/* resize handle — right edge of the rail */}
      <div
        className={`tp-rail-resizer${resizing ? ' active' : ''}`}
        onPointerDown={startResize}
        title="Drag to resize"
      />
    </aside>
  );
}
