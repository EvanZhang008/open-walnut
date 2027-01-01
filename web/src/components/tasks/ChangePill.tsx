/**
 * A change link tag with its status (experiment `change_status`): the link's pill with a dot in
 * its tone and a few words (`CR-100001 · stage-one baking`, changePillState), and on a click its
 * status card (ChangeCard.tsx) instead of the link; the card's "Open review" is the old click.
 * The task's snapshot (Task.change_status, written by the server's watcher) arrives with every
 * task:updated; the watcher writes it only when a read finds news, so an open card also takes the
 * watcher's last answer (GET /api/tasks/:id/changes) for the real read time. Refresh asks the
 * server to read the task's changes now.
 *
 * Overlay rules (web/src/AGENTS.md): the card is portalled to <body>, placed by useMenuPlacement,
 * stops pointerdown (rows are dnd-kit draggables), and closes through useOverlayLayer (an outside
 * press or Escape). Inside the session header's tags flyout the card is that flyout's child
 * portal: it is the top layer, so it closes first on Escape.
 */
import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import type { ChangeSnapshot } from '../../../../src/core/changes/model';
import { changePillState } from '../../../../src/core/changes/model';
import { apiGet, apiPost } from '@/api/client';
import { menuPlacementStyle, useMenuPlacement } from '@/hooks/useMenuPlacement';
import { useOverlayLayer } from '@/hooks/useOverlayLayer';
import { usePhoneLayout } from '@/hooks/usePhoneLayout';
import { log } from '@/utils/log';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { ChangeCard } from './ChangeCard';
import { TagChip } from './TagChip';
import '@/styles/change-card.css';

/** The refresh route's answer. */
interface ChangesAnswer { enabled: boolean; changes: ChangeSnapshot[] }

/** Reading every change of the task can take a provider's whole deadline. */
const REFRESH_MS = 30_000;

/** What opens the card where the change is no pill (a row of the artifacts list). */
export interface ChangeKey { ref: RefObject<HTMLElement | null>; open: boolean; toggle: () => void; status: { tone: string; text: string } }

export function ChangePill({ tag, snap, taskId, inline, linkName, made, children }: {
  tag: string; snap: ChangeSnapshot; taskId: string; inline?: boolean; linkName?: string;
  /** Who made it, for its card (artifacts/ArtifactMade.tsx). */
  made?: ReactNode;
  /** Draws the card's key instead of the pill. */
  children?: (key: ChangeKey) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const phone = usePhoneLayout();
  // What Refresh read, until the task's own snapshot catches up with it.
  const [fresh, setFresh] = useState<ChangeSnapshot | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const pillRef = useRef<HTMLElement | null>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  // A failed read keeps the stored read time, so a newer `fresh` would hide its error: the task's
  // own snapshot wins once it carries an error the fresher read did not.
  const shown = fresh && fresh.checkedAt > snap.checkedAt && !(snap.error && !fresh.error) ? fresh : snap;
  const { tone, text } = changePillState(shown);
  // Inside the session header's tags list the card opens under the whole list, never over the
  // other pills; elsewhere under the pill.
  const listRef = useRef<HTMLElement | null>(null);
  listRef.current = open ? pillRef.current?.closest<HTMLElement>('.session-header-labels-flyout') ?? null : null;
  const placement = useMenuPlacement(open, pillRef, cardRef, {
    align: 'start', preferSide: 'down', minHeight: 160, gap: 6, verticalAnchorRef: listRef, onAnchorLost: () => setOpen(false),
  });

  const close = useLeanCallback((restoreFocus: boolean) => {
    setOpen(false);
    if (restoreFocus) pillRef.current?.focus();
  }, []);

  // The task holds the snapshot as last written, which the watcher skips when a read found nothing
  // new: the card takes the watcher's own last answer, so its read time is the real one.
  useEffect(() => {
    if (!open) return;
    let live = true;
    apiGet<ChangesAnswer>(`/api/tasks/${encodeURIComponent(taskId)}/changes`, undefined, { timeoutMs: REFRESH_MS })
      .then((answer) => {
        const next = answer.changes.find((c) => c.url === snap.url);
        if (live && next) setFresh((f) => (f && f.checkedAt >= next.checkedAt ? f : next));
      })
      .catch((err: unknown) => log.warn('tasks', 'change status read failed', { taskId, url: snap.url, error: String(err) }));
    return () => { live = false; };
  }, [open, taskId, snap.url]);

  useEffect(() => {
    if (open) setRefreshError(null);
  }, [open]);
  useOverlayLayer({
    passOutsideClick: true,
    open,
    refs: [cardRef, pillRef],
    onClose: (reason) => close(reason === 'escape' && !!cardRef.current?.contains(document.activeElement)),
  });

  const refresh = useLeanCallback(() => {
    setRefreshing(true);
    setRefreshError(null);
    apiPost<ChangesAnswer>(`/api/tasks/${encodeURIComponent(taskId)}/changes/refresh`, {}, { timeoutMs: REFRESH_MS })
      .then((answer) => {
        const next = answer.changes.find((c) => c.url === snap.url);
        if (next) setFresh(next);
      })
      .catch((err: unknown) => {
        log.warn('tasks', 'change refresh failed', { taskId, url: snap.url, error: String(err) });
        setRefreshError('Refresh failed');
      })
      .finally(() => setRefreshing(false));
  }, [taskId, snap.url]);

  return (
    <>
      {children ? children({ ref: pillRef, open, toggle: () => setOpen((v) => !v), status: { tone, text } }) : <TagChip
        tag={tag}
        inline={inline}
        whole
        linkName={linkName}
        status={{ tone, text }}
        onActivate={() => setOpen((v) => !v)}
        expanded={open}
        anchorRef={pillRef}
      />}
      {open && createPortal(
        <div
          ref={cardRef}
          className={`change-card change-card-popover wn-overlay${phone ? ' is-phone-layer' : ''}`}
          role="dialog"
          aria-label={`${shown.label}: ${text}`}
          data-testid="change-card"
          data-tone={tone}
          style={menuPlacementStyle(placement)}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.stopPropagation()}
        >
          <ChangeCard snap={shown} taskId={taskId} refreshing={refreshing} refreshError={refreshError} onRefresh={refresh} made={made} />
        </div>,
        document.body,
      )}
    </>
  );
}
