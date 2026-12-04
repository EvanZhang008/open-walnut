/**
 * One part of a host's panel under its row (Details, the readiness check): a heading line that folds it, and its
 * contents only while open. Its open state is kept for the tab (sessionStorage), per part id.
 */
import { useState, type ReactNode } from 'react';
import { keepPress } from '../../controls/press-keeps-target';
import { DisclosureChevron } from '@/components/controls';
import { readDisclosureOpen, sessionStore, writeDisclosureOpen } from '../SettingsSection';

export type DetailsPartId = 'status' | 'this-host' | 'reached' | 'reached-walnut' | 'knows' | 'readiness' | 'setup-witnesses' | 'setup-check' | 'setup-steps' | 'setup-copy' | 'setup-next' | 'switch' | 'switched';

/** One part of the Details: a heading line that folds it, and its contents only while open. */
export function DetailsPart({ id, title, summary, defaultOpen, titleTestId, children }: { id: DetailsPartId; title: string; summary?: ReactNode; defaultOpen: boolean; titleTestId?: string; children: () => ReactNode }) {
  const key = `rh-details-${id}`;
  const [open, setOpen] = useState(() => readDisclosureOpen(sessionStore(), key, defaultOpen));
  return (
    <section className="rh-details-part" data-part={id} data-open={open ? 'true' : 'false'}>
      <button
        type="button"
        tabIndex={0}
        className="rh-details-part-head"
        aria-expanded={open}
        data-testid={`rh-details-part-${id}`}
        onClick={() => { setOpen(!open); writeDisclosureOpen(sessionStore(), key, !open); }}
        onPointerDown={(e) => keepPress(e.currentTarget, e)}
      >
        <DisclosureChevron open={open} className="settings-disclosure-chevron" />
        <span className="rh-details-part-title" data-testid={titleTestId}>{title}</span>
        {summary && !open && <span className="rh-details-part-summary">{summary}</span>}
      </button>
      {open && <div className="rh-details-part-body">{children()}</div>}
    </section>
  );
}

