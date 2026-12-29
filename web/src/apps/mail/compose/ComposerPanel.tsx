/**
 * The composer, which takes the reader's place while it is open.
 *
 * The pane is the reader's slot rather than a modal on purpose: writing a mail is a task you look
 * things up during, so the mailbox and the message list have to stay clickable next to it. On a
 * narrow viewport it is the whole screen with a back control, which is the same drill the reader
 * uses.
 *
 * It is ONE CARD, on the same desk and the same 760px measure as the message it answers, so a reply
 * visibly belongs to what is on screen behind it. Inside the card: a titled head, a stacked form of
 * hairline rows with no boxed inputs, the body as the rest of the card, and a footer whose primary
 * control is Send. The head and the footer hold their edges; only the form and the body scroll,
 * so a long mail can never push the send button out of reach.
 *
 * The body is a plain `<textarea>` holding markdown, and the server renders the html. No rich
 * editor in v1: a WYSIWYG surface would have to agree with the server's renderer about what it
 * produced, and two renderers disagreeing is how a mail loses half its formatting.
 *
 * The reply QUOTE is read-only and sits under the textarea. It is real body text (it is appended
 * when the draft is saved), so showing it is honest; making it editable would mean the human could
 * silently rewrite what somebody else wrote and send it back to them as a quote.
 */
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type RefObject,
} from 'react';
import { BoxMic, MicInput, type BoxMicHandle } from '@/components/common/BoxMic';
import { tryingSizes } from '@/utils/size-try';
import { useSendAfterDictation, dictationWaitProps } from '@/hooks/useSendAfterDictation';
import { ConfirmDialog } from '@/components/common/ConfirmDialog';
import { ContextMenu } from '@/components/common/ContextMenu';
import { FitButton, HeaderFitMore, useHeaderFit } from '@/components/common/HeaderFit';
import { ICON_FILE, ICON_INFO, ICON_CLOSE } from '@/components/common/Icons';
import { providerIdOf, type MailDraftDto, type MailboxDto } from '@/api/mail';
import { BackIcon, ClipIcon, SentIcon, TrashIcon } from '../mail-icons';
import { selectMailbox, selectSmartMailbox } from '../mail-actions';
import { smartRowVisible } from '../mail-smart';
import {
  DRAFTS_MAILBOX,
  SMART_DRAFTS,
  getMailSnapshot,
  subscribeMail,
  type MailComposer,
} from '../mail-store';
import { AddressChipsField } from './AddressChipsField';
import { ComposerNotice, SendStatusCard } from './SendStatusCard';
import {
  closeMailComposer,
  setMailComposerFields,
  showMailComposerStatus,
  switchMailComposerAccount,
  toggleMailComposerField,
} from './compose-actions';
import { askMailOnPhone, discardMailComposerDraft, sendMailNow } from './compose-send';
import { hasInvalidAddress } from './mail-address';
import { canSendFrom, isOpenDraft } from './send-status';
import { MenuCaret } from '@/components/controls';

interface Props {
  composer: MailComposer;
  mailboxes: MailboxDto[];
  /** This account's drafts, for the count chip that leads back to them. */
  drafts: MailDraftDto[];
  narrow: boolean;
  /** False when the account's provider declares no send. The card is still reachable. */
  canSend: boolean;
  cannotSendTitle: string;
}

const SAVE_TEXT: Record<MailComposer['save'], string> = {
  clean: '',
  saving: 'Saving',
  saved: 'Saved',
  retrying: 'Could not save, retrying',
  failed: 'Not saved',
  // The notice above the footer carries which address, because "not saved" without the reason is a
  // state the human cannot act on.
  blocked: 'Not saved',
};

/** A draft that is on its way or gone is never offered a send button again. */
const NO_SEND_PHASES = ['sending', 'sent', 'discarded'];

function titleOf(composer: MailComposer): string {
  if (composer.intent === 'forward') return 'Forward';
  return composer.replyTo ? 'Reply' : 'New message';
}

/**
 * Whether throwing this draft away is worth asking about.
 *
 * The BODY is the human's own writing, so any of it means ask. For a reply or a forward, nothing
 * else counts: the recipients, the subject and the quote were written by this console, and asking
 * "are you sure" about text nobody typed trains people to click through the dialog that matters.
 */
function needsDiscardConfirm(composer: MailComposer): boolean {
  const { fields } = composer;
  if (fields.body.trim()) return true;
  if (composer.replyTo || composer.intent === 'forward') return false;
  return !!fields.subject.trim()
    || fields.to.length + fields.cc.length + fields.bcc.length > 0;
}

export function ComposerPanel({ composer, mailboxes, drafts, narrow, canSend, cannotSendTitle }: Props) {
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [identityPoint, setIdentityPoint] = useState<{ x: number; y: number } | null>(null);
  const headRef = useHeaderFit();
  // Read from the store rather than taken as props: the identity below and the drafts chip's
  // destination are questions about EVERY account, and the pane above only ever hands this one its
  // own account's rows. A subscription, not the console hook: this pane starts nothing.
  const snapshot = useSyncExternalStore(subscribeMail, getMailSnapshot, getMailSnapshot);
  const inbox = mailboxes.find((one) => one.role === 'inbox')?.mailboxId;
  const showing = composer.mode === 'status' ? 'status' : 'edit';
  // Other drafts, not this one: a chip that counts the draft you are looking at is a number that
  // never means anything.
  const others = drafts.filter((one) => isOpenDraft(one) && one.draftId !== composer.draftId).length;
  // WHICH IDENTITY this goes out as. The send is already right (it uses `composer.accountId`), but a
  // reply started from a merged list gave no way to see which of two accounts is signing it.
  const account = snapshot.accounts.length > 1
    ? snapshot.accounts.find((one) => one.accountId === composer.accountId)
    : undefined;
  const merged = smartRowVisible(snapshot.mailboxes, snapshot.accounts, 'drafts');
  // WHICH IDENTITY it may be changed to. From a merged list the identity is resolved rather than chosen
  // (see `sendableAccountFor`), so a guess with no control beside it meant leaving the merged view,
  // selecting a folder in the other account and pressing New message again. A reply is not offered the
  // switch: its threading headers and its quote belong to the account whose mail it answers.
  const sendable = snapshot.accounts.filter(
    (one) => canSendFrom(snapshot.providers, one.accountId, snapshot.accounts),
  );
  const switchable = showing === 'edit' && !composer.replyTo && !composer.intent && sendable.length > 1;
  // Who addresses a reply when no read named the sender's address: a provider that declares its reply
  // tool answers the original sender itself. Its label, without a qualifier, is what the chip names.
  const replier = snapshot.providers.find((one) => one.id === providerIdOf(composer.accountId));
  const senderAddressedBy = replier?.capabilities.replyAddressesSender && !composer.replySender?.own
    ? replier.label.replace(/\s*\([^)]*\)\s*$/, '') || replier.label
    : null;

  /**
   * The chip's destination.
   *
   * It used to select this account's own Drafts row, which threw a person out of the merged list they
   * were reading to write this. With All Drafts on screen that row is where these drafts already are.
   * Without it there are fewer than two accounts (that IS the row's condition), so there is no merged
   * view to be thrown out of and the old behaviour cannot hijack anything.
   */
  const openDrafts = () => {
    if (merged) selectSmartMailbox(SMART_DRAFTS);
    else selectMailbox(composer.accountId, DRAFTS_MAILBOX);
  };

  const askDiscard = () => {
    if (needsDiscardConfirm(composer)) setConfirmDiscard(true);
    else void discardMailComposerDraft();
  };

  return (
    <section className="mail-composer-pane" data-testid="mail-composer" data-mode={showing}>
      {narrow && (
        <div className="mail-pane-head pane-head is-lined mail-composer-back-bar">
          <button
            type="button"
            className="btn btn-icon mail-icon-btn"
            data-testid="mail-composer-back"
            aria-label="Back to the list"
            onClick={() => { void closeMailComposer(); }}
          >
            <BackIcon />
          </button>
        </div>
      )}

      <div className="mail-compose-shell">
        <div className="mail-compose-card">
          <div className="mail-compose-card-head" ref={headRef} data-fit-header="">
            <span className="mail-compose-title" data-fit-title="">{titleOf(composer)}</span>
            {account && (switchable ? (
              <button
                type="button"
                className="btn btn-sm btn-ghost mail-compose-account pick"
                data-testid="mail-compose-account"
                data-account-id={account.accountId}
                aria-haspopup="menu"
                aria-expanded={identityPoint !== null}
                /* The ADDRESS, as the plain chip carries it: two display names sharing a prefix are told
                   apart by nothing else. What the click does is in the accessible name and in the
                   caret, an SVG, so the identity's own text stays exactly the name. */
                title={account.address}
                aria-label={`Sending as ${account.displayName || account.address}. Change the account.`}
                onClick={(event) => {
                  const box = event.currentTarget.getBoundingClientRect();
                  setIdentityPoint({ x: box.left, y: box.bottom });
                }}
              >
                <span className="mail-compose-account-name">{account.displayName || account.address}</span>
                <MenuCaret />
              </button>
            ) : (
              <span
                className="mail-compose-account mail-compose-account-fact"
                data-testid="mail-compose-account"
                data-account-id={account.accountId}
                title={account.address}
                aria-label={`Sending as ${account.displayName || account.address}`}
              >
                {account.displayName || account.address}
              </span>
            ))}
            {identityPoint && (
              <ContextMenu
                point={identityPoint}
                ariaLabel="Send as"
                testId="mail-compose-identity-menu"
                onClose={() => setIdentityPoint(null)}
                items={[
                  { key: 'head', label: 'Send as', section: true },
                  ...sendable.map((one) => ({
                    key: one.accountId,
                    label: one.displayName || one.address,
                    title: one.address,
                    disabled: one.accountId === composer.accountId,
                    onSelect: () => { void switchMailComposerAccount(one.accountId); },
                  })),
                ]}
              />
            )}
            {others > 0 && (
              <FitButton
                icon={ICON_FILE}
                label={others === 1 ? '1 draft' : `${others} drafts`}
                className="mail-compose-drafts-chip"
                data-testid="mail-compose-drafts-chip"
                title={merged ? "Open every account's drafts" : 'Open the drafts waiting on this account'}
                onClick={openDrafts}
              />
            )}
            {showing === 'edit' && composer.draftId && (
              <FitButton icon={ICON_INFO} label="Status" className="mail-text-btn" data-testid="mail-composer-show-status" onClick={showMailComposerStatus} />
            )}
            <HeaderFitMore testId="mail-compose-more" />
            {showing === 'edit' && (
              <button
                type="button"
                className="btn btn-icon btn-danger mail-round-btn"
                data-testid="mail-compose-discard"
                disabled={composer.busy}
                title="Discard this draft"
                aria-label="Discard this draft"
                onClick={askDiscard}
              >
                <TrashIcon size={15} />
              </button>
            )}
            <button
              type="button"
              className="btn btn-icon mail-round-btn"
              data-testid="mail-composer-close"
              title="Close the composer, keeping the draft"
              aria-label="Close the composer"
              onClick={() => { void closeMailComposer(); }}
            >
              {ICON_CLOSE}
            </button>
          </div>

          {showing === 'status' ? (
            <SendStatusCard
              composer={composer}
              inboxMailboxId={inbox}
              onDiscard={askDiscard}
            />
          ) : (
            <ComposerForm
              composer={composer}
              canSend={canSend}
              cannotSendTitle={cannotSendTitle}
              senderAddressedBy={senderAddressedBy}
            />
          )}
        </div>
      </div>

      {confirmDiscard && (
        <ConfirmDialog
          title="Discard this draft?"
          message="Nothing has been sent. The draft and its text are deleted."
          confirmLabel="Discard"
          cancelLabel="Keep it"
          danger
          onConfirm={() => { setConfirmDiscard(false); void discardMailComposerDraft(); }}
          onCancel={() => setConfirmDiscard(false)}
        />
      )}
    </section>
  );
}

function ComposerForm({ composer, canSend, cannotSendTitle, senderAddressedBy }: {
  composer: MailComposer;
  canSend: boolean;
  cannotSendTitle: string;
  /** The provider that addresses a reply's original sender itself, by name, or null. */
  senderAddressedBy: string | null;
}) {
  const { fields } = composer;
  const bodyRef = useRef<HTMLTextAreaElement | null>(null);
  const mic = useRef<BoxMicHandle | null>(null);
  const subjectMic = useRef<BoxMicHandle | null>(null);
  // Another draft in the same form: a dictation still on its way belonged to the old one.
  const shownDraft = useRef(composer.draftId);
  useEffect(() => {
    if (shownDraft.current && shownDraft.current !== composer.draftId) mic.current?.clear();
    shownDraft.current = composer.draftId;
  }, [composer.draftId]);
  const invalid = hasInvalidAddress([...fields.to, ...fields.cc, ...fields.bcc]);
  const sender = composer.replyTo ? composer.replySender : undefined;
  // A reply whose sender has no address and no provider to address them cannot go out with an empty
  // `To`: the server refuses it, so the button says so before the click rather than after it.
  const noRecipient = !!sender && sender.state === 'unaddressed' && !senderAddressedBy && fields.to.length === 0;
  const sendable = canSend && !invalid && !noRecipient && !composer.busy
    && !NO_SEND_PHASES.includes(composer.status.phase);
  const sendTitle = canSend
    ? (invalid
      ? 'Fix the addresses in red first'
      : noRecipient ? 'Add the address this reply goes to first' : 'Send this message now (⌘↩)')
    : cannotSendTitle;
  // Send (and ⌘↩) and Ask on phone each wait for a live dictation's words, then go.
  const sendGate = useSendAfterDictation([mic, subjectMic], () => { void sendMailNow(); }, composer.draftId);
  const askGate = useSendAfterDictation([mic, subjectMic], () => { void askMailOnPhone(); }, composer.draftId);

  // ⌘↩ from anywhere in the form, which is what the Send button's title promises. A shortcut
  // advertised in a tooltip and implemented nowhere is the confident wrong answer this repo bans.
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey)) return;
    if (!sendable) return;
    event.preventDefault();
    sendGate.send();
  };

  return (
    <div className="mail-compose-form" onKeyDown={onKeyDown}>
      <div className="mail-compose-scroll">
        <div className="mail-compose-rows">
          {/* A new message needs a recipient first; a reply already has one, so its caret goes to
              the body. Two fields racing for focus would decide it by mount order. */}
          <AddressChipsField
            label="To"
            name="to"
            chips={fields.to}
            autoFocus={!composer.replyTo}
            leading={sender ? <ReplySenderChip sender={sender} addressedBy={senderAddressedBy} /> : undefined}
            onChange={(to) => setMailComposerFields({ to })}
            trailing={(!composer.showCc || !composer.showBcc) ? (
              <span className="mail-compose-reveals">
                {!composer.showCc && (
                  <button type="button" className="btn btn-sm btn-link mail-text-btn" data-testid="mail-compose-add-cc" onClick={() => toggleMailComposerField('showCc')}>
                    Cc
                  </button>
                )}
                {!composer.showBcc && (
                  <button type="button" className="btn btn-sm btn-link mail-text-btn" data-testid="mail-compose-add-bcc" onClick={() => toggleMailComposerField('showBcc')}>
                    Bcc
                  </button>
                )}
              </span>
            ) : undefined}
          />
          {composer.showCc && (
            <AddressChipsField
              label="Cc"
              name="cc"
              chips={fields.cc}
              onChange={(cc) => setMailComposerFields({ cc })}
            />
          )}
          {composer.showBcc && (
            <AddressChipsField
              label="Bcc"
              name="bcc"
              chips={fields.bcc}
              onChange={(bcc) => setMailComposerFields({ bcc })}
            />
          )}

          <div className="mail-compose-field">
            <label className="mail-compose-label" htmlFor="mail-compose-subject">Subject</label>
            <MicInput
              data-no-draft="autosave"
              id="mail-compose-subject"
              className="mail-compose-input mail-compose-subject"
              fieldClassName="mic-field-grow"
              data-testid="mail-compose-subject"
              type="text"
              value={fields.subject}
              micRef={subjectMic}
              target={composer.draftId}
              setText={(subject) => setMailComposerFields({ subject })}
            />
          </div>
        </div>

        <BodyArea
          boxRef={bodyRef}
          value={fields.body}
          autoFocus={!!composer.replyTo}
          onChange={(body) => setMailComposerFields({ body })}
        />

        {composer.quote && (
          <div className="mail-compose-quote" data-testid="mail-compose-quote">
            <span className="mail-compose-quote-label">
              {composer.intent === 'forward' ? 'Forwarded below your note' : 'Quoted below your reply'}
            </span>
            <pre className="mail-compose-quote-text">{composer.quote}</pre>
          </div>
        )}

        <ComposerNotice notice={composer.notice} testId="mail-compose-notice" />
      </div>

      <div className="mail-compose-footer">
        <span className="mail-compose-status">
          <span className="mail-compose-save" data-testid="mail-compose-save" data-state={composer.save}>
            {SAVE_TEXT[composer.save]}
          </span>
          <span className="mail-compose-hint">Markdown is rendered on send</span>
        </span>
        {!NO_SEND_PHASES.includes(composer.status.phase) && (
          <>
            <BoxMic
              boxRef={bodyRef}
              text={fields.body}
              setText={(body) => setMailComposerFields({ body })}
              handleRef={mic}
            />
            {/* Drawn and disabled: the send contract carries no attachment part yet, and a control
                that cannot do what it appears to offer is worse than a control that says so. */}
            <button
              type="button"
              className="btn btn-icon mail-round-btn"
              data-testid="mail-compose-attachments"
              disabled
              title="Attachments are coming"
            >
              <ClipIcon size={15} />
              <span className="mail-visually-hidden">Attachments are not supported yet</span>
            </button>
            <button
              type="button"
              className="btn"
              data-testid="mail-compose-ask"
              disabled={!sendable}
              onClick={askGate.send}
              {...dictationWaitProps(askGate, canSend ? 'Ask for approval on the phone before this goes out' : cannotSendTitle)}
            >
              Ask on phone
            </button>
            <button
              type="button"
              className="btn btn-primary"
              data-testid="mail-compose-send"
              disabled={!sendable}
              aria-busy={composer.busy ? true : undefined}
              onClick={sendGate.send}
              {...dictationWaitProps(sendGate, sendTitle)}
            >
              <SentIcon size={14} />
              {composer.busy ? 'Sending…' : 'Send'}
            </button>
          </>
        )}
      </div>
    </div>
  );
}

/**
 * The body: the rest of the card, growing with what is in it.
 *
 * `useLayoutEffect` rather than an effect, because a height applied after paint is a visible jump on
 * every keystroke. There is no max height any more: the card's own scroll area holds it, so a long
 * mail scrolls the form rather than growing a second scrollbar inside the field.
 */
function BodyArea({ boxRef: ref, value, autoFocus, onChange }: {
  boxRef: RefObject<HTMLTextAreaElement | null>;
  value: string;
  autoFocus: boolean;
  onChange: (next: string) => void;
}) {
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    tryingSizes([node], () => {
      node.style.height = 'auto';
      node.style.height = `${node.scrollHeight}px`;
    });
  }, [value]);
  // The caret belongs in the body for a reply: the recipients and the subject are already right.
  useEffect(() => { if (autoFocus) ref.current?.focus(); }, [autoFocus]);
  return (
    <textarea
      data-no-draft="autosave"
      ref={ref}
      className="mail-compose-body"
      data-testid="mail-compose-body"
      value={value}
      placeholder="Write your message"
      onChange={(event) => onChange(event.target.value)}
    />
  );
}

/**
 * The reply's sender, in `To`, while no address for them is known.
 *
 * A blank `To` on a reply read as "this reply goes nowhere" (2026-10-14: an Outlook mailbox lists
 * people by display name only). This says who it goes to, and how: being found, addressed by the
 * provider's own reply, or not reachable until the human adds an address.
 */
function ReplySenderChip({ sender, addressedBy }: {
  sender: { name: string; state: 'finding' | 'unaddressed' };
  addressedBy: string | null;
}) {
  const state = sender.state === 'finding' ? 'finding' : addressedBy ? 'provider' : 'missing';
  const note = state === 'finding'
    ? 'finding address'
    : state === 'provider' ? `addressed by ${addressedBy}` : 'no address';
  const title = state === 'finding'
    ? `Reading the message for ${sender.name}'s address`
    : state === 'provider'
      ? `${addressedBy} sends a reply to the original sender itself; it gave Walnut no address for them`
      : `No address is known for ${sender.name}, so this reply does not reach them. Add it in To`; // empty-state-ok: tooltip
  return (
    <span
      className={`mail-chip mail-chip-implied${state === 'missing' ? ' invalid' : ''}`}
      data-testid="mail-compose-reply-sender"
      data-state={state}
      title={title}
    >
      {sender.name}
      <span className="mail-chip-note"> · {note}</span>
    </span>
  );
}
