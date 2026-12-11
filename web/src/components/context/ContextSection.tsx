import { useState, type ReactNode } from 'react';
import { DisclosureChevron } from '@/components/controls';

interface ContextSectionProps {
  title: string;
  /** The size badge in tokens ("~1,234 tokens"); `size` says it in other words instead. */
  tokens?: number;
  size?: string;
  count?: number;
  /** A quiet word beside the title (a part held in an older wording). */
  note?: string;
  defaultOpen?: boolean;
  testId?: string;
  children: ReactNode;
}

export function ContextSection({ title, tokens, size, count, note, defaultOpen = false, testId, children }: ContextSectionProps) {
  const [open, setOpen] = useState(defaultOpen);

  const label = count !== undefined ? `${title} (${count})` : title;
  const badge = size ?? (tokens !== undefined ? `~${tokens.toLocaleString()} tokens` : null);

  return (
    <div className="context-section" data-testid={testId}>
      <button
        className="context-section-header"
        onClick={() => setOpen((p) => !p)}
        aria-expanded={open}
      >
        <DisclosureChevron open={open} className="context-section-arrow" />
        <span className="context-section-title">{label}</span>
        {note && <span className="badge context-token-badge"><span>{note}</span></span>}
        {badge && <span className="badge context-token-badge"><span>{badge}</span></span>}
      </button>
      {open && (
        <div className="context-section-content">
          {children}
        </div>
      )}
    </div>
  );
}
