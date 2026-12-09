/**
 * The middle pane when the virtual Drafts row is selected.
 *
 * Every row carries its STATE, because a drafts list where "waiting for approval on the phone" and
 * "the mail server refused this" look the same is a list that hides the two things a human has to
 * act on. A sent draft is not here at all: it is in Sent, which is the mailbox that means "gone".
 */
import { ContextMenu, useContextMenu } from '@/components/common/ContextMenu';
import { EmptyState, LoadingState } from '@/components/common/EmptyState';
import type { MailDraftDto } from '@/api/mail';
import { formatMailTime } from '../mail-format';
import { isRowPress } from '../mail-list-nav';
import { draftRowMenuItems } from '../mail-draft-context-items';
import { openMailDraft } from './compose-actions';
import { discardMailDraftRow } from './compose-drafts';
import { NoticeStatus } from '@/components/common/NoticeCard';
import { DRAFT_STATE_LABEL, DRAFT_STATE_TONE } from './send-status';

interface Props {
  drafts: MailDraftDto[];
  openDraftId: string | null;
  loading: boolean;
}

export function MailDraftsList({ drafts, openDraftId, loading }: Props) {
  // These rows carry `mail-row` and look exactly like message rows, so they owe the same gesture: the
  // shared primitive, the shared native-menu rules, and a heading naming the draft (the menu covers the
  // row it is about). See `mail-draft-context-items.ts` for why the items are not the message menu's.
  const menu = useContextMenu<MailDraftDto>({ ignorePressSelection: true });
  if (drafts.length === 0) {
    return loading
      ? <LoadingState title="Loading drafts…" testId="mail-drafts-empty" />
      : <EmptyState title="No drafts yet" hint="Start one with New message." testId="mail-drafts-empty" />;
  }
  return (
    <>
      {drafts.map((draft) => (
        /* The same element as a message row (MailMessageRow says why it is not a `<button>`), so the
           one row rule in mail.css draws both; Enter and Space are what a button gave for free. */
        <div
          role="button"
          tabIndex={0}
          key={draft.draftId}
          className={`mail-row mail-draft-row${draft.draftId === openDraftId ? ' selected' : ''}`}
          data-testid="mail-draft-row"
          data-draft-id={draft.draftId}
          data-state={draft.state}
          data-ctx-open={menu.state?.payload.draftId === draft.draftId ? 'true' : undefined}
          onClick={() => { void openMailDraft(draft); }}
          onKeyDown={(event) => {
            if (!isRowPress(event)) return;
            event.preventDefault();
            void openMailDraft(draft);
          }}
          onContextMenu={(event) => { menu.open(event, draft); }}
        >
          <span className="mail-row-top">
            <span className="mail-row-from">
              {draft.to.map((one) => one.name || one.address).join(', ') || 'No recipient yet'}{/* empty-state-ok: a field fallback inside a row */}
            </span>
            <span className="mail-row-time">{formatMailTime(draft.updatedAt)}</span>
          </span>
          <span className="mail-row-subject">
            <span className="mail-row-subject-text">{draft.subject || '(no subject)'}</span>
            <span className="mail-draft-pill" data-testid="mail-draft-pill" data-state={draft.state}>
              <NoticeStatus tone={DRAFT_STATE_TONE[draft.state]}>{DRAFT_STATE_LABEL[draft.state]}</NoticeStatus>
            </span>
          </span>
          <span className="mail-row-snippet">
            {draft.error || firstLine(draft.bodyMarkdown) || 'Nothing written yet'}{/* empty-state-ok: a field fallback inside a row */}
          </span>
        </div>
      ))}
      {menu.state && (
        <ContextMenu
          point={menu.state.point}
          ariaLabel="Draft actions"
          testId="mail-draft-ctx-menu"
          onClose={menu.close}
          items={draftRowMenuItems(
            {
              draftId: menu.state.payload.draftId,
              subject: menu.state.payload.subject || '',
              recipients: menu.state.payload.to
                .map((one) => one.name || one.address).join(', '),
              open: menu.state.payload.draftId === openDraftId,
            },
            {
              onEdit: () => { void openMailDraft(menu.state!.payload); },
              onDiscard: () => {
                const row = menu.state!.payload;
                void discardMailDraftRow(row.accountId, row.draftId);
              },
            },
          )}
        />
      )}
    </>
  );
}

/** The first line that says something, so a row is not just the quote of a reply. */
function firstLine(body: string): string {
  for (const line of body.split('\n')) {
    const trimmed = line.trim();
    if (trimmed && !trimmed.startsWith('>')) return trimmed;
  }
  return '';
}
