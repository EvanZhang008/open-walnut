/**
 * Shared click-delegation handler for containers that render markdown
 * with .task-link, .session-link, .project-link, and .file-link anchors.
 *
 * EVERY component that renders task-ref / session-ref / project-ref / file links
 * should use this hook instead of duplicating the event-delegation pattern.
 *
 * Behavior:
 *  - task-link click → the one task open (hooks/useOpenTask.ts): Home, its session open, no details
 *    popup; no caller picks another (tests/web/task-ref-click-guard.test.ts). A modifier click
 *    keeps the browser's own open-in-a-new-view of the pill's `/tasks/<id>` href.
 *  - session-link click → onSessionClick(sessionId) → open session panel
 *  - project-link click → navigate('/tasks') (no per-project route exists yet)
 *  - file-link click → onFileOpen(path, line?, undefined, endLine?) → open FileViewer overlay
 *    (a range reference such as `x.go:31-34` carries data-file-end-line)
 *  - Fallback: /sessions?id=:id when no session callback is given;
 *    a file with no onFileOpen opens beside the chat around it, else in the app's own
 *    FileViewer (hooks/useOpenFile.ts)
 *  - letter-link anchors are the app's (useAgentLinkClickFallback opens them)
 *  - a relative lookup opens only for the newest click on the mounted surface and its source (a late answer popped a viewer elsewhere)
 */
import { useCallback, useLayoutEffect, useRef } from 'react';
import { useStableNavigate } from '@/hooks/useStableNavigate';
import { locatePath } from '@/api/files';
import { log } from '@/utils/log';
import { useOpenTask } from '@/hooks/useOpenTask';
import { claimAgentLinkClick } from '@/utils/open-anywhere';
import { useOpenFile } from '@/hooks/useOpenFile';

type FileOpen = (path: string, line?: number, term?: undefined, endLine?: number) => void;
interface FileSource { fileHost?: string; fileSessionId?: string }

export function useEntityClickHandler(
  onSessionClick?: (sessionId: string) => void,
  /** The third parameter is the session panel's jump term, never set here; the
   *  fourth is the last line of a range reference. */
  onFileOpen?: (path: string, line?: number, term?: undefined, endLine?: number) => void,
  /** Host for resolving relative paths (remote sessions). Local when omitted. */
  fileHost?: string,
  /** Session whose transcript should inform path resolution. Strongly wanted:
   *  it lets the backend match against paths this session actually opened, which
   *  is the cheapest and most accurate way to resolve what the model wrote. */
  fileSessionId?: string,
  /** The words' writer is unknown: a relative path goes to onFileOpen as written (which refuses
   *  it), never to a lookup with no host or session, which would search every host. */
  relativeToOpener?: boolean,
) {
  const navigate = useStableNavigate();
  const openTask = useOpenTask();
  const openFile = useOpenFile();
  // The newest click; a relative lookup answers into nothing once this moved past it.
  const seq = useRef(0);
  // The latest opener: a handler, not a source, so a new identity each render cancels nothing.
  const fileOpenRef = useRef<FileOpen | undefined>(onFileOpen);
  useLayoutEffect(() => { fileOpenRef.current = onFileOpen; }, [onFileOpen]);
  // The source of the surface as mounted now; null once it unmounted. Only host and session
  // decide where a file opens, so only they (and the unmount) void a lookup in flight.
  const alive = useRef<FileSource | null>(null);
  useLayoutEffect(() => {
    const now: FileSource = { fileHost, fileSessionId };
    alive.current = now;
    return () => {
      if (alive.current === now) alive.current = null;
      seq.current++;
    };
  }, [fileHost, fileSessionId]);

  // .task-link and .session-link anchors are created by entityRefsToHtml()
  // and injectJsonIdLinks() in utils/markdown.ts, with data-task-id / data-session-id attributes.
  // .file-link anchors are created by filePathsToHtml() with data-file-path / data-file-line.
  // preventDefault() is called but NOT stopPropagation() — callers that need
  // stopPropagation (e.g. TriagePanel inside a toggle button) wrap this handler.
  return useCallback((e: React.MouseEvent) => {
    const mine = ++seq.current;
    const target = e.target as HTMLElement;
    // This handler's source is still the mounted surface's.
    const current = () => {
      const now = alive.current;
      return !!now && now.fileHost === fileHost && now.fileSessionId === fileSessionId;
    };

    const taskAnchor = target.closest('a.task-link') as HTMLAnchorElement | null;
    if (taskAnchor) {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button > 0) return;
      e.preventDefault();
      const taskId = taskAnchor.dataset.taskId;
      if (taskId) openTask(taskId);
      return;
    }

    const sessionAnchor = target.closest('a.session-link') as HTMLAnchorElement | null;
    if (sessionAnchor) {
      e.preventDefault();
      const sessionId = sessionAnchor.dataset.sessionId;
      if (sessionId) {
        onSessionClick ? onSessionClick(sessionId) : navigate(`/sessions?id=${sessionId}`);
      }
      return;
    }

    // Project pills have no per-project route to deep-link to, so every one of
    // them lands on the task board. No callback parameter: there is nothing for a
    // caller to override until such a route exists.
    const projectAnchor = target.closest('a.project-link') as HTMLAnchorElement | null;
    if (projectAnchor) {
      e.preventDefault();
      navigate('/tasks');
      return;
    }

    const fileAnchor = target.closest('a.file-link') as HTMLAnchorElement | null;
    if (fileAnchor) {
      e.preventDefault();
      // This surface opens it; the app-level fallback must not open it twice.
      claimAgentLinkClick(e.nativeEvent);
      if (!current()) {
        log.info('file-open', 'file link pressed on a surface no longer shown; not opened', {
          path: fileAnchor.dataset.filePath ?? fileAnchor.dataset.relPath, sessionId: fileSessionId, host: fileHost,
        });
        return;
      }
      // The opener as it is when the path is known (latest, never the click's old one); none of its
      // own: the app's viewer, still resolved from this surface's host.
      const open: FileOpen = (path, line, _term, endLine) => {
        const onFileOpen = fileOpenRef.current;
        const sink = onFileOpen ?? ((p: string, l?: number, _t?: undefined, el?: number) =>
          openFile({ path: p, ...(l ? { line: l } : {}), ...(el ? { endLine: el } : {}), ...(fileHost ? { host: fileHost } : {}) }));
        sink(path, line, undefined, endLine);
      };
      const fileLine = fileAnchor.dataset.fileLine;
      const line = fileLine ? parseInt(fileLine, 10) : undefined;
      const fileEndLine = fileAnchor.dataset.fileEndLine;
      const endLine = line && fileEndLine ? parseInt(fileEndLine, 10) : undefined;
      const filePath = fileAnchor.dataset.filePath;
      if (filePath) {
        // Absolute path: the sink looks it up on every host (useClickedPathOpener).
        open(filePath, line, undefined, endLine);
        return;
      }
      // Relative path — the host resolves it (transcript, ancestor walk, git
      // index with submodules, pruned find), so a path from a deeper directory
      // than cwd still opens.
      const rel = fileAnchor.dataset.relPath;
      const cwd = fileAnchor.dataset.cwd;
      if (rel && relativeToOpener) { open(rel, line, undefined, endLine); return; }
      if (rel && cwd) {
        // A miss answers the path joined to cwd (never a stand-in folder), which
        // the sink then reports as not found.
        locatePath(rel, { host: fileHost, cwd, sessionId: fileSessionId, sourceOnly: fileHost !== undefined || !!fileSessionId })
          // The anchor's own line wins when present (the markdown layer already
          // parsed it); otherwise take whatever position the reference carried,
          // which the resolver reports even for shapes markdown doesn't linkify
          // (`#L42`, `(42,7)`, `, line 42`).
          .then((r) => {
            if (mine !== seq.current || !current()) {
              log.info('file-open', 'relative path answered after its click was replaced; not opened', { path: rel, cwd, sessionId: fileSessionId, host: fileHost });
              return;
            }
            open(r.found || r.missing ? r.path : `${cwd.replace(/\/$/, '')}/${rel.replace(/^\.\//, '')}`, line ?? r.line, undefined, line ? endLine : r.endLine);
          })
          .catch((err: unknown) => {
            log.warn('file-open', 'relative path not opened', {
              path: rel, cwd, sessionId: fileSessionId, host: fileHost, error: err instanceof Error ? err.message : String(err),
            });
          });
      }
    }
  }, [openTask, openFile, onSessionClick, fileHost, fileSessionId, relativeToOpener, navigate]);
}
