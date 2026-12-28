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
 * While voice is on the card has NO close key: closing it would hide that the microphone is open.
 * It is the one notice that may (tests/web/notice-close-guard.test.ts OPEN_WHILE_ON). Turned off
 * from the card, the card stays where it stands, greyed, with its way back and now its ×, until
 * the person clears it or has the composer's voice control in front of them again. It never pauses
 * voice by itself.
 */
import { useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { CORNER_ORDER, CornerSlot } from '@/components/common/corner-stack';
import { NoticeCard, noticeAvatarOf, type NoticeCardProps } from '@/components/common/NoticeCard';
import { useStableNavigate } from '@/hooks/useStableNavigate';
import { log } from '@/utils/log';
import { openSessionOnHome } from '@/utils/open-session';
import { voiceCardTitle, voiceCardWhere, voiceElsewhere, type VoiceElsewhereCard as Card } from '@/voice/voice-elsewhere';
import '@/styles/voice-conversation.css';
// The greys of a card greyed in place, and the notice's own greyed state (`.wn-notice.is-stay`).
import '@/styles/thread-ack-stay.css';

/**
 * "Back to session". The panel's own part first (voice-elsewhere.ts `bring`: its chat shown again
 * beside a file view, and what is full screen over it gives way, never the sheet it stands in),
 * then the page: its column on Home, or Home where its panel stands, or nowhere when its page is
 * in front already (`back`).
 *
 * What this cannot bring in front, so the card stays with both its keys: a composer that draws no
 * voice keys (a Tree Mode question page, the Mac away), a focus cover over its column, and a
 * file's or a drawing's own full screen, which no call from outside closes.
 */
export function goBackToSession(card: Pick<Card, 'id' | 'sessionId' | 'back'>, navigate: (to: string) => void): void {
  log.info('voice', 'back to the session from the voice card', { sessionId: card.sessionId, back: card.back });
  voiceElsewhere.bring(card.id);
  if (card.back === 'column') openSessionOnHome(card.sessionId, navigate);
  else if (card.back === 'home') navigate('/');
}

function VoiceCard({ card, navigate }: { card: Card; navigate: (to: string) => void }) {
  const off = card.state === 'off';
  const title = voiceCardTitle(card);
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
    line: voiceCardWhere(card),
    parts: { line: 'voice-elsewhere-line' },
  } satisfies NoticeCardProps;
  const back = (
    <button
      type="button"
      className="btn btn-sm"
      data-testid="voice-elsewhere-back"
      onClick={(e) => {
        // The card goes with the press: the focus this key held moves to the composer's close key.
        if (e.currentTarget === document.activeElement) voiceElsewhere.focusOnBack(card.id);
        goBackToSession(card, navigate);
      }}
    >
      Back to session
    </button>
  );
  // Two cards, never one with a close that comes and goes: the scan behind the close guard reads
  // each as written, and the one drawn while voice is on has no close on purpose.
  if (off) {
    return (
      <NoticeCard {...face} className="voice-elsewhere is-stay" onClose={() => voiceElsewhere.dismiss(card.id)} closeTestId="voice-elsewhere-dismiss">
        <div className="voice-elsewhere-keys">{back}</div>
      </NoticeCard>
    );
  }
  return (
    <NoticeCard
      {...face}
      className="voice-elsewhere"
      status={card.state === 'on' ? { tone: 'live', text: card.word } : undefined}
      end={<span className="voice-elsewhere-no-close" aria-hidden="true" />}
    >
      <div className="voice-elsewhere-keys">
        {back}
        <button
          type="button"
          className="btn btn-sm"
          data-testid="voice-elsewhere-off"
          onClick={(e) => {
            focusClose.current = e.currentTarget === document.activeElement;
            log.info('voice', 'voice turned off from the card on another page', { sessionId: card.sessionId });
            voiceElsewhere.turnOff(card.id);
          }}
        >
          Turn off voice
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
      {cards.map((card) => <VoiceCard key={card.id} card={card} navigate={navigate} />)}
    </CornerSlot>
  );
}
