/**
 * His message as a card shows it. `SaidBubble`, in a Request of today's look: his words in the one bubble (thread-bubble.tsx), their time under them in
 * it, and an emoji on its lower left corner, laid over the edge, so one that comes later moves nothing (message-reactions.css).
 * `CardSaid`, in a box of several answers and on a decided chat card: the same on the card that reads like a chat (threads_light_card), his
 * words alone in the bubble on today's.
 */
import type { ReactNode } from 'react';
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import { reactionsOf } from '@/components/sessions/message-reactions';
import { fullTime } from '@/utils/time';
import { useMinuteNow } from '@/utils/minute-clock';
import { useLightCard } from './light-card';
import { clock } from './thread-card-text';
import { Bubble } from './thread-bubble';
import '@/styles/thread-requests.css';

/** Under his words in the bubble, on every card: `when` it was said, and the emoji on its corner. */
export const underWords = (m: OrgThreadMessage, when: ReactNode): ReactNode => <><span className="org-request-when" title={fullTime(m.at)}>{when}</span>{reactionsOf(m, true)}</>;

/** `children`: what stands under his words (the pictures he just sent); `rest`: what opens the rest of them, beside their time. */
export function SaidBubble({ m, t, now, onShow, rest, children }: { m: OrgThreadMessage; t: OrgThread; now: number; onShow: ((m: OrgThreadMessage) => void) | null; rest?: ReactNode; children?: ReactNode }) {
  return <Bubble m={m} t={t} onShow={onShow}>{children}{underWords(m, <>{clock(m.at, now)}{rest}</>)}</Bubble>;
}

export function CardSaid({ m, t, onShow }: { m: OrgThreadMessage; t: OrgThread; onShow: ((m: OrgThreadMessage) => void) | null }) {
  const lighter = useLightCard(), now = useMinuteNow();
  return lighter ? <SaidBubble m={m} t={t} now={now} onShow={onShow} /> : <Bubble m={m} t={t} onShow={onShow} />;
}
