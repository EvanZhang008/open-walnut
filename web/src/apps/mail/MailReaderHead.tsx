/**
 * One message's header: what it is, who sent it, and what can be done about it.
 *
 * The hierarchy is deliberate, because the old header was four grey lines of the same weight and
 * the sender's address was as loud as the subject: SUBJECT, then the person (a coloured initial, a
 * name, an address, a date), then everything else behind one "Details" disclosure. To, Cc and the
 * raw `Date` header are facts a reader wants twice a month, and the address arithmetic of a
 * fourteen-recipient mail pushed the body off the screen when they were always on.
 *
 * The actions are an ICON TOOLBAR, and each one is either live or disabled with a title that says
 * why: an action that is missing is a mystery, and an action that fails on the click is worse.
 */
import { useState } from 'react';
import type { MailAccountDto, MailProviderSummary } from '@/api/mail';
import { formatSize } from '@/utils/format';
import { openMailForwardComposer, openMailReplyComposer } from './compose/compose-actions';
import { CANNOT_SEND_TITLE, canSendFrom } from './compose/send-status';
import { attachmentFileName, attachmentLabel, attachmentName, formatMailDate, isUnread, recipientLabel, senderLabel } from './mail-format';
import { canAnswerInvites, canOpenAttachments, mayOfferMarkRead } from './mail-providers';
import { bodyQuoteText } from './mail-quote-text';
import { attachmentKind, attachmentViewer, senderMark, type AttachmentKind } from './mail-reader-format';
import { MailAttachmentViewer, type OpenAttachment } from './MailAttachmentViewer';
import { saveStatusLine, savesThroughServer, useAttachmentSave } from './mail-attachment-save';
import { mailAttachmentUrl } from '@/api/mail';
import { setOpenMessageRead } from './mail-read-flag';
import { MailContentActions } from './MailContentActions';
import { MailInviteCard } from './MailInviteCard';
import { MailSortLine } from './MailSortLine';
import { AddressWords } from './AddressWords';
import { getMailSnapshot, type MailOpenMessage } from './mail-store';
import { mailboxRoleOf, outgoingKind, showsRouteLine } from './mail-route-model';
import { MailRouteLine } from './MailRouteLine';
import { MailAskRouter } from './MailAskRouter';
import { openFinishUnsubscribeAsk, unsubscribeFromMessage } from './mail-unsubscribe-actions';
import {
  unsubscribeHandsOverToAsk,
  unsubscribeReaderControl,
  unsubscribeRowState,
  unsubscribeStatusLine,
} from './mail-unsubscribe-state';
import { SparklesIcon } from '@/components/icons/SparklesIcon';
import { DisclosureChevron } from '@/components/controls';
import {
  ArchiveBoxIcon,
  DocumentIcon,
  EnvelopeIcon,
  EnvelopeOpenIcon,
  ForwardIcon,
  ImageIcon,
  ReplyAllIcon,
  ReplyIcon,
  SheetIcon,
} from './mail-icons';
import { ICON_CHECK } from '@/components/common/Icons';

type Message = NonNullable<MailOpenMessage['message']>;

interface Props {
  open: MailOpenMessage;
  message: Message;
  accounts: MailAccountDto[];
  providers: MailProviderSummary[];
}

export function MailReaderHead({ open, message, accounts, providers }: Props) {
  const [details, setDetails] = useState(false);
  const mark = senderMark(message.from);
  const extras = detailRows(message);
  const role = mailboxRoleOf(getMailSnapshot().mailboxes, message);
  const routed = showsRouteLine(message, { role });
  const outgoing = outgoingKind(message, { role });
  // WHICH ACCOUNT this mail is in, and therefore which identity the reply buttons above would send
  // as. Only with more than one account, because with one it is noise. It was never on screen: the
  // reply is already correct (it uses `open.accountId`), but a merged list is the first place a
  // person reads two accounts' mail in one column and cannot tell which one they are answering from.
  const account = accounts.length > 1
    ? accounts.find((one) => one.accountId === open.accountId)
    : undefined;

  return (
    <header className="mail-reader-head mail-reader-column">
      <div className="mail-reader-title-row">
        <h2 className="mail-reader-subject" data-testid="mail-reader-subject">
          {message.subject || '(no subject)'}
        </h2>
        <ReaderActions open={open} message={message} accounts={accounts} providers={providers} />
      </div>

      <div className="mail-reader-sender">
        <span
          className="mail-avatar"
          aria-hidden="true"
          style={{ background: `hsl(${mark.hue} 58% 44%)` }}
        >
          {mark.initial}
        </span>
        {/* Who, then where and when on one quiet line under it (2026-11-22 review: the sender, the
            account and the date sat spread across the row, the date far right over its Details). */}
        <span className="mail-reader-who">
          <span className="mail-reader-identity">
            <span className="mail-reader-from" title={message.from?.address}>
              <AddressWords text={senderLabel(message.from)} />
            </span>
            {message.from?.address && message.from.address !== senderLabel(message.from) && (
              <span className="mail-reader-address"><AddressWords text={message.from.address} /></span>
            )}
          </span>
          <span className="mail-reader-when">
            {account && (
              <span
                className="mail-reader-account"
                data-testid="mail-reader-account"
                data-account-id={account.accountId}
                title={account.address}
                aria-label={`This message is in ${account.displayName || account.address}`}
              >
                {account.displayName || account.address}
              </span>
            )}
            <time className="mail-reader-date">
              {formatMailDate(message.sentAt)}
            </time>
            {extras.length > 0 && (
              <button
                type="button"
                className="btn btn-sm mail-reader-details-btn"
                data-testid="mail-reader-details"
                aria-expanded={details}
                onClick={() => setDetails((was) => !was)}
              >
                {/* A fold: the rows it shows open under the head, so it takes the fold's chevron. */}
                <DisclosureChevron open={details} />
                Details
              </button>
            )}
          </span>
        </span>
      </div>

      {routed && <MailRouteLine route={message.route} unavailable={message.routingUnavailable} surface="reader" subject={message.subject} routingArea={message.routingArea} routingCoverage={message.routingCoverage} />}
      {routed && <MailAskRouter key={`${open.accountId}\u0000${open.messageId}`} message={message} bodyText={bodyQuoteText(open.body)} />}
      {outgoing && <MailRouteLine route={undefined} outgoing={outgoing} surface="reader" />}
      {message.invite && canAnswerInvites(providers, open.accountId) && (
        <MailInviteCard accountId={open.accountId} messageId={open.messageId} kind={message.invite.kind} />
      )}
      <UnsubscribeLine open={open} message={message} accounts={accounts} providers={providers} />
      <MailSortLine open={open} />

      {details && extras.length > 0 && (
        <dl className="mail-reader-detail-rows" data-testid="mail-reader-detail-rows">
          {extras.map((row) => (
            <div className="mail-reader-detail-row" key={row.label} data-testid={row.testId}>
              <dt>{row.label}</dt>
              <dd>{row.value}</dd>
            </div>
          ))}
        </dl>
      )}

      {message.attachments.length > 0 && (
        <AttachmentList
          // A viewer belongs to the message it was opened from, never to the next one.
          key={`${open.accountId}\u0000${open.messageId}`}
          accountId={open.accountId}
          messageId={open.messageId}
          attachments={message.attachments}
          canOpen={canOpenAttachments(providers, open.accountId)}
        />
      )}
    </header>
  );
}

/**
 * The attachment chips. With a provider that can download (`attachments: 'download'`), each chip with
 * an id is a control: a PDF or an image opens in Walnut's viewer, anything else is a plain download
 * link (in the Mac app, a button that has the server save it into Downloads, with a line saying
 * where). NOTHING is requested before the click: no prefetch, no thumbnail, no hover fetch, because
 * the person asked for exactly that ("please don't auto download, I will download attachment if
 * needed"). With any other provider a chip only names the file, as it always did.
 */
function AttachmentList({ accountId, messageId, attachments, canOpen }: {
  accountId: string;
  messageId: string;
  attachments: Message['attachments'];
  canOpen: boolean;
}) {
  const [viewing, setViewing] = useState<OpenAttachment | null>(null);
  const saver = useAttachmentSave(accountId, messageId);
  const status = saveStatusLine(saver.state);
  const throughServer = savesThroughServer();
  return (
    <>
      <ul className="mail-attachments" data-testid="mail-attachments">
        {attachments.map((attachment, index) => {
          const key = attachment.id ?? `${attachment.filename ?? 'part'}-${index}`;
          const face = (
            <>
              <span className="mail-attachment-glyph" aria-hidden="true">
                <KindGlyph kind={attachmentKind(attachment)} />
              </span>
              <span className="mail-attachment-name">{attachmentName(attachment)}</span>
              <span className="mail-attachment-size">{sizeOf(attachment.bytes)}</span>
            </>
          );
          const id = attachment.id;
          if (!canOpen || !id) {
            return (
              <li className="mail-attachment" key={key} title={attachmentLabel(attachment)}>
                {face}
              </li>
            );
          }
          const viewer = attachmentViewer(attachment);
          const common = {
            className: 'mail-attachment mail-attachment-open',
            'data-testid': 'mail-attachment',
            'data-attachment-id': id,
            'data-viewer': viewer,
          };
          return (
            <li className="mail-attachment-slot" key={key}>
              {viewer === 'download' && throughServer ? (
                <button
                  {...common}
                  type="button"
                  title={`Save ${attachmentLabel(attachment)} to Downloads`}
                  disabled={saver.state.kind === 'saving'}
                  onClick={() => { void saver.save({ ...attachment, id }); }}
                >
                  {face}
                </button>
              ) : viewer === 'download' ? (
                <a
                  {...common}
                  href={mailAttachmentUrl(accountId, messageId, id, { download: true })}
                  download={attachmentFileName(attachment)}
                  title={`Download ${attachmentLabel(attachment)}`}
                >
                  {face}
                </a>
              ) : (
                <button
                  {...common}
                  type="button"
                  title={`Open ${attachmentLabel(attachment)}`}
                  onClick={(event) => {
                    // A click focuses nothing in WebKit: focus the chip, so the viewer hands focus back to it.
                    event.currentTarget.focus({ preventScroll: true });
                    setViewing({ accountId, messageId, attachment: { ...attachment, id }, kind: viewer });
                  }}
                >
                  {face}
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {status && (
        <p
          className={`mail-attachment-status${saver.state.kind === 'failed' ? ' is-failed' : ''}`}
          data-testid="mail-attachment-save-status"
          role="status"
        >
          {status}
        </p>
      )}
      {viewing && <MailAttachmentViewer open={viewing} onClose={() => setViewing(null)} />}
    </>
  );
}

/**
 * The size on its own, so the card can clip the NAME and keep the number.
 *
 * `formatSize` is the shared one, the same function `attachmentLabel` uses, so a card and the
 * truncation note can never print the same number two ways.
 */
function sizeOf(bytes: number | undefined): string {
  return bytes && bytes > 0 ? formatSize(bytes) : '';
}

function KindGlyph({ kind }: { kind: AttachmentKind }) {
  if (kind === 'image') return <ImageIcon size={14} />;
  if (kind === 'sheet') return <SheetIcon size={14} />;
  if (kind === 'archive') return <ArchiveBoxIcon size={14} />;
  return <DocumentIcon size={14} />;
}

interface DetailRow { label: string; value: string; testId?: string }

/** The lines the disclosure holds. Absent facts get no row rather than an empty one. */
function detailRows(message: Message): DetailRow[] {
  const rows: DetailRow[] = [];
  if (message.to.length > 0) rows.push({ label: 'To', value: recipientLabel(message.to) });
  if (message.cc && message.cc.length > 0) {
    rows.push({ label: 'Cc', value: recipientLabel(message.cc), testId: 'mail-reader-cc' });
  }
  if (message.replyTo && message.replyTo.length > 0) {
    rows.push({ label: 'Reply to', value: recipientLabel(message.replyTo) });
  }
  const raw = rawDate(message);
  if (raw) rows.push({ label: 'Date', value: raw });
  return rows;
}

/** The `Date` header verbatim when the message kept one; the local stamp is already on screen. */
function rawDate(message: Message): string {
  const header = message.sentAtHeader?.trim();
  if (header) return header;
  if (!Number.isFinite(message.sentAt) || message.sentAt <= 0) return '';
  return new Date(message.sentAt).toISOString();
}

/**
 * Reply, Reply all, Forward, Talk to CEO (the CEO, a VP or a router, picked in its box) / New task,
 * and the read flag.
 *
 * The three send actions are disabled rather than hidden when the account cannot send: a missing
 * button is a mystery, and the fix (add SMTP settings) belongs next to the thing it unlocks.
 * Reply all is offered even when the arithmetic will add nobody, because "there is nobody else" is
 * not a claim this header is able to make.
 *
 * Talk to CEO and New task are NOT gated on anything: they hand the mail to Walnut and touch no
 * mail server (web/src/utils/content-actions.ts). The read flag follows the provider's declared capability, which is data, never a guess: a provider
 * that cannot move the flag would answer 409 and the mailbox would drift from what every other mail
 * client shows. An answer nobody has YET is not a no (see mayOfferMarkRead).
 */
function ReaderActions({ open, message, accounts, providers }: Props) {
  const account = accounts.find((one) => one.accountId === open.accountId);
  const canSend = canSendFrom(providers, open.accountId, accounts);
  const canMark = mayOfferMarkRead(providers, open.accountId);
  const unread = isUnread(message.flags);
  const sendTitle = (live: string) => (canSend ? live : CANNOT_SEND_TITLE);

  const reply = (all: boolean) => {
    void openMailReplyComposer({
      accountId: open.accountId,
      accountAddress: account?.address ?? '',
      message,
      // The HTML half when there is no text half, the same rule the row menu's reply keeps
      // (`bodyQuoteText`): an HTML-only message quoted as nothing at all.
      ...(bodyQuoteText(open.body) ? { bodyText: bodyQuoteText(open.body) } : {}),
      all,
    });
  };

  return (
    <div className="mail-reader-actions">
      <button
        type="button"
        className="btn btn-icon btn-sm btn-ghost mail-round-btn"
        data-testid="mail-reply"
        disabled={!canSend}
        title={sendTitle('Reply to the sender')}
        aria-label="Reply"
        data-label="Reply"
        onClick={() => reply(false)}
      >
        <ReplyIcon size={15} />
      </button>
      <button
        type="button"
        className="btn btn-icon btn-sm btn-ghost mail-round-btn"
        data-testid="mail-reply-all"
        disabled={!canSend}
        title={sendTitle('Reply to everyone')}
        aria-label="Reply all"
        data-label="Reply all"
        onClick={() => reply(true)}
      >
        <ReplyAllIcon size={15} />
      </button>
      <button
        type="button"
        className="btn btn-icon btn-sm btn-ghost mail-round-btn"
        data-testid="mail-forward"
        disabled={!canSend}
        title={sendTitle('Forward this message')}
        aria-label="Forward"
        data-label="Forward"
        onClick={() => {
          void openMailForwardComposer({
            accountId: open.accountId,
            message,
            // The HTML half when there is no text half, the same rule the row menu's reply keeps
      // (`bodyQuoteText`): an HTML-only message quoted as nothing at all.
      ...(bodyQuoteText(open.body) ? { bodyText: bodyQuoteText(open.body) } : {}),
          });
        }}
      >
        <ForwardIcon size={15} />
      </button>
      <MailContentActions open={open} />
      <button
        type="button"
        className="btn btn-icon btn-sm btn-ghost mail-round-btn"
        data-testid="mail-mark-read"
        disabled={!canMark}
        title={canMark
          ? (unread ? 'Mark as read' : 'Mark as unread')
          : 'This provider cannot change the read flag'}
        aria-label={unread ? 'Mark as read' : 'Mark as unread'}
        data-label={unread ? 'Read' : 'Unread'}
        onClick={() => { void setOpenMessageRead(unread); }}
      >
        {unread ? <EnvelopeOpenIcon size={15} /> : <EnvelopeIcon size={15} />}
      </button>
    </div>
  );
}

/**
 * Leaving the list, from the open message: a labelled button under the sender and the line that says
 * where it stands.
 *
 * Its own row rather than an icon in the toolbar above or a chip in the sender row: the icon was never
 * found (2026-09-25, "show it, not under AI, somewhere I can click, and tell me what happened"), and the
 * sender row is a flex line whose items already compete for width. The row menu and this row read the
 * SAME pure answers (`unsubscribeRowState`, `unsubscribeStatusLine`), so the two surfaces can never
 * disagree about one message. The reader has no context menu (its body is a sandboxed iframe), so this
 * is the only way to reach the ladder from here.
 *
 * The feedback is the row itself: the click turns the button into `Unsubscribing…` on the first frame,
 * and the verdict replaces it with the line (`Unsubscribed via one-click · Sep 25`, or what went wrong
 * and a `Try again`), with the server's own sentence in the list's note strip as well.
 */
function UnsubscribeLine({ open, message, accounts, providers }: Props) {
  const canSend = canSendFrom(providers, open.accountId, accounts);
  const state = unsubscribeRowState({ message, canSend });
  const control = unsubscribeReaderControl(state, message.unsubscribe?.available);
  const line = unsubscribeStatusLine(message);
  // `pending` is said by the button; a line repeating `Unsubscribing…` beside it would say it twice.
  const shownLine = line && !(control && line.status === 'pending') ? line : null;
  if (!control && !shownLine) return null;
  return (
    <div className="mail-reader-unsub-row">
      {shownLine && (
        <p
          className="mail-reader-unsub"
          data-testid="mail-reader-unsub"
          data-state={shownLine.status}
          role="status"
        >
          {shownLine.status === 'done' && <span className="mail-reader-unsub-check wn-text-icon" aria-hidden="true">{ICON_CHECK}</span>}
          {shownLine.text}
        </p>
      )}
      {control && (
        <button
          type="button"
          className="btn btn-sm"
          data-testid="mail-unsubscribe"
          data-unsub-state={control.status}
          {...(control.ai ? { 'data-ai': 'true' } : {})}
          disabled={control.disabled}
          title={control.title || control.label}
          aria-busy={control.status === 'pending' || undefined}
          onClick={() => {
            if (control.action === 'ask') {
              openFinishUnsubscribeAsk(open.accountId, open.messageId, control.reason);
              return;
            }
            if (control.action === 'run') {
              // A `needs-human` verdict carries straight on into the drawer, exactly as the row menu's
              // own Unsubscribe does: the url the page was at is on the wire ONCE (the ledger keeps the
              // reason, not the page), so a later click could only ask the model to go and find it again.
              void unsubscribeFromMessage(open.accountId, open.messageId).then((answered) => {
                if (!unsubscribeHandsOverToAsk(answered)) return;
                openFinishUnsubscribeAsk(open.accountId, open.messageId, answered?.reason, answered?.url);
              });
            }
          }}
        >
          {control.status === 'pending' && <span className="wn-spinner wn-spinner-sm wn-spinner-own mail-reader-unsub-spin" aria-hidden="true" />}
          {control.ai && <SparklesIcon size={12} className="mail-reader-unsub-ai" />}
          {control.status === 'done' && <><span className="wn-text-icon" aria-hidden="true">{ICON_CHECK}</span> </>}{control.label}
        </button>
      )}
    </div>
  );
}
