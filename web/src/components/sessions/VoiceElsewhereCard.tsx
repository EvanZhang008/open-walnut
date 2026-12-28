/**
 * The card that says voice is on, wherever its composer's voice keys are not what the person sees
 * (2026-12-27, the user chose it from one design page): voice conversation keeps listening and
 * sending after the person leaves its session's page, or covers or hides its composer, and nothing
 * else on the screen showed it.
 *
 * A notice of the corner stack, one for each open conversation that is away
 * (voice/voice-elsewhere.ts says what away means): the task's avatar, "Voice is on" with the composer's own word for
 * where it is, "Microphone on · <task>", and two keys. "Back to session" goes there and leaves voice
 * as it is. "Turn off voice" is the composer's own close key: the same call, nothing of its own.
 *
 * Two forms of the one NoticeCard. The card, on a desktop page. One row of about 40px (NoticeCard
 * `row`: a dot, "Voice is on", the word, the task when there is room, the keys as "Back" and
 * "Turn off") wherever the card would cover too much: always on the phone, where it is a row the
 * page starts under, and over a dialog or a viewer (the stack's `overMask`), where the card lay
 * over the dialog's lower left (2026-12-28).
 *
 * While voice is on the card has NO close key: closing it would hide that the microphone is open.
 * It is the one notice that may (tests/web/notice-close-guard.test.ts OPEN_WHILE_ON). Turned off
 * from the card, the card stays where it stands, greyed, with its way back and now its ×, until
 * the person clears it or has the composer's voice control in front of them again. It never pauses
 * voice by itself.
 */
import { useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { CORNER_ORDER, CornerSlot, useCornerState } from '@/components/common/corner-stack';
import { NoticeCard, noticeAvatarOf, type NoticeCardProps } from '@/components/common/NoticeCard';
import { closeModalOverlays } from '@/hooks/useModalOverlay';
import { usePhoneLayout } from '@/hooks/usePhoneLayout';
import { useStableNavigate } from '@/hooks/useStableNavigate';
import { log } from '@/utils/log';
import { openSessionOnHome } from '@/utils/open-session';
import { voiceCardTask, voiceCardTitle, voiceCardWhere, voiceElsewhere, type VoiceElsewhereCard as Card } from '@/voice/voice-elsewhere';
import '@/styles/voice-conversation.css';
// The greys of a card greyed in place, and the notice's own greyed state (`.wn-notice.is-stay`).
import '@/styles/thread-ack-stay.css';

/**
 * "Back to session". What covers the window closes first (every dialog and viewer, newest first,
 * but one that holds the session's own panel: the card stands over them now, so the key is pressed
 * with one open, and the session would open under it). Then the panel's own part (voice-elsewhere.ts
 * `bring`: its chat shown again beside a file view, and what is full screen over it gives way,
 * never the sheet it stands in), then the page: its column on Home, or Home where its panel
 * stands, or nowhere when its page is in front already (`back`).
 *
 * What this cannot bring in front, so the card stays with both its keys: a composer that draws no
 * voice keys (a Tree Mode question page, the Mac away), a focus cover over its column, and a
 * file's or a drawing's own full screen, which no call from outside closes.
 */
export function goBackToSession(card: Pick<Card, 'id' | 'sessionId' | 'back'>, navigate: (to: string) => void): void {
  log.info('voice', 'back to the session from the voice card', { sessionId: card.sessionId, back: card.back });
  closeModalOverlays(() => {
    voiceElsewhere.bring(card.id);
    if (card.back === 'column') openSessionOnHome(card.sessionId, navigate);
    else if (card.back === 'home') navigate('/');
  }, voiceElsewhere.panel(card.id));
}

function VoiceCard({ card, many, navigate }: { card: Card; many: boolean; navigate: (to: string) => void }) {
  const off = card.state === 'off';
  const title = voiceCardTitle(card);
  const phone = usePhoneLayout();
  const { overMask } = useCornerState();
  const row = phone || overMask;
  const cardRef = useRef<HTMLDivElement>(null);
  /** The key that turned voice off held the focus: it goes with the press, so the focus moves to the card's ×. */
  const focusClose = useRef(false);
  useLayoutEffect(() => {
    if (!off || !focusClose.current) return;
    focusClose.current = false;
    cardRef.current?.querySelector<HTMLElement>('.wn-notice-close')?.focus({ preventScroll: true });
  }, [off]);
  const face = {
    cardRef,
    role: 'region',
    ariaLabel: title,
    testId: 'voice-elsewhere',
    data: { state: card.state, 'session-id': card.sessionId },
    avatar: noticeAvatarOf({ kind: 'hint', severity: 'info', sessionTitle: card.title ?? undefined, sessionId: card.sessionId, taskId: card.taskId ?? undefined }),
    who: title,
    line: row ? voiceCardTask(card) : voiceCardWhere(card),
    parts: { line: 'voice-elsewhere-line' },
    opaque: true,
    row,
    // Two rows that read the same would not say which session each is: with more than one, a
    // row's task is what tells it from the next, and is shown whole.
    wrapTitle: row && many,
  } satisfies NoticeCardProps;
  const status = card.state === 'on' ? { tone: 'live' as const, text: card.word } : undefined;
  // Its page in front and only a notice of the corner over its keys: nowhere to go back to.
  const back = card.back !== 'none' && (
    <button
      type="button"
      className="btn btn-sm"
      data-testid="voice-elsewhere-back"
      aria-label="Back to session"
      onClick={(e) => {
        // The card goes with the press: the focus this key held moves to the composer's close key.
        if (e.currentTarget === document.activeElement) voiceElsewhere.focusOnBack(card.id);
        goBackToSession(card, navigate);
      }}
    >
      {row ? 'Back' : 'Back to session'}
    </button>
  );
  // Two cards, never one with a close that comes and goes: the scan behind the close guard reads
  // each as written, and the one drawn while voice is on has no close on purpose.
  if (off) {
    return (
      <NoticeCard {...face} className="voice-elsewhere is-stay" status={status} onClose={() => voiceElsewhere.dismiss(card.id)} closeTestId="voice-elsewhere-dismiss">
        {back && <div className="voice-elsewhere-keys">{back}</div>}
      </NoticeCard>
    );
  }
  return (
    <NoticeCard
      {...face}
      className="voice-elsewhere"
      status={status}
      end={row ? undefined : <span className="voice-elsewhere-no-close" aria-hidden="true" />}
    >
      <div className="voice-elsewhere-keys">
        {back}
        <button
          type="button"
          className="btn btn-sm"
          data-testid="voice-elsewhere-off"
          aria-label="Turn off voice"
          onClick={(e) => {
            focusClose.current = e.currentTarget === document.activeElement;
            log.info('voice', 'voice turned off from the card on another page', { sessionId: card.sessionId });
            voiceElsewhere.turnOff(card.id);
          }}
        >
          {row ? 'Turn off' : 'Turn off voice'}
        </button>
      </div>
    </NoticeCard>
  );
}

/** Every open conversation that is away, in the corner. Draws nothing while there is none. */
export function VoiceElsewhereCards() {
  const cards = useSyncExternalStore(voiceElsewhere.subscribe, voiceElsewhere.cards);
  const navigate = useStableNavigate();
  if (cards.length === 0) return null;
  return (
    <CornerSlot order={CORNER_ORDER.voice} className="corner-slot-voice">
      {cards.map((card) => <VoiceCard key={card.id} card={card} many={cards.length > 1} navigate={navigate} />)}
    </CornerSlot>
  );
}
