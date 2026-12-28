/**
 * The words of Organize on the Threads page (experiment threads_organize): the menu's rows with whom
 * each would ask now, what the confirm says before a press sends, and whom it asked. Pure: the menu,
 * the confirm and the panel read these and nothing else, so one wording is said everywhere.
 *
 * A press changes no card. It sends one message to each agent that keeps cards the action asks about,
 * and "Run all" is one message too, with every action in it. The agent then does what it judges.
 *
 * Every count comes from the server. A preview its deadline cut short (`partial`) answers 0 for what it
 * did not get to: such a 0 is not "nothing" (`uncounted`), its row says "Could not count in time" and
 * can be pressed, and the confirm says the count was not finished.
 */
import type { OrganizeActionId, OrganizeActionRow, OrganizeAsk, OrganizePreview, OrganizeResult, OrganizeSent, OrganizeWho } from '@/api/org-organize';

export const ORGANIZE_WORDS = 'Organize';
/** The key's words while a press is on its way: the wider of the two, whose room the key keeps (ThreadOrganizeKey.tsx). */
export const ORGANIZE_BUSY_WORDS = 'Organizing';
export const ORGANIZE_MENU_HEADING = 'Organize this view';
/** The menu's last line: what holds of every action here. */
export const NONE_SEEN_WORDS = 'Each one asks the agents that keep the cards. None of these marks anything as seen.';
export const NOTHING_WORDS = 'Nothing to do';
/** A row whose cards were all asked about by a press of the last hour. */
export const ASKED_WORDS = 'Asked within the hour';
/** The word on a card whose agent flagged its words as no longer holding (ThreadOutdated.tsx). */
export const OUTDATED_WORD = 'Outdated';
export const VIEW_PROMPT_WORDS = 'View prompt';
export const RUN_ALL_LINE = 'One message to each agent, with all of these in it.';
/** The name of the switch that turns Compact on (src/core/experimental.ts threads_compact): a part of Threads, with no row in Settings. */
export const COMPACT_SWITCH_NAME = 'Several replies you have not seen on one thread become one card';
export const COMPACT_OFF_WORDS = 'Compact is off';
/** Where he turns it on, in place of the row's own line. */
export const COMPACT_OFF_LINE = `"${COMPACT_SWITCH_NAME}" is turned off for this Walnut.`;

/** What the page knows beside the preview. `compactOff`: the Compact experiment is off, so its action asks nobody. */
export interface MenuKnows { compactOff?: boolean }

/** "1 thread", "12 threads". Pure. */
export function countOf(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

const NUMBER_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
/** "Run all four…": the count of actions as a word while it has one. Pure. */
export function runAllWords(n: number): string {
  return `Run all ${NUMBER_WORDS[n] ?? n}…`;
}

/** What a row and the confirm say for a count the server could not finish in time. */
export const UNCOUNTED_WORDS = 'Could not count in time';
/** The menu's and the confirm's line when any count was cut: a count above 0 is then "at least". */
export const PARTIAL_NOTE = 'The server could not finish counting in time: more agents and cards than are listed here may be asked.';

/** The server counts this ask in the numbers this page reads: a page opened before an update met another shape, and wrote "undefined threads" (2026-12-28). */
const counted = (c: OrganizePreview[OrganizeAsk] | undefined): boolean => Number.isFinite(c?.agents) && Number.isFinite(c?.cards);

/** The preview could not say whom this press would reach: it was cut short and answered 0 for all of it. Never for Compact while it is switched off (that 0 has its own reason). Pure. */
export function uncounted(ask: OrganizeAsk, p: OrganizePreview, knows: MenuKnows = {}): boolean {
  const c = p[ask];
  if (!counted(c)) return true;
  return !!p.partial && c.agents <= 0 && c.cards <= 0 && c.unreached <= 0 && !(ask === 'compact' && !!knows.compactOff);
}

/** Whom a press would ask, "2 agents · 7 cards", or null when that is nobody. Pure. */
export function previewWords(ask: OrganizeAsk, p: OrganizePreview, knows: MenuKnows = {}): string | null {
  const c = p[ask];
  if (!counted(c) || c.agents <= 0 || (ask === 'compact' && knows.compactOff)) return null;
  return `${countOf(c.agents, 'agent', 'agents')} · ${countOf(c.cards, 'card', 'cards')}`;
}

/** What a row with no count says: why it has nothing to do (Compact switched off, cards whose agent is not running, "Nothing to do"), or that its count was not finished. Pure. */
export function nothingWords(id: OrganizeActionId, p: OrganizePreview, knows: MenuKnows = {}): string {
  if (id === 'compact' && knows.compactOff) return COMPACT_OFF_WORDS;
  if (uncounted(id, p, knows)) return UNCOUNTED_WORDS;
  const { unreached, asked } = p[id];
  if (asked) return ASKED_WORDS;
  return unreached > 0 ? `${countOf(unreached, 'card', 'cards')}: agent not running` : NOTHING_WORDS;
}

/** One row of the menu: the action, whom it would ask, and the name of its second control. */
export interface OrganizeMenuRow {
  id: OrganizeActionId;
  name: string;
  line: string;
  /** Whom a press would ask, "Nothing to do", or "Could not count in time". */
  count: string;
  /** Nobody to ask: the row is dimmed and cannot be pressed. */
  nothing: boolean;
  /** Its count was not finished in time: not "nothing", so the row can be pressed. */
  uncounted?: true;
  /** The name of the row's "View prompt" control, which says whose prompt it opens. */
  promptLabel: string;
}

/** The menu's rows, in the registry's order. Pure. */
export function menuRows(actions: readonly OrganizeActionRow[], preview: OrganizePreview, knows: MenuKnows = {}): OrganizeMenuRow[] {
  return actions.map((a) => {
    const words = previewWords(a.id, preview, knows);
    const off = a.id === 'compact' && !!knows.compactOff;
    const cut = words === null && uncounted(a.id, preview, knows);
    return { id: a.id, name: a.name, line: off ? COMPACT_OFF_LINE : a.line, count: words ?? nothingWords(a.id, preview, knows), nothing: words === null && !cut, ...(cut ? { uncounted: true as const } : {}), promptLabel: `${VIEW_PROMPT_WORDS}: ${a.name}` };
  });
}

/** Nobody to ask for any action: "Run all four…" cannot be pressed either. A count that was not finished is not nothing. Pure. */
export function nothingAtAll(preview: OrganizePreview): boolean {
  return !(preview.all?.agents > 0) && !uncounted('all', preview);
}

const titleOf = (title: string): string => title.trim() || 'an untitled task';
/** Why a task's agent takes no request now, in the words of a list: "no session", "session stopped". */
const WHY_WORDS: Record<'no_session' | 'stopped', string> = { no_session: 'no session', stopped: 'session stopped' };
const andMore = (parts: string[], more: number | undefined): string => [...parts, ...((more ?? 0) > 0 ? [`and ${more} more`] : [])].join(', ');

/** The agents a press would ask, by name, each with its cards: "Goes to: Garden lead (2 cards), Plot 2 (1 card)." They were read when the menu opened. Null: nobody to name. Pure. */
export function askToWords(who: OrganizeWho | undefined): string | null {
  const agents = who?.agents ?? [];
  if (!agents.length) return null;
  return `Goes to: ${andMore(agents.map((a) => `${titleOf(a.title)} (${countOf(a.cards, 'card', 'cards')})`), who?.more)}.`;
}

/** The tasks whose cards the request leaves out, each with why. Nothing wakes them: a session he stopped stays stopped. Null: none. Pure. */
export function notAskedWords(who: OrganizeWho | undefined): string | null {
  const rows = who?.unreached ?? [];
  if (!rows.length) return null;
  return `Not asked: ${andMore(rows.map((u) => `${titleOf(u.title)} (${WHY_WORDS[u.why] ?? 'not running'})`), who?.moreUnreached)}.`;
}

/** What the confirm says a press sends, and that nothing takes it back. "About": the counts were read when the menu opened. Pure. */
export function confirmSendWords(ask: OrganizeAsk, p: OrganizePreview): string {
  const c = p[ask];
  const to = uncounted(ask, p) ? 'the agents that keep the cards (how many could not be counted in time)' : `about ${countOf(c.agents, 'agent', 'agents')}, on ${countOf(c.cards, 'card', 'cards')}`;
  return `This sends one message to ${to}. Once sent it cannot be taken back.`;
}
/** What follows a press: whose judgement it is and what an Undo still takes back. */
export const CONFIRM_THEN_WORDS = 'Each agent decides on its own cards. Replies it combines and cards it merges can be undone on the card, and a card it closes can be opened again.';

/** What the confirm of "Run all four…" lists: each action and whom it asks. Pure. */
export function confirmRows(actions: readonly OrganizeActionRow[], preview: OrganizePreview, knows: MenuKnows = {}): Array<{ id: OrganizeActionId; name: string; words: string }> {
  return actions.map((a) => ({ id: a.id, name: a.name, words: previewWords(a.id, preview, knows) ?? nothingWords(a.id, preview, knows) }));
}

/** What a press did, in one sentence, and the lines under it. */
export interface AskSaid { words: string; details: string[] }

const names = (rows: ReadonlyArray<{ title: string }>): string => rows.map((r) => titleOf(r.title)).join(', ');
/** How many tasks a line names before "and n more": a long list never pushes the panel's keys away. */
export const NAMES_SHOWN = 5;
/** Under the ones not reached: what brings their cards in. A Retry would not: it asks again only the agents a request failed to reach. */
export const UNREACHED_NOTE = 'Start or resume their sessions, then press Organize again.';

/** The agents the request was not handed to, by name: said beside its Retry. Pure. */
export function notDeliveredWords(r: OrganizeResult | undefined): string | null {
  return r && !('off' in r) && r.failed.length ? `Not delivered to: ${names(r.failed)}` : null;
}
/** What the Retry beside them does: the same request id again, which the server sends only to those. */
export const RESEND_NOTE = 'Sends it to them only: nobody is asked twice.';

/** What a press says when every card it found was asked within the hour, by another press: this one sent nothing. */
export const ASKED_BEFORE_WORDS = 'Already asked within the hour: nothing sent';

/** Whose Organize asked the cards left out, by title: " by Garden lead, Plot 2"; '' when the server does not say. Pure. */
function askedByWords(by: OrganizeSent['askedBy']): string {
  const who = (by ?? []).map((x) => x.title.trim()).filter(Boolean);
  return who.length ? ` by ${who.join(', ')}` : '';
}

/**
 * What a press did, in the real numbers: whom it asked and about how many cards, and whom it could not
 * reach, by name and why. Only the rows of THIS press are said as asked: one whose cards were all asked
 * within the hour by another (`already` with no row of its own) says that nothing was sent. A request
 * recorded as asked whose hand-over is not confirmed (`unsure`: the server stopped in between) is said
 * as that, never as sent. Pure.
 */
export function askSaid(r: OrganizeResult): AskSaid {
  if ('off' in r) return { words: `Nobody was asked: ${COMPACT_OFF_WORDS}`, details: [COMPACT_OFF_LINE] };
  const details: string[] = [];
  const unsure = r.unsure ?? [];
  if (r.sent.length) details.push(`Asked: ${andMore(r.sent.slice(0, NAMES_SHOWN).map((x) => `${titleOf(x.title)} (${countOf(x.cards, 'card', 'cards')})`), r.sent.length - NAMES_SHOWN)}`, 'Each decides on its own cards. Until it does, they stay as they are.');
  if (r.unreached.length) details.push(`Could not reach: ${andMore(r.unreached.slice(0, NAMES_SHOWN).map((u) => `${titleOf(u.title)} (${WHY_WORDS[u.why] ?? 'not running'})`), r.unreached.length - NAMES_SHOWN)}`, UNREACHED_NOTE);
  if ((r.askedBefore ?? 0) > 0) details.push(`${countOf(r.askedBefore!, 'card', 'cards')} left out: asked within the hour${askedByWords(r.askedBy)}`);
  if (unsure.length) details.push(`Asked, delivery not confirmed: ${names(unsure)}`);
  const agents = (n: number): string => countOf(n, 'agent', 'agents');
  if (r.already && r.sent.length) return { words: `Already asked ${agents(r.sent.length)}: not sent again`, details };
  if (r.already && unsure.length) return { words: `Asked ${agents(unsure.length)}, delivery not confirmed: not sent again`, details };
  if (r.sent.length) return { words: `Asked ${agents(r.sent.length)} about ${countOf(r.sent.reduce((n, x) => n + x.cards, 0), 'card', 'cards')}`, details };
  if (r.failed.length) return { words: 'The message was not delivered', details };
  return { words: r.already ? ASKED_BEFORE_WORDS : 'Nobody was asked', details };
}

/** A prompt's line saying whose words are in force. `when`: his version's time as the page says times. Pure. */
export function promptOwnerWords(p: { overridden: boolean; at?: string }, when: (at: string) => string): string {
  if (!p.overridden) return 'This is Walnut’s default.';
  return p.at ? `This is your own version, saved ${when(p.at)}.` : 'This is your own version.';
}
/** Under an emptied field, with Save off: an empty prompt is no version of his, and removing his version asks first. Pure. */
export function emptyPromptWords(overridden: boolean): string {
  return overridden ? 'Empty: use Reset to default.' : 'Empty: nothing to save. Walnut’s default stays in force.';
}
export const NEVER_HEADING = 'What holds whatever the prompt says';
export const NEVER_NOTE = 'Changing the prompt does not change these.';

/** The head of the merges section. Pure. */
export function mergesHeadWords(merged: number): string {
  return merged > 0 ? countOf(merged, 'merge', 'merges') : 'Merges';
}

export const MERGES_ROW_NAME = 'Merges';
export const MERGES_ROW_LINE = 'Threads an agent merged. Undo makes one two threads again.';
/** The menu's row that opens the merges, with how many can be undone; null when there is none. Pure. */
export function mergesRowWords(merged: readonly unknown[] | null): string | null {
  return merged?.length ? `${merged.length} merged` : null;
}
