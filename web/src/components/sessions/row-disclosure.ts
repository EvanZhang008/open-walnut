/**
 * Which disclosures in a session's rows the reader opened, kept by what they
 * show rather than by the element that showed them.
 *
 * A row is drawn again whenever its live block gives way to its saved row
 * (another component), a person's message sent mid-turn is saved, or a
 * subagent's lane turns from its live blocks into its transcript. A reader who
 * had opened a tool run, a tool card or the reasoning saw it fold shut at that
 * moment (2026-11-01), while a finished row must look exactly as it did while
 * streaming, with no flicker or restyling. Each disclosure that a live row and
 * its saved twin both draw names itself by an id both sides know (a tool's
 * toolUseId, a message's msgId) and keeps its state here, per session.
 *
 * Memory only, bounded: a reload starts every disclosure as it was designed to.
 * `tests/web/row-disclosure-ratchet.test.ts` fails on a new open/expanded state
 * in a row component that keeps it in the component alone.
 *
 * The store also says when a disclosure opened (`rowsOpened`): the chat brings what
 * a click opened into view by it, so a row's new control needs no step of its own.
 */
import { createContext, useCallback, useContext, useEffect, useState, type SyntheticEvent } from 'react';

/** The session whose rows these are (SessionChatHistory, the lane viewers). */
export const RowDisclosureScope = createContext<string | null>(null);

const MAX_SCOPES = 40;
const MAX_PER_SCOPE = 2000;
const scopes = new Map<string, Map<string, boolean>>();

function scopeStore(scope: string): Map<string, boolean> {
  let store = scopes.get(scope);
  if (store) {
    // Least recently used goes first: a session still on screen is never dropped.
    scopes.delete(scope);
    scopes.set(scope, store);
  } else {
    store = new Map();
    scopes.set(scope, store);
    if (scopes.size > MAX_SCOPES) {
      const oldest = scopes.keys().next().value!;
      scopes.delete(oldest);
      openedIn.delete(oldest);
    }
  }
  return store;
}

/** Rises each time a disclosure goes from shut to open; `openedIn`: what it stood at when one last did in each scope ('': outside any). */
let opens = 0;
const openedIn = new Map<string, number>();

/**
 * A mark that changes whenever a disclosure of `scope` (a session's rows; null: one drawn outside
 * any) goes from shut to open. A click after which it differs opened something in those rows: the
 * chat brings that into view (opened-row-reveal.ts), whatever the control clicked is. Per scope:
 * a disclosure opened elsewhere on the page in the same moment is not this chat's.
 */
export function rowsOpened(scope: string | null): number {
  return openedIn.get(scope ?? '') ?? 0;
}

function remember(store: Map<string, boolean>, id: string, value: boolean): void {
  store.delete(id);
  store.set(id, value);
  if (store.size > MAX_PER_SCOPE) store.delete(store.keys().next().value!);
}

/**
 * `useState(initial)` for a disclosure, shared with every other element that
 * shows the same thing in this session. With no id or no scope it is plain
 * local state.
 */
export function useRowDisclosure(id: string | undefined, initial: boolean, opts?: {
  /** An id that only stands for the row until it gets its own (a compaction still running): the
   *  row keeps its own state when it leaves it, and nothing stays under it once no row shows it,
   *  so the next row that takes it starts as designed. A row that replaces this one in the same
   *  commit still reads it: it renders before this one's cleanup runs. */
  standIn?: string;
  /** The state is true while the row is SHUT (`folded`, `collapsed`): going false is what opens
   *  it. tests/web/row-disclosure-ratchet.test.ts fails on a state named so that does not say it. */
  trueIs?: 'shut';
  /** Drawn open as it is now (`initial` true), it stays open when it is drawn again after `initial` turned false. */
  staysOpen?: boolean;
}): [boolean, (next: boolean | ((open: boolean) => boolean)) => void] {
  const scope = useContext(RowDisclosureScope);
  const store = scope ? scopeStore(scope) : null;
  const [open, setOpen] = useState(() => (store && id ? store.get(id) : undefined) ?? initial);
  // The same element can come to show another thing (a reasoning row that a
  // tool joins takes the run's id): it picks up what that thing had, or hands
  // its own state to it. React's derived-state pattern: state, not a ref, so a
  // render React throws away leaves nothing half done.
  const [shownId, setShownId] = useState(id);
  let current = open;
  if (shownId !== id) {
    setShownId(id);
    const known = store && id ? store.get(id) : undefined;
    if (known !== undefined && !(opts?.standIn && shownId === opts.standIn)) {
      current = known;
      if (known !== open) setOpen(known);
    } else if (store && id) remember(store, id, open);
  }
  const standIn = opts?.standIn;
  const shut = opts?.trueIs === 'shut';
  const staysOpen = !!opts?.staysOpen && current;
  useEffect(() => { if (staysOpen && store && id && !store.has(id)) remember(store, id, true); }, [store, id, staysOpen]);
  useEffect(() => () => { if (store && standIn && id === standIn) store.delete(id); }, [store, id, standIn]);
  const set = useCallback((next: boolean | ((open: boolean) => boolean)) => {
    setOpen((prev) => {
      const value = typeof next === 'function' ? next(prev) : next;
      if (store && id) remember(store, id, value);
      // Shut to open: the chat shows what opened (rowsOpened).
      if (value !== prev && value !== shut) openedIn.set(scope ?? '', ++opens);
      return value;
    });
  }, [store, id, scope, shut]);
  return [current, set];
}

/** Whether the disclosure `id` of `scope`'s rows is one the reader opened. */
export const rowIsOpen = (scope: string, id: string | undefined): boolean => !!id && scopes.get(scope)?.get(id) === true;

/** A `<details>` kept the same way: spread onto the element. */
export function useDetailsDisclosure(id: string | undefined): { open: boolean; onToggle: (e: SyntheticEvent<HTMLDetailsElement>) => void } {
  const [open, setOpen] = useRowDisclosure(id, false);
  return {
    open,
    onToggle: (e) => {
      const now = e.currentTarget.open;
      if (now !== open) setOpen(now);
    },
  };
}

/** Ids both a live row and its saved twin know. */
export const disclosureIds = {
  /** A tool run or a reasoning stretch: its first member, as `runRowKey`. */
  run: (first: { toolUseId?: string; msgId?: string } | undefined): string | undefined =>
    first?.toolUseId ? `run-${first.toolUseId}` : first?.msgId ? `run-${first.msgId}` : undefined,
  thinking: (msgId: string | undefined): string | undefined => (msgId ? `think-${msgId}` : undefined),
  /** The thought's text inside that line (SessionThinking's step row), and in the turn's fold it goes to. */
  thinkingText: (msgId: string | undefined): string | undefined => (msgId ? `think-${msgId}-text` : undefined),
  /** A reply: the lines Walnut hid from it (HiddenLinesFold). */
  hidden: (msgId: string | undefined): string | undefined => (msgId ? `hidden-${msgId}` : undefined),
  tool: (toolUseId: string | undefined): string | undefined => (toolUseId ? `tool-${toolUseId}` : undefined),
  diff: (toolUseId: string | undefined): string | undefined => (toolUseId ? `diff-${toolUseId}` : undefined),
  diffFull: (toolUseId: string | undefined): string | undefined => (toolUseId ? `difffull-${toolUseId}` : undefined),
  /** A person's message: the hints Walnut sent with it (HiddenHintsFold, experiment chat_hidden_parts). */
  hints: (messageId: string | undefined): string | undefined => (messageId ? `hints-${messageId}` : undefined),
  /** A reply: the one before it that was sent back for its language (HiddenPartFold, experiment chat_hidden_parts). */
  sentBack: (msgId: string | undefined): string | undefined => (msgId ? `sentback-${msgId}` : undefined),
  /** A reply: the one closed line of Walnut's own lines hidden from it (ReplyOwnLines, experiment chat_hidden_parts), one per reply. */
  ownLines: (msgId: string | undefined): string | undefined => (msgId ? `ownlines-${msgId}` : undefined),
  /** A hidden line that stands beside a row (HiddenAsides, experiment chat_hidden_parts): `at` is its row and its place among that row's lines. */
  aside: (at: string | undefined): string | undefined => (at ? `aside-${at}` : undefined),
  /** A person's message: what Walnut added to it. */
  added: (messageId: string | undefined): string | undefined => (messageId ? `added-${messageId}` : undefined),
  /** A row known by its words alone (a system notice, injected context). */
  content: (kind: string, text: string): string => `${kind}-${text.length}-${text.slice(0, 64)}-${text.slice(-64)}`,
  plan: (toolUseId: string | undefined): string | undefined => (toolUseId ? `plan-${toolUseId}` : undefined),
  prompt: (toolUseId: string | undefined): string | undefined => (toolUseId ? `prompt-${toolUseId}` : undefined),
};

/** Test hook: forget every scope. */
export function __resetRowDisclosuresForTests(): void {
  scopes.clear();
}
