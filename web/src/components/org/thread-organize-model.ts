/**
 * The words of Organize on the Threads page (experiment threads_organize): the menu's rows with what
 * each would touch now, and what each step of a run did. Pure: the menu, the confirm and the result
 * panel read these and nothing else, so one wording is said everywhere.
 *
 * Every count comes from the server (the preview before a run, each step's answer after it). The
 * page never counts cards itself here.
 *
 * A preview the server's deadline cut short (`partial`) answers 0 for every count of an action it did
 * not finish. Such a 0 is not "nothing" (`uncounted`): its row says "Could not count in time" and can
 * be pressed, the confirm and a Refresh say the count was not finished, and a run of all keeps the
 * step. An action with any count above 0 was counted (the one that cuts itself, the merge read,
 * answers what it had: at least that many).
 */
import type { OrganizeActionId, OrganizeActionRow, OrganizeMergeList, OrganizePreview, OrganizeResults, OrganizeWho } from '@/api/org-organize';

export const ORGANIZE_WORDS = 'Organize';
/** The key's words while a run is on its way: the wider of the two, whose room the key keeps (ThreadOrganizeKey.tsx). */
export const ORGANIZE_BUSY_WORDS = 'Organizing';
export const ORGANIZE_MENU_HEADING = 'Organize this view';
/** The menu's last line: what no action here ever does. */
export const NONE_SEEN_WORDS = 'None of these marks anything as seen.';
export const NOTHING_WORDS = 'Nothing to do';
/** The word on a card whose agent flagged its words as no longer holding (ThreadOutdated.tsx). */
export const OUTDATED_WORD = 'Outdated';
export const VIEW_PROMPT_WORDS = 'View prompt';
export const RUN_ALL_LINE = 'Says first what cannot be taken back. Merges come back as proposals.';
/** The name of the switch that turns Compact on (src/core/experimental.ts threads_compact): a part of Threads, with no row in Settings. */
export const COMPACT_SWITCH_NAME = 'Several replies you have not seen on one thread become one card';
export const COMPACT_OFF_WORDS = 'Compact is off';
/** Where he turns it on, in place of the row's own line. */
export const COMPACT_OFF_LINE = `"${COMPACT_SWITCH_NAME}" is turned off for this Walnut.`;

/** What the page knows beside the preview. `compactOff`: the Compact experiment is off, so its action combines nothing. */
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

/** How much one action would touch now: 0 means its row has nothing to do. Pure. */
export function previewCount(id: OrganizeActionId, p: OrganizePreview, knows: MenuKnows = {}): number {
  if (id === 'compact') return !knows.compactOff && p.compact.threads > 0 ? p.compact.replies : 0;
  if (id === 'close') return p.close.threads;
  if (id === 'merge') return p.merge.pairs;
  return p.stale.agents > 0 ? p.stale.cards : 0;
}

/** The action's counts are all 0: what a preview answers for an action its deadline did not let finish. Pure. */
function allZero(id: OrganizeActionId, p: OrganizePreview): boolean {
  if (id === 'compact') return p.compact.threads <= 0 && p.compact.replies <= 0;
  if (id === 'close') return p.close.threads <= 0;
  if (id === 'merge') return p.merge.pairs <= 0;
  return p.stale.agents <= 0 && p.stale.cards <= 0 && (p.stale.unreached ?? 0) <= 0;
}

/** What a row, the confirm and a Refresh say for a count the server could not finish in time. */
export const UNCOUNTED_WORDS = 'Could not count in time';
/** The menu's and the confirm's line when any count was cut: a count above 0 is then "at least". */
export const PARTIAL_NOTE = 'The server could not finish counting in time: a step may find more than is listed here.';

/**
 * The preview could not say what this action would touch: it was cut short and answered 0 for all of
 * the action's counts. Never for Compact while it is switched off (that 0 has its own reason). Pure.
 */
export function uncounted(id: OrganizeActionId, p: OrganizePreview, knows: MenuKnows = {}): boolean {
  return !!p.partial && allZero(id, p) && !(id === 'compact' && !!knows.compactOff);
}

/** What the row says a run would touch, or null when that is nothing. Pure. */
export function previewWords(id: OrganizeActionId, p: OrganizePreview, knows: MenuKnows = {}): string | null {
  if (previewCount(id, p, knows) <= 0) return null;
  if (id === 'compact') return `${countOf(p.compact.replies, 'reply', 'replies')} in ${countOf(p.compact.threads, 'thread', 'threads')}`;
  if (id === 'close') return countOf(p.close.threads, 'thread', 'threads');
  if (id === 'merge') return countOf(p.merge.pairs, 'pair', 'pairs');
  return `${countOf(p.stale.agents, 'agent', 'agents')} · ${countOf(p.stale.cards, 'card', 'cards')}`;
}

/** What a row with no count says: why it has nothing to do (Compact switched off, stale cards whose agent is not running, "Nothing to do"), or that its count was not finished. Pure. */
export function nothingWords(id: OrganizeActionId, p: OrganizePreview, knows: MenuKnows = {}): string {
  if (id === 'compact' && knows.compactOff) return COMPACT_OFF_WORDS;
  if (uncounted(id, p, knows)) return UNCOUNTED_WORDS;
  const unreached = p.stale.unreached ?? 0;
  if (id === 'stale' && unreached > 0) return `${countOf(unreached, 'card', 'cards')}: agent not running`;
  return NOTHING_WORDS;
}

/** One row of the menu: the action, what it would touch, and the name of its second control. */
export interface OrganizeMenuRow {
  id: OrganizeActionId;
  name: string;
  line: string;
  /** What a run would touch, "Nothing to do", or "Could not count in time". */
  count: string;
  /** Nothing to do: the row is dimmed and cannot be pressed. */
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

/** Every action has nothing to do: "Run all four…" cannot be pressed either. A count that was not finished is not nothing. Pure. */
export function nothingAtAll(actions: readonly OrganizeActionRow[], preview: OrganizePreview, knows: MenuKnows = {}): boolean {
  return actions.every((a) => previewCount(a.id, preview, knows) <= 0 && !uncounted(a.id, preview, knows));
}

/** The request as a run carries it from his press: the preview's counts, or `uncounted` when they were not finished; `who`: the names the server gave. */
export interface RequestCount { agents: number; cards: number; uncounted?: true; who?: OrganizeWho }

/** The request the step that sends would make, as the preview counted it at his press. Pure. */
export function requestOf(p: OrganizePreview): RequestCount {
  const who = p.who?.stale;
  return { agents: p.stale.agents, cards: p.stale.cards, ...(uncounted('stale', p) ? { uncounted: true as const } : {}), ...(who ? { who } : {}) };
}

const titleOf = (title: string): string => title.trim() || 'an untitled task';
/** Why a task's agent takes no request now, in the words of a list: "no session", "session stopped". */
const WHY_WORDS: Record<'no_session' | 'stopped', string> = { no_session: 'no session', stopped: 'session stopped' };
const andMore = (parts: string[], more: number | undefined): string => [...parts, ...((more ?? 0) > 0 ? [`and ${more} more`] : [])].join(', ');

/**
 * The agents with stale cards as the menu read them, by name, each with its cards: "Agents with stale cards now: Garden
 * lead (2 cards), Plot 2 (1 card)". "Now": like the counts beside them, they were read when the menu
 * opened, and the request goes to whoever is stale when it is sent (in a run of all, after the close
 * step). Null: no agent to ask, or a server that names none. Pure.
 */
export function requestToWords(p: RequestCount): string | null {
  const agents = p.who?.agents ?? [];
  if (!agents.length) return null;
  return `Agents with stale cards now: ${andMore(agents.map((a) => `${titleOf(a.title)} (${countOf(a.cards, 'card', 'cards')})`), p.who?.more)}.`;
}

/**
 * The tasks whose stale cards the request leaves out, each with why: "Not asked: Compost bin (no
 * session), Plot 3 (session stopped)". Nothing wakes them: a session he stopped stays stopped. Null:
 * none. Pure.
 */
export function requestNotAskedWords(p: RequestCount): string | null {
  const rows = p.who?.unreached ?? [];
  if (!rows.length) return null;
  return `Not asked: ${andMore(rows.map((u) => `${titleOf(u.title)} (${WHY_WORDS[u.why] ?? 'not running'})`), p.who?.moreUnreached)}.`;
}

/** A request may go out: an agent was counted, or the count was not finished (so none is ruled out). Pure. */
export function mayRequest(r: RequestCount | undefined): boolean {
  return !!r && (r.agents > 0 || !!r.uncounted);
}

/**
 * The request the last step sends, as the confirm and the progress name it: "the request to about 3
 * agents for 7 stale cards". "About": the counts were read when the menu opened, and the request
 * goes to the agents whose cards are stale when the step runs. The result says the real numbers.
 * With the count not finished it names no number at all. Pure.
 */
export function requestWords(p: RequestCount): string {
  if (p.uncounted) return 'the request to the agents whose cards are stale (how many could not be counted in time)';
  return `the request to about ${countOf(p.agents, 'agent', 'agents')} for ${countOf(p.cards, 'stale card', 'stale cards')}`;
}

/** What the step that sends says when the run leaves it out: his confirm promised no request. */
export const NO_AGENT_WORDS = 'not sent: no stale card had an agent to ask';

/**
 * The steps of "Run all four…", in the registry's order. With no agent to ask when the menu was
 * read, the confirm says no request will be sent, so the step that sends is left out of the run
 * (`skip`: what its row says): an agent that turns up minutes later is never asked on a press that
 * was told nothing would go. When the count of agents was not finished, nothing was promised: the
 * confirm says the request may go, and the step stays. Pure.
 */
export function runAllSteps(actions: readonly OrganizeActionRow[], preview: OrganizePreview): Array<{ id: OrganizeActionId; name: string; skip?: string }> {
  return actions.map((a) => ({ id: a.id, name: a.name, ...(a.id === 'stale' && !mayRequest(requestOf(preview)) ? { skip: NO_AGENT_WORDS } : {}) }));
}

/** What the confirm of "Run all four…" says each step will do, in the registry's order. Pure. */
export function confirmSteps(actions: readonly OrganizeActionRow[], preview: OrganizePreview, knows: MenuKnows = {}): Array<{ id: OrganizeActionId; name: string; words: string }> {
  return actions.map((a) => {
    const words = previewWords(a.id, preview, knows);
    // Not counted in time: the step runs on what it finds (the one that sends says so in the line about the request).
    if (!words && uncounted(a.id, preview, knows)) return { id: a.id, name: a.name, words: a.id === 'stale' ? `${UNCOUNTED_WORDS}: asked at the last step` : `${UNCOUNTED_WORDS}: it runs on what it finds` };
    if (!words) return { id: a.id, name: a.name, words: nothingWords(a.id, preview, knows) };
    if (a.id === 'compact') return { id: a.id, name: a.name, words: `${words}: one card per thread` };
    if (a.id === 'close') return { id: a.id, name: a.name, words: `${words}: every reply already seen` };
    if (a.id === 'merge') return { id: a.id, name: a.name, words: `${words} to read: proposals only` };
    return { id: a.id, name: a.name, words: `${words}: asked at the last step` };
  });
}

/** The confirm's plain words about the one thing that cannot be taken back. `p`: the request as counted (requestOf). Pure. */
export function confirmSendWords(p: RequestCount): string {
  if (!mayRequest(p)) return 'No request to agents will be sent: no stale card has an agent to ask now.';
  return `Cannot be taken back once sent: ${requestWords(p)}. It is sent only at the last step, to the agents whose cards are stale when the run reaches it; Stop before then and it is not sent.`;
}
export const CONFIRM_UNDO_WORDS = 'Can be undone: compacts and closes, and each merge you apply.';
export const CONFIRM_SEEN_WORDS = 'Nothing is marked seen. Stop keeps what is already done.';
/** The title of the confirm of the one action that sends, pressed alone: no count, the message says about how many. */
export const CONFIRM_STALE_TITLE = 'Send the request to agents?';

/** The confirm of the one action that sends, pressed alone. `p`: the request as counted (requestOf). Pure. */
export function confirmStaleWords(p: RequestCount): string {
  return `This sends ${requestWords(p)}. Once sent it cannot be taken back. Nothing is closed and nothing is marked seen.`;
}

/**
 * What one finished step did, in numbers. `quiet`: it found nothing to do. `unfinished`: it ended with
 * all its work left for another press, so it carries no check mark. `undone`: what it changed was
 * taken back since, all of it (no check mark either) or part of it (thread-organize-undo.ts doneNow).
 */
export interface StepDone { words: string; quiet: boolean; details: string[]; unfinished?: true; undone?: 'all' | 'part' }

const names = (rows: ReadonlyArray<{ title: string }>): string => rows.map((r) => titleOf(r.title)).join(', ');
/** The tasks no agent took the request for, each with why: "Compost bin (no session), Plot 3 (session stopped)". */
/** How many of them a result names before "and n more": a long list never pushes the panel's keys away. */
export const UNREACHED_SHOWN = 5;
const unreachedNames = (rows: OrganizeResults['stale']['unreached']): string =>
  andMore(rows.slice(0, UNREACHED_SHOWN).map((u) => `${titleOf(u.title)} (${WHY_WORDS[u.why] ?? 'not running'})`), rows.length - UNREACHED_SHOWN);
/** Under them: what brings their cards in. A Retry would not: it asks again only the agents a request failed to reach. */
export const UNREACHED_NOTE = 'Start or resume their sessions, then run this step again.';

/** What a compact step did: "Combined 9 replies into 3". Pure. */
export function compactDone(r: OrganizeResults['compact']): StepDone {
  if ('off' in r) return { words: `Not run: ${COMPACT_OFF_WORDS}`, quiet: true, details: [COMPACT_OFF_LINE] };
  const replies = r.compacted.reduce((n, c) => n + c.parts, 0);
  if (!r.compacted.length) return { words: 'Nothing to combine', quiet: true, details: [] };
  return { words: `Combined ${countOf(replies, 'reply', 'replies')} into ${r.compacted.length}`, quiet: false, details: [] };
}

/** What the close step says of threads whose read came back with an answer the server could not read. */
const UNREADABLE_WORDS = 'the model\'s answer could not be read';

/**
 * What a close step did: "Closed 12 threads", how many it kept open, and how many the model did not
 * get to. It found nothing ("Nothing to close", quiet) only when no thread could be closed at all:
 * a run that kept threads open or left some for the next press says that, and says when the model's
 * answer could not be read, never that there was nothing (2026-12-17: 3 threads the menu counted
 * were left unread, under "Nothing to close" and a head that said "Nothing to do."). Pure.
 */
export function closeDone(r: OrganizeResults['close']): StepDone {
  const keptWords = r.kept.length ? `Kept ${countOf(r.kept.length, 'thread', 'threads')} open` : '';
  const left = r.left ?? 0;
  const unreadable = r.unreadable ?? 0;
  const leftWords = left > 0 ? `${left} more left for the next run` : '';
  if (!r.closed.length) {
    if (keptWords) return { words: keptWords, quiet: false, details: [leftWords, unreadable > 0 ? `For ${unreadable} of them ${UNREADABLE_WORDS}` : ''].filter(Boolean) };
    if (unreadable > 0) return { words: `None closed: ${UNREADABLE_WORDS}`, quiet: false, details: [`${countOf(left, 'thread', 'threads')} left for the next run`], unfinished: true };
    if (left > 0) return { words: `None closed: ${countOf(left, 'thread', 'threads')} left for the next run`, quiet: false, details: [], unfinished: true };
    return { words: 'Nothing to close', quiet: true, details: [] };
  }
  // No model's reading of them and no answer at all: the rule alone decided.
  const details = [keptWords, leftWords, unreadable > 0 ? `For ${unreadable} of them ${UNREADABLE_WORDS}` : '', r.model === false ? 'No model read them: closed by the rule alone' : ''].filter(Boolean);
  return { words: `Closed ${countOf(r.closed.length, 'thread', 'threads')}`, quiet: false, details };
}

/** What a merge step did: "2 merges proposed". Nothing is merged by it. Pure. */
export function mergeDone(r: OrganizeResults['merge']): StepDone {
  if (!r.proposals.length) return { words: 'No merges proposed', quiet: true, details: [] };
  return { words: `${countOf(r.proposals.length, 'merge', 'merges')} proposed`, quiet: false, details: [] };
}

export const SENT_ONCE_WORDS = 'cannot be taken back';

/** The agents the request was not handed to, by name: said under the step, beside its Retry. Pure. */
export function notDeliveredWords(r: Pick<OrganizeResults['stale'], 'failed'>): string | null {
  return r.failed.length ? `Not delivered to: ${names(r.failed)}` : null;
}
/** What the Retry beside them does: the same request id again, which the server sends only to those. */
export const RESEND_WORDS = 'Retry';
export const RESEND_NOTE = 'Sends it to them only: nobody is asked twice.';

/** What the step that sends says when every card it found was asked within the hour, by another run: this run sent nothing. */
export const ASKED_BEFORE_WORDS = 'Already asked within the hour: nothing sent';

/** Whose Organize asked the cards left out, by title: " by Garden lead, Plot 2"; '' when the server does not say. Pure. */
function askedByWords(by: OrganizeResults['stale']['askedBy']): string {
  const who = (by ?? []).map((x) => x.title.trim()).filter(Boolean);
  return who.length ? ` by ${who.join(', ')}` : '';
}

/**
 * What the stale step did, in the real numbers: who the request went to, about how many cards, and
 * who it could not reach, by name and why (no session, or one a person stopped: no Retry asks them,
 * since nothing here starts a session or wakes one he stopped; the next press does once they run). Only the rows of THIS run are said as sent: a run whose cards
 * were all asked within the hour by another run (`already` with no row of its own) says that nothing
 * was sent. A request recorded as asked whose hand-over is not confirmed (`unsure`: the server
 * stopped in between) is said as that, never as sent. Pure.
 */
export function staleDone(r: OrganizeResults['stale']): StepDone {
  const details: string[] = [];
  if (r.unreached.length) details.push(`Could not reach: ${unreachedNames(r.unreached)}`, UNREACHED_NOTE);
  if ((r.askedBefore ?? 0) > 0) details.push(`${countOf(r.askedBefore!, 'card', 'cards')} left out: asked within the hour${askedByWords(r.askedBy)}`);
  const unsure = r.unsure ?? [];
  if (unsure.length) details.push(`Asked, delivery not confirmed: ${names(unsure)}`);
  const n = r.sent.length;
  if (r.already) {
    if (n) return { words: `Request already sent to ${countOf(n, 'agent', 'agents')} · not sent again`, quiet: false, details };
    if (unsure.length) return { words: `Request asked of ${countOf(unsure.length, 'agent', 'agents')} · delivery not confirmed · not sent again`, quiet: false, details };
    return { words: r.failed.length ? 'Request not delivered' : ASKED_BEFORE_WORDS, quiet: false, details };
  }
  if (!n) return { words: r.failed.length ? 'Request not delivered' : 'No request sent', quiet: !r.failed.length, details };
  const cards = r.sent.reduce((sum, x) => sum + x.cards, 0);
  return { words: `Request sent to ${countOf(n, 'agent', 'agents')} about ${countOf(cards, 'card', 'cards')} · ${SENT_ONCE_WORDS}`, quiet: false, details };
}

/** What a finished step did, by its action. Pure. */
export function stepDone<A extends OrganizeActionId>(id: A, result: OrganizeResults[A]): StepDone {
  if (id === 'compact') return compactDone(result as OrganizeResults['compact']);
  if (id === 'close') return closeDone(result as OrganizeResults['close']);
  if (id === 'merge') return mergeDone(result as OrganizeResults['merge']);
  return staleDone(result as OrganizeResults['stale']);
}

/** How many closed threads the result lists before "Show all n". */
export const CLOSED_SHOWN = 3;

/** "Show all 12" / "Show fewer". Pure. */
export function showAllWords(n: number, open: boolean): string {
  return open ? 'Show fewer' : `Show all ${n}`;
}

/** "a", "a and b", "a, b, and c". Pure. */
const listed = (parts: readonly string[]): string => (parts.length <= 2 ? parts.join(', and ') : `${parts.slice(0, -1).join(', ')}, and ${parts[parts.length - 1]}`);

/**
 * What "Undo all" takes back and what it cannot, said beside it before he presses. Null: the run
 * changed nothing that can be taken back.
 *
 *   compacts, closes   what a press would take back NOW (not what is already back, not a close that
 *                      is no longer Organize's);
 *   any                the run made a change of that kind at all;
 *   proposals, merged  the merge proposals of THIS run still listed and the ones of them he applied
 *                      (thread-organize-undo.ts runMerges: read from the node's live list, never a
 *                      pair of an earlier run): Undo all leaves both;
 *   sent               a request of THIS run went out (thread-organize-undo.ts requestSent);
 *   outdated           closes that took an Outdated mark off: a Reopen does not bring it back.
 * Pure.
 */
export function undoAllNote(x: { compacts: number; closes: number; any?: boolean; sent: boolean; proposals: number; merged?: number; outdated?: number }): string | null {
  const can: string[] = [];
  if (x.compacts > 0) can.push(countOf(x.compacts, 'compact', 'compacts'));
  if (x.closes > 0) can.push(countOf(x.closes, 'close', 'closes'));
  if (!can.length && !x.any) return null;
  const cannot: string[] = [];
  if (x.sent) cannot.push('the request to agents cannot be taken back');
  if (x.proposals > 0) cannot.push(`the ${countOf(x.proposals, 'merge proposal stays', 'merge proposals stay')} listed`);
  if ((x.merged ?? 0) > 0) cannot.push(`the ${countOf(x.merged!, 'merge you applied stays', 'merges you applied stay')} merged (Split back each)`);
  if ((x.outdated ?? 0) > 0) cannot.push(`${countOf(x.outdated!, 'Outdated mark', 'Outdated marks')} a close took off ${x.outdated === 1 ? 'does' : 'do'} not come back`);
  return `${can.length ? `Undoes ${can.join(' and ')}` : 'Nothing is left to undo'}${cannot.length ? `; ${listed(cannot)}` : ''}.`;
}

/** The key that opens the list of what a run changed: "Each change (5)"; with nothing changed, what it kept open. Pure. */
export function eachChangeWords(changes: number, kept: number): string {
  return changes > 0 ? `Each change (${changes})` : `Kept open (${kept})`;
}

/**
 * Whether a thread the run closed is still closed by Organize, as the node's live list reads it:
 *   organize   yes (or the list has not caught up): Reopen takes it back;
 *   reopened   it was reopened since, on its card or elsewhere: nothing to take back;
 *   yours      he closed it himself since: Reopen and Undo all leave his close alone;
 *   other      closed again since by its node or by Walnut: left alone too;
 *   merged     merged into another thread since: it lives there now;
 *   moved      moved to another node since: the same.
 * Who closed it is the shared rule's answer (thread-organize-undo.ts closeNowOf).
 */
export type CloseNow = 'organize' | 'reopened' | 'yours' | 'other' | 'merged' | 'moved';

/** What a closed row says in place of its Reopen key when the close is no longer Organize's. Pure. */
export function closeSinceWords(now: CloseNow): string | null {
  if (now === 'reopened') return 'Reopened since';
  if (now === 'yours') return 'You closed it since';
  if (now === 'other') return 'Closed again since';
  if (now === 'merged') return 'Merged into another thread since';
  if (now === 'moved') return 'Moved to another node since';
  return null;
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
export const NEVER_HEADING = 'What the server never lets this action do';
export const NEVER_NOTE = 'Changing the prompt does not change these: the server checks every result.';

/** One merge proposal's line: how sure, and why they are one subject. Pure. */
export function proposalWords(p: { sure: boolean; why: string }): string {
  const why = p.why.trim();
  return `${p.sure ? 'Sure' : 'Not sure'}${why ? `: ${why}` : ''}`;
}
export const MERGES_NOTE = 'Nothing merges until you apply. Each pair is checked again when you do.';
/** "Apply all (2)". Pure. */
export function applyAllWords(n: number): string {
  return `Apply all (${n})`;
}
/** Below this many pairs each pair's own Apply is the whole offer. */
export const APPLY_ALL_FROM = 2;

/** The head of the merges section: what is left to check and what he merged. Pure. */
export function mergesHeadWords(proposed: number, merged: number): string {
  if (proposed > 0) return `${countOf(proposed, 'merge', 'merges')} to check`;
  return merged > 0 ? countOf(merged, 'merge', 'merges') + ' applied' : 'Merge proposals';
}

export const MERGES_ROW_NAME = 'Merges';
export const MERGES_ROW_LINE = 'Check the merges proposed, or split back one you applied.';
/** The menu's row that opens the merges, with what it holds; null when the node has neither a proposal nor a merge to split back. Pure. */
export function mergesRowWords(list: Pick<OrganizeMergeList, 'proposals' | 'merged'> | null): string | null {
  const proposed = list?.proposals.length ?? 0;
  const merged = list?.merged.length ?? 0;
  if (!proposed && !merged) return null;
  return [proposed ? `${proposed} to check` : '', merged ? `${merged} merged` : ''].filter(Boolean).join(' · ');
}
