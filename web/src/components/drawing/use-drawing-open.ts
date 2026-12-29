/**
 * The opening rule of drawing-open-rule.ts in a workspace: the task's whole project is listed once,
 * the drawing to open is picked from it (`onPick`, null: a new drawing), and every drawing shown is
 * remembered as the project's last used. And each drawing's view, kept by its path.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { usePageViewOf } from '@/utils/view-memory';
import { appKeyPrefix } from '@/focus-spaces/app-space';
import { DRAWING_APP } from './drawing-assistant-context';
import type { DrawingApi, ProjectDrawings } from './drawing-api';
import { drawingToOpen, parseView, viewText, type CanvasView } from './drawing-open-rule';

const isText = (v: unknown): v is string => typeof v === 'string';
const VIEW_WRITE_MS = 400;

/**
 * The name an editor keeps its choices under: a focus space the app starts fresh in has its own (which
 * drawing opens next, where each was left). Fixed as it opens: entering a space opens another editor.
 */
export function useDrawingPageName(): string {
  return useState(() => `${appKeyPrefix(DRAWING_APP)}drawing`)[0];
}

export function useProjectOpening(input: {
  api: DrawingApi;
  scope: { taskId?: string; sessionId?: string };
  /** The rule decides what opens here (a place that names no drawing of its own). */
  decides: boolean;
  /** The drawing shown now: remembered as this project's last used. */
  shownPath: string | null;
  onPick(path: string | null): void;
}): { deciding: boolean } {
  const { api, scope, decides, shownPath } = input;
  const scoped = Boolean(scope.taskId || scope.sessionId);
  const [project, setProject] = useState<ProjectDrawings | 'none' | null>(scoped && api.listProject ? null : 'none');
  useEffect(() => {
    if (!scoped || !api.listProject) { setProject('none'); return undefined; }
    let live = true;
    api.listProject(scope).then((p) => { if (live) setProject(p ?? 'none'); }, () => { if (live) setProject('none'); });
    return () => { live = false; };
  }, [api, scope, scoped]);
  const folder = project && project !== 'none' ? project.folder : '';
  const [lastUsed, setLastUsed] = usePageViewOf<string>(useDrawingPageName(), 'lastInProject', folder, '', isText);
  useEffect(() => { if (folder && shownPath) setLastUsed(shownPath); }, [folder, shownPath]); // eslint-disable-line react-hooks/exhaustive-deps
  const pick = useRef(input.onPick);
  pick.current = input.onPick;
  const [decided, setDecided] = useState(false);
  useEffect(() => {
    if (!decides || decided || project === null) return;
    setDecided(true);
    pick.current(project === 'none' ? null : drawingToOpen(lastUsed, project.drawings));
  }, [decides, decided, project, lastUsed]);
  return { deciding: decides && !decided };
}

/** Where the drawing at `path` was left, and the way to keep where it is now. */
export function useDrawingView(path: string | null): { initialView: CanvasView | null; onView(view: CanvasView): void; renamed(): void } {
  const [text, setText] = usePageViewOf<string>(useDrawingPageName(), 'viewOf', path ?? '', '', isText);
  const initialView = useMemo(() => (path ? parseView(text) : null), [path, text]);
  // The last view waits a moment (a pan reports every frame); leaving the drawing writes it at once.
  const pending = useRef<{ timer: number; write(): void } | null>(null);
  const flush = () => {
    const p = pending.current;
    if (!p) return;
    pending.current = null;
    window.clearTimeout(p.timer);
    p.write();
  };
  useEffect(() => flush, [path]); // eslint-disable-line react-hooks/exhaustive-deps
  // A rename moves the drawing to a new path: the view it was left at goes with it.
  const latest = useRef<CanvasView | null>(null);
  const carry = useRef(false);
  useEffect(() => {
    if (!carry.current || !path) return;
    carry.current = false;
    if (!text && latest.current) setText(viewText(latest.current));
  }, [path]); // eslint-disable-line react-hooks/exhaustive-deps
  const onView = (view: CanvasView) => {
    latest.current = view;
    if (!path) return;
    if (pending.current) window.clearTimeout(pending.current.timer);
    const set = setText;
    const write = () => set(viewText(view));
    pending.current = { write, timer: window.setTimeout(() => { pending.current = null; write(); }, VIEW_WRITE_MS) };
  };
  return { initialView, onView, renamed: () => { carry.current = true; } };
}
