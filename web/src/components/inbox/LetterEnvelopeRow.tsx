/**
 * One envelope row in the Inbox rail — the letter's "outside".
 *
 * Everything on it is stamped by the system (sender session, task, host), so the
 * human sees WHO wrote and FROM WHICH task without the agent spending words on
 * it. Row actions (pin / archive / mark unread) stopPropagation: the row itself
 * opens the reader, and a pin click must never also open it.
 */
import { memo, useId, useState } from 'react';
import { LetterCardBody } from './LetterCardBody';
import { AgentText } from '@/components/common/AgentText';
import { DisclosureButton } from '@/components/controls';
import { formatRelative } from '@/contexts/notifications';
import { letterBadge, answeredByName, letterOriginOf, type LetterEnvelope } from '@/api/human-inbox';
import { LetterOriginBadge } from './LetterOriginBadge';
import { ContextMenu, useContextMenu, type ContextMenuItem } from '@/components/common/ContextMenu';
import { copyTextRobust } from '@/utils/clipboard';
import '@/styles/human-inbox.css';
import { letterTypeBadge } from '@/components/common/badge';

function PinIcon() {
  return (
    <svg viewBox="0 0 24 24" width="11" height="11" fill="currentColor" aria-hidden="true">
      <path d="M14 2l8 8-3 1-1 5-4-4-6 6-1 4-1-1 4-1 6-6-4-4 5-1 1-3z" />
    </svg>
  );
}

interface LetterEnvelopeRowProps {
  letter: LetterEnvelope;
  onOpen: () => void;
  onNavigate: (to: string) => void;
  onTogglePin: () => void;
  onToggleArchive: () => void;
  onToggleRead: () => void;
  /** The split view's index selects the reader rather than opening a second body in the list. */
  indexRow?: boolean;
  selected?: boolean;
}

export const LetterEnvelopeRow = memo(function LetterEnvelopeRow({
  letter, onOpen, onNavigate, onTogglePin, onToggleArchive, onToggleRead, indexRow = false, selected = false,
}: LetterEnvelopeRowProps) {
  const [expanded, setExpanded] = useState(false);
  const [opened, setOpened] = useState(false);
  const bodyId = useId();
  const toggleExpanded = () => { setOpened(true); setExpanded((value) => !value); };
  const sender = letter.sender ?? { sessionId: '', host: '' };
  const replies = letter.thread?.length ?? 0;
  const answered = letter.answered;
  const badge = letterBadge(letter);
  // Right-click = the row's own buttons without hunting for them, plus the two
  // ids you need when following a letter into the logs or a session.
  const menu = useContextMenu<void>({ ignorePressSelection: true });
  const menuItems = (): ContextMenuItem[] => [
    { key: 'open', label: 'Open', onSelect: onOpen },
    { divider: true },
    { key: 'read', label: letter.read ? 'Mark unread' : 'Mark read', onSelect: onToggleRead },
    { key: 'pin', label: letter.pinned ? 'Unpin' : 'Pin', onSelect: onTogglePin },
    { key: 'archive', label: letter.archived ? 'Unarchive' : 'Archive', onSelect: onToggleArchive },
    { divider: true },
    {
      key: 'copy-subject', label: 'Copy subject', when: !!letter.subject,
      onSelect: () => { void copyTextRobust(letter.subject); },
    },
    {
      key: 'copy-session', label: 'Copy sender session ID',
      when: !!sender.sessionId && sender.sessionId !== 'external',
      title: sender.sessionId,
      onSelect: () => { void copyTextRobust(sender.sessionId!); },
    },
  ];

  return (
    <div
      className={`hib-row${letter.read ? '' : ' hib-unread'}${letter.pinned ? ' hib-pinned' : ''}${indexRow ? ' hib-index-row' : ''}${selected ? ' hib-selected' : ''}`}
      data-letter-id={letter.id}
      data-selected={selected || undefined}
      data-peek-row=""
      onClick={onOpen}
      onContextMenu={(e) => { if (!(e.target as HTMLElement).closest('.hib-card-content')) menu.open(e, undefined); }}
    >
      {/* Who it is from comes first, in Walnut's colors: a letter is never outside mail. */}
      <div className="hib-row-head">
        <span
          className={`hib-dot${letter.read ? ' hib-dot-read' : ''}`}
          aria-label={letter.read ? 'Read' : 'Unread'}
          role="img"
        />
        {letter.pinned && <span className="hib-pin" title="Pinned"><PinIcon /></span>}
        <LetterOriginBadge letter={letter} />
        <span className="hib-time wn-fixed">{formatRelative(letter.createdAt)}</span>
      </div>

      <div className="hib-row-subject-line">
        <button className="hib-subject hib-subject-open wn-title" onClick={(event) => { event.stopPropagation(); onOpen(); }}>{letter.subject || '(no subject)'}</button>
        <span className={`${letterTypeBadge(badge.type)} hib-type hib-type--${badge.type} wn-fixed`} data-testid="letter-badge">
          <span>{badge.label}</span>
        </span>
      </div>

      <div className="hib-row-chips">
        {/* A triage run's project ("Ask Inbox Triage") only repeats its badge. */}
        {sender.project && letterOriginOf(letter).kind !== 'triage' && <span className="badge hib-chip"><span>{sender.project}</span></span>}
        {sender.host && <span className="badge hib-chip"><span>{sender.host}</span></span>}
        {replies > 0 && (
          <span className="badge hib-chip hib-chip-thread"><span>{replies} in thread</span></span>
        )}
      </div>

      {letter.textPreview && <AgentText text={letter.textPreview} compact className="hib-preview" host={letter.sender?.host} sessionId={letter.sender?.sessionId} unknownSource={!letter.sender?.sessionId} />}

      {answered && (
        <div className="hib-answered-chip">
          Answered: {answered.label || answered.actionId}{answered.by ? ` by ${answeredByName(answered.by)}` : ''} · {formatRelative(answered.at)}
        </div>
      )}

      <div className="hib-row-actions">
        {/* An index row opens the letter in the reader (a command); a card unfolds its body here (a disclosure). */}
        {indexRow ? (
          <button className="btn btn-sm hib-row-btn hib-card-toggle" onClick={(event) => { event.stopPropagation(); onOpen(); }}>Read letter</button>
        ) : (
          <DisclosureButton expanded={expanded} className="hib-card-toggle" aria-controls={bodyId} onClick={(event) => { event.stopPropagation(); toggleExpanded(); }}>
            {expanded ? 'Collapse' : 'Read letter'}
          </DisclosureButton>
        )}
        <button
          className="btn btn-sm hib-row-btn"
          onClick={(e) => { e.stopPropagation(); onTogglePin(); }}
        >
          {letter.pinned ? 'Unpin' : 'Pin'}
        </button>
        <button
          className="btn btn-sm hib-row-btn"
          onClick={(e) => { e.stopPropagation(); onToggleRead(); }}
        >
          {letter.read ? 'Mark unread' : 'Mark read'}
        </button>
        <button
          className="btn btn-sm hib-row-btn"
          onClick={(e) => { e.stopPropagation(); onToggleArchive(); }}
        >
          {letter.archived ? 'Unarchive' : 'Archive'}
        </button>
      </div>
      {!indexRow && <div id={bodyId} className={`hib-card-expand${expanded ? ' is-expanded' : ''}`} aria-hidden={!expanded} inert={!expanded}>
        <div className="hib-card-clip">
          {opened && <LetterCardBody letter={letter} expanded={expanded} onOpen={onOpen} onNavigate={onNavigate} />}
        </div>
      </div>}
      {menu.state && (
        <ContextMenu
          point={menu.state.point}
          items={menuItems()}
          onClose={menu.close}
          ariaLabel="Letter actions"
          testId="letter-ctx-menu"
        />
      )}
    </div>
  );
});
