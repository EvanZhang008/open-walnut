/**
 * Organize, "Bring stale cards up to date": each agent is asked to bring its stale cards' words up to
 * date, or to flag one Outdated with one line of why (outdated.ts). It is asked to close none.
 *
 * Which cards: the rule of thread-tidy-stale.ts (staleAnswered: open, answered, not watched or snoozed,
 * nothing changed on it for TIDY_STALE_MS, holding a reply he has not reacted to; never one that waits
 * on his decision or holds a question of his without its answer, thread-owed.ts). An answer he has not
 * read keeps no card out. Not that file's floor of three cards nor its cap of eight names: he asked, so
 * one card is enough and every card is named. Never a card flagged Outdated: its agent answered
 * already, and the flag does not move the card's time, so it would be asked about at every press.
 */
import { decisionRefusal, questionRefusal } from '../thread-owed.js';
import { staleAnswered, TIDY_STALE_MS } from '../thread-tidy-stale.js';
import { outdatedOf } from './outdated.js';
import { NEVER_ALWAYS, type OrganizeAction } from './types.js';

const DAYS = TIDY_STALE_MS / (24 * 3_600_000);

export const STALE_PROMPT_DEFAULT = [
  `Nothing moved on the cards below for ${DAYS} days or more. For each, read it (thread_get) and compare it with how things stand now:`,
  '- its words changed: write its current state and summary on it, thread_update {"id":"<th-...>","state":"<state>","reply":"<the summary as it stands now>"};',
  '- its words no longer hold and there is nothing current to put in their place: flag it, thread_update {"id":"<th-...>","outdated":"<one line: why it no longer holds>"};',
  '- it is still right as it stands: leave it.',
  'Close none of these, an outdated one included: he decides what closes.',
].join('\n');

export const staleAction: OrganizeAction = {
  id: 'stale',
  name: 'Bring stale cards up to date',
  line: `Ask each agent to update the words of cards that have not moved in ${DAYS} days, or flag them Outdated.`,
  promptDefault: STALE_PROMPT_DEFAULT,
  never: NEVER_ALWAYS,
  cards(file, ctx) {
    return file.threads
      .filter((t) => staleAnswered(t, ctx.now) && !outdatedOf(t) && !decisionRefusal(t, 'closed') && !questionRefusal(t, 'closed'))
      .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
  },
};
