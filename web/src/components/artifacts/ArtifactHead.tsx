/**
 * What a thread holds, in its card's head (experiment `artifacts_shown`): up to three with how far
 * each got, then the key of the whole list ("+3"; a plus when all are shown). Where the card is
 * narrow only the key stands, as a count (artifacts.css, by the row's own width).
 *
 * The page stays still: what the head showed when the card was drawn stays, in that order. A link that
 * arrives later changes the number alone, and is listed when the card is drawn anew. Nothing here is
 * news to read, so it has no dot.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { OrgThread } from '@/api/org-threads';
import type { ArtifactRow } from '@/api/artifacts';
import { ICON_CLOSE, ICON_PLUS } from '@/components/common/Icons';
import { ChangePill } from '@/components/tasks/ChangePill';
import { changeOfTag } from '@/components/tasks/change-status';
import { LinkKindIcon } from '@/components/tasks/LinkKindIcon';
import { TagChip } from '@/components/tasks/TagChip';
import { useExperimental } from '@/hooks/useExperimental';
import { menuPlacementStyle, useMenuPlacement } from '@/hooks/useMenuPlacement';
import { usePhoneLayout } from '@/hooks/usePhoneLayout';
import { useOverlayLayer } from '@/hooks/useOverlayLayer';
import { STAY_LIVE } from '@/utils/stay-live';
import { ARTIFACTS_IN_HEAD } from '../../../../src/core/artifact-rows';
import { ArtifactMade } from './ArtifactMade';
import { ArtifactRows, useOpenArtifactFile } from './ArtifactList';
import { placeOf, useThreadArtifacts, type Artifacts } from './useArtifacts';
import '@/styles/artifacts.css';

export const useArtifactsShown = (): boolean => useExperimental('artifacts_shown');

/** `alone`: the line is there for the artifacts only (a closed thread with no description), so a thread
 *  that holds none as its card is drawn has no line. */
export function ArtifactHead({ t, node, alone, onHeld }: { t: OrgThread; node: string | undefined; alone?: true; /** Whether the thread holds any, for the line this stands on. */ onHeld?: (held: boolean) => void }) {
  const on = useArtifactsShown();
  const holder = t.owner?.task_id ?? node;
  return on && holder ? <Head key={`${holder} ${t.id}`} t={t} node={holder} alone={alone} onHeld={onHeld} /> : null;
}

/** How long a card waits for the answer that says which three come first. Past it (no server, a slow
 *  one) it shows what its loaded tasks say. */
const FIRST_ANSWER_MS = 1500;

/** The head's rows: the first three by the server's answer, and those stay (`ready`: it has them). */
function useHeadRows({ rows, served }: Artifacts) {
  const targets = useRef<string[]>([]), last = useRef(new Map<string, ArtifactRow>()), filled = useRef(false);
  const [late, setLate] = useState(false);
  const ready = !!served || late;
  useEffect(() => {
    if (ready) return undefined;
    const timer = setTimeout(() => setLate(true), FIRST_ANSWER_MS);
    return () => clearTimeout(timer);
  }, [ready]);
  for (const r of rows) last.current.set(r.target, r);
  // A head drawn with none takes its first ones as they come: no label moves for them.
  if (ready && (!filled.current || !targets.current.length)) {
    for (const r of rows) if (targets.current.length < ARTIFACTS_IN_HEAD && !targets.current.includes(r.target)) targets.current.push(r.target);
    // Past the wait with no answer yet, what it says later still fills the room left.
    filled.current = !!served;
  }
  const [, draw] = useState(0);
  return {
    ready,
    shown: targets.current.flatMap((x) => last.current.get(x) ?? []),
    changed: (target: string, isOn: boolean) => {
      if (!isOn) targets.current = targets.current.filter((x) => x !== target);
      else if (targets.current.length < ARTIFACTS_IN_HEAD && !targets.current.includes(target)) targets.current = [...targets.current, target];
      draw((n) => n + 1);
    },
  };
}

function Head({ t, node, alone, onHeld }: { t: OrgThread; node: string; alone: true | undefined; onHeld: ((held: boolean) => void) | undefined }) {
  const artifacts = useThreadArtifacts(t, node);
  const holdsAny = artifacts.rows.length > 0;
  useLayoutEffect(() => { onHeld?.(holdsAny); return () => onHeld?.(false); }, [onHeld, holdsAny]);
  const held = useRef(holdsAny);
  const { ready, shown, changed } = useHeadRows(artifacts);
  const changesOn = useExperimental('change_status');
  const openFile = useOpenArtifactFile(artifacts.tasks);
  const phone = usePhoneLayout();
  const [open, setOpen] = useState(false);
  const keyRef = useRef<HTMLButtonElement>(null), listRef = useRef<HTMLDivElement>(null);
  const placement = useMenuPlacement(open, keyRef, listRef, { align: 'start', preferSide: 'down', minHeight: 220, gap: 6, onAnchorLost: () => setOpen(false) });
  const close = (focus: boolean) => { setOpen(false); if (focus) keyRef.current?.focus({ preventScroll: true }); };
  useOverlayLayer({ open, passOutsideClick: true, refs: [listRef, keyRef], onClose: (why) => close(why === 'escape') });
  const threads = [{ id: t.id, title: t.title, node }];
  const n = artifacts.rows.length, rest = Math.max(0, n - shown.length), restOfTwo = n - Math.min(2, shown.length);
  const count = `${n} artifact${n === 1 ? '' : 's'}`;
  if (alone && !held.current) return null;
  const head = (
    <span className={`artifact-head${ready ? '' : ' is-waiting'}`} data-testid="artifact-head" data-count={n} {...STAY_LIVE} onClick={(e) => e.stopPropagation()} onPointerDown={(e) => e.stopPropagation()}>
      <span className="artifact-head-row">
        {shown.map((r) => {
          const holder = r.task ? artifacts.tasks.find((x) => x.id === r.task) : undefined;
          const snap = changesOn && holder ? changeOfTag(holder, r.tag) : undefined;
          return snap && holder
            ? <ChangePill key={r.target} tag={r.tag} snap={snap} taskId={holder.id} inline linkName={r.name} made={<ArtifactMade row={r} threads={threads} known={!!artifacts.served} />} />
            : <TagChip key={r.target} tag={r.tag} inline whole linkName={r.name} {...(r.target.startsWith('http') ? { href: r.target } : { onOpenPath: () => openFile(r) })} {...(r.status ? { status: r.status } : {})} />;
        })}
        <button ref={keyRef} type="button" data-testid="artifact-key" aria-haspopup="dialog" aria-expanded={open} aria-label={n ? `${count}, open the list` : 'Add an artifact'} title={n ? 'All artifacts' : 'Add a review, a ticket or a document'}
          className={n ? 'badge tag-chip tag-chip-overflow-btn wn-finger-target artifact-key' : 'btn btn-sm btn-ghost btn-dense btn-tight artifact-key-none'} onClick={() => setOpen((v) => !v)}>
          {n ? <>
            {shown.length > 2 && <span className="artifact-key-two">{`+${restOfTwo}`}</span>}
            <span className="artifact-key-more">{rest ? `+${rest}` : '+'}</span>
            <span className="artifact-key-count"><LinkKindIcon group="link" />{n}<span className={`artifact-key-word${n > 9 ? ' is-long' : ''}`}>{n === 1 ? 'artifact' : 'artifacts'}</span></span>
          </> : <>{ICON_PLUS}Artifact</>}
        </button>
      </span>
      {open && createPortal(
        <div ref={listRef} className={`artifact-list wn-overlay${phone ? ' is-phone-layer' : ''}`} role="dialog" aria-label="Artifacts" data-testid="artifact-list" style={menuPlacementStyle(placement)}
          onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()} onContextMenu={(e) => e.stopPropagation()}>
          <div className="artifact-top"><b>Artifacts</b><button type="button" className="btn btn-icon btn-sm artifact-close" data-testid="artifact-close" aria-label="Close" onClick={() => close(true)}>{ICON_CLOSE}</button></div>
          <ArtifactRows place={placeOf(t, node)} artifacts={artifacts} threads={threads} onChanged={changed} />
        </div>,
        document.body,
      )}
    </span>
  );
  return alone ? <div className="org-thread-description-row"><div className="org-thread-description-line">{head}</div></div> : head;
}
