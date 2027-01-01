/**
 * Switching a task's engine from its session's composer (core/sessions/engine-switch.ts).
 *
 * The picker's engine rail is unlocked for a task session. Picking another
 * engine (and its model) and closing the picker switches at once, with no
 * further step: a running turn is stopped, and the task's NEW
 * session goes on from the conversation, from a summary of it by default (`move_summary_first`). A message sent while the
 * picker still holds a pick starts the new session with it. Picking the session's
 * own engine again undoes the pick. The new session runs on the same host, so an
 * engine that host cannot run is greyed out in the rail, with the host's reason.
 *
 * Every panel follows the task to its new session, whichever host draws it
 * (SessionPanel follows by itself when its host does not), and a panel that opens
 * on a session a switch replaced shows the task's current one, except one opened
 * on purpose from the task's earlier sessions (markOpenedOnPurpose).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { noteGoesOn, SESSION_GOES_ON_EVENT, type SessionGoesOn } from '@/utils/open-session';
import { useSetOnChange } from '@/hooks/useSetOnChange';
import { useResetOnChange } from '@/hooks/useResetOnChange';
import { localHostWords } from '@/utils/host-display-label';
import { useHostDisplayLabels, useServerPlatform } from '@/hooks/useHostDisplayLabel';
import type { Task } from '@open-walnut/core';
import type { SessionRecord } from '@/types/session';
import { LOCAL_HOST } from '@/api/transfer';
import { cancelEngineSwitch, switchTaskEngine, SwitchSuperseded } from '@/api/engine-switch';
import { useEvent } from '@/hooks/useWebSocket';
import { useCommittedRef } from '@/hooks/useCommittedRef';
import { browserGaveUp } from '@/utils/request-failure';
import { engineEntry, hostEngineLockReason, resolveEngine } from '@/utils/engines';
import type { EngineCatalogEntry } from '@/utils/engines';
import { useHostEngineAvailability } from '@/hooks/useHostEngineAvailability';
import type { SessionSendOptions } from '@/hooks/useSessionSend';
import type { QueuedCancelledWire } from '@/hooks/handed-back';
import { warmSessionOpen } from '@/api/session-open-prime';
import { log } from '@/utils/log';
import { EngineSignInButton, parseNotSignedIn } from './EngineSignInNote';
import '@/styles/engine-switch.css';

export interface EngineSwitchPick {
  engine: string;
  model?: string;
  effort?: string;
}

type ServerSwitch = NonNullable<Task['engine_switch']>;

/** Sessions the user opened on purpose from a task's earlier sessions: those stay as they are. */
const openedOnPurpose = new Set<string>();
export function markOpenedOnPurpose(sessionId: string): void { openedOnPurpose.add(sessionId); }

/**
 * A transfer whose window was gone ended without going through (TransferDialogHost): the line over the task's message box
 * tells it, so no window comes back over what is being typed. Cancelled by the panel that took it.
 */
export const TRANSFER_MISSED_EVENT = 'walnut:transfer-missed';
export interface TransferMissed { taskId: string; engine: string; host?: string; error: string; unconfirmed?: true;
  /** When it was asked for, on the server's clock. */
  asked: number;
}

/** A fetch that never got an answer ("Load failed", "Failed to fetch", a deadline), after every retry. */
function noAnswer(err: unknown): boolean {
  return err instanceof TypeError || browserGaveUp(err);
}

function errorText(err: unknown): string {
  const body = (err as { body?: { error?: unknown } } | null)?.body;
  if (body && typeof body.error === 'string') return body.error;
  if (noAnswer(err)) {
    return 'Walnut did not answer for 90 seconds (it may be restarting). If the engine shown here did not change, pick it again once Walnut is back';
  }
  return err instanceof Error ? err.message : String(err);
}

/**
 * Whether the picker beside this session's box switches its task's engine. A session a switch is replacing now still
 * does: one that stopped its turn retires it before the summary is written, and a second pick made meanwhile waits
 * behind the first (every other engine read as locked until then, with the words of a session that cannot switch).
 */
export function switchesEngine(
  session: Pick<SessionRecord, 'taskId' | 'lane' | 'archive_reason' | 'claudeSessionId'> | null | undefined, task: Pick<Task, 'engine_switch'> | null | undefined,
): boolean {
  if (!session?.taskId || session.lane) return false;
  const sw = task?.engine_switch;
  const beingReplaced = !!sw && sw.from_session_id === session.claudeSessionId && (sw.state === 'pending' || sw.state === 'switching');
  return beingReplaced || !session.archive_reason?.startsWith('engine_switched:');
}

/** A switch or move that did not begin, or of which nobody knows; `host`: it was a move there. */
export interface RefusedSwitch { engine: string; host?: string; error: string; unconfirmed?: boolean }

export function useEngineSwitchPick(opts: {
  sessionId: string;
  session: SessionRecord | null | undefined;
  task: Task | null | undefined;
  catalog: readonly EngineCatalogEntry[];
  onSessionReplaced?: (oldSessionId: string, newSessionId: string) => void;
  /** What waited for a switch the person calls off goes back to the message box. */
  onHandBack?: (back: QueuedCancelledWire) => void;
}) {
  const { sessionId, session, task, catalog, onSessionReplaced, onHandBack } = opts;
  // The session to go on to, held while the reader is further up in the chat: the turn being read would fold away with the
  // old session. `onReadingUp` is told by the timeline; only a held panel draws for it.
  const [ready, setReady] = useState<string | null>(null);
  const readingUp = useRef(false);
  const onReadingUp = useLeanCallback((up: boolean) => {
    // Held only while the reader is up there: a chat that mounts at its end says so too, and ends nothing.
    const wasUp = readingUp.current;
    readingUp.current = up;
    if (wasUp && !up) setHeld(false);
  }, []);
  const [held, setHeld] = useSetOnChange(false);
  const [pick, setPick] = useState<EngineSwitchPick | null>(null);
  const pickRef = useRef<EngineSwitchPick | null>(null);
  pickRef.current = pick;
  // A switch the server refused before it began (an engine the host cannot run, say).
  const [refused, setRefused] = useState<RefusedSwitch | null>(null);
  // The same of a transfer, told by its window (TRANSFER_MISSED_EVENT): it gives way to what the task's record says.
  const [missed, setMissed] = useSetOnChange<RefusedSwitch | null>(null);
  // Asked for and not yet seen on the server: the line says it starts at once.
  const [sending, setSending] = useState<string | null>(null);
  // The new session this panel opens next, read while the old conversation stays on screen.
  const [opening, setOpening] = useState<string | null>(null);
  const openingRef = useRef<string | null>(null);
  // The session this panel last went on to. A pick made while it did is for the next message all the same: dropped, that message
  // went to the engine of the switch before it, and nothing said so.
  const wentOnTo = useRef<string | null>(null);
  useResetOnChange(sessionId, () => {
    const now = task?.engine_switch?.session_id === sessionId ? task.engine_switch.to.engine : session?.engine;
    if (wentOnTo.current !== sessionId || pickRef.current?.engine === resolveEngine(now)) setPick(null);
    setRefused(null); setMissed(null); setSending(null); setOpening(null); setReady(null); setHeld(false);
    openingRef.current = null;
  });
  // An on-purpose open belongs to the panel that showed the session next (review round 3: a shared
  // mark held a second panel on it, and closing that one cleared the first's): it takes the mark,
  // and holds while it shows that session; once it moves on, the session follows again.
  const purposeRef = useRef<{ sid: string; on: boolean } | null>(null);
  if (purposeRef.current?.sid !== sessionId) purposeRef.current = { sid: sessionId, on: openedOnPurpose.delete(sessionId) };
  const onPurpose = purposeRef.current.on;
  const current = resolveEngine(session?.engine);
  // A task's own session switches; a chat lane (Ask Walnut) and a replaced session do not.
  const enabled = switchesEngine(session, task);
  // A pick of this panel's still unanswered (sent, no word from Walnut yet: it may be restarting).
  const unanswered = useRef<string | null>(null);
  /** The newest pick of this panel, and its answer: a Cancel pressed before Walnut's own state shows waits for it. */
  const newest = useRef<{ mark: string; answer: Promise<void> } | null>(null);
  // The person picked the task's engine again while such a pick still waits: closing the picker
  // withdraws it (review round 6: the older pick kept retrying and switched once Walnut was back).
  const withdraw = useRef(false);
  const onHandBackRef = useRef(onHandBack);
  onHandBackRef.current = onHandBack;
  // A switch of this session that waits or runs. Nothing moved yet (`stoppable`): picking the task's own engine calls it
  // off at once, as Cancel on its line does. Once it moves, that pick goes next, like any other.
  const leaving = leavingSwitch(task, sessionId);
  const leavingRef = useRef(leaving);
  leavingRef.current = leaving;
  const onProviderSwitch = useCallback((provider: string) => {
    setRefused(null); setMissed(null);
    const back = resolveEngine(provider) === current;
    const live = leavingRef.current;
    withdraw.current = back && !!unanswered.current;
    setPick(back && (!live || live.stoppable) ? null : { engine: resolveEngine(provider) });
    if (!back || !live?.stoppable || !task?.id) return;
    log.info('engine-switch', 'the engine the task is on was picked: calling off the switch that runs', { sessionId, taskId: task.id, switchId: live.id });
    withdraw.current = false;
    setSending(null);
    void cancelEngineSwitch(task.id, {}).then((out) => { if (out.cancelled && out.back) onHandBackRef.current?.(out.back); }, (err: unknown) => {
      log.warn('engine-switch', 'cancel failed', { taskId: task.id, error: errorText(err) });
    });
  }, [current, sessionId, task?.id]);
  // Greyed out: an engine the session's host cannot run (this Mac: its own probe).
  const hostEngines = useHostEngineAvailability(session?.host);
  const platform = useServerPlatform();
  const providerLockReason = useCallback((provider: string) => (
    hostEngineLockReason(engineEntry(catalog as never, provider), session?.host, hostEngines)
  ), [catalog, session?.host, hostEngines, platform]);
  const armed = !!pick;
  const sendOptions: SessionSendOptions | undefined = pick ? {
    switchEngine: {
      engine: pick.engine, ...(pick.model ? { model: pick.model } : {}), ...(pick.effort ? { effort: pick.effort } : {}),
    },
  } : undefined;

  // The server's side of it: a switch from THIS session that waits, runs or failed.
  const server: ServerSwitch | undefined = task?.engine_switch?.from_session_id === sessionId ? task.engine_switch : undefined;

  // Done: the panel becomes the task's new session, when this panel watched the
  // switch happen. An earlier session opened later from its block stays open.
  const watched = useRef<string | null>(null);
  // The server's switch shown when the picker closed (an earlier one), so only a newer one ends `sending`.
  const serverIdRef = useRef<string | undefined>(undefined);
  serverIdRef.current = server?.id;
  /** The task's newest switch, from whichever of its sessions. */
  const lastSwitch = useRef(task?.engine_switch);
  lastSwitch.current = task?.engine_switch;
  const sentOver = useRef<string | undefined>(undefined);
  const shownSidRef = useRef(sessionId);
  shownSidRef.current = sessionId;
  useEffect(() => { watched.current = null; }, [sessionId]);
  if (server && (server.state === 'pending' || server.state === 'switching')) watched.current = server.id;
  const markSent = useCallback(() => { watched.current = 'sent'; }, []);
  // The picker closed: a pick of another engine switches now.
  const taskId = task?.id;
  const commitNow = useCallback(() => {
    const picked = pickRef.current;
    const back = !picked && withdraw.current;
    withdraw.current = false;
    // A withdrawal asks for the engine the task is on, so the older pick stops and a switch the
    // server already took is turned back.
    const p = picked ?? (back ? { engine: current } : null);
    if (!p || !taskId) return;
    // Taken now, so a second close in the same tick (Escape, then the anchor) posts nothing.
    pickRef.current = null;
    setPick(null);
    setSending(back ? null : p.engine);
    sentOver.current = serverIdRef.current;
    watched.current = 'sent';
    log.info('engine-switch', back ? 'picker closed on the current engine: withdrawing the unanswered pick' : 'picker closed on another engine: switching now', { sessionId, taskId, engine: p.engine, model: p.model });
    const mark = `${p.engine}:${Date.now()}`;
    unanswered.current = mark;
    const answer = switchTaskEngine(taskId, p, back ? { withdraw: true } : {}).then(() => {
      if (unanswered.current === mark) unanswered.current = null;
    }, (err: unknown) => {
      if (unanswered.current === mark) unanswered.current = null;
      log.warn('engine-switch', 'switch refused', { sessionId, taskId, engine: p.engine, error: errorText(err) });
      // The panel moved on meanwhile (the switch took, and it followed), or a newer pick replaced
      // this one, or the person called it off: this answer is not the panel's to show.
      if (shownSidRef.current !== sessionId) return;
      if (err instanceof SwitchSuperseded) { if (newest.current?.mark === mark) setSending(null); return; }
      watched.current = null;
      setSending(null);
      setRefused({ engine: p.engine, error: errorText(err), ...(noAnswer(err) ? { unconfirmed: true } : {}) });
    });
    newest.current = { mark, answer };
  }, [sessionId, taskId, current]);
  const commitRef = useRef(commitNow);
  commitRef.current = commitNow;
  // Run after React applied the close's own pick (a model row sets the model, then closes).
  const commit = useCallback(() => { setTimeout(() => commitRef.current(), 0); }, []);
  // The server took it over (switching, done or failed): its own state speaks from here.
  useEffect(() => {
    if (server && server.id !== sentOver.current && server.state !== 'pending') setSending(null);
  }, [server?.id, server?.state]);
  // The task's record moved on: it tells how that transfer ended, in whichever session it is now.
  useEffect(() => { setMissed(null); }, [task?.engine_switch?.id, task?.engine_switch?.state]);
  const newSid = task?.session_id;
  const replacedRef = useRef(onSessionReplaced);
  replacedRef.current = onSessionReplaced;
  /** On to the session that took over, once its conversation can be drawn: an empty pane never stands in between. */
  const goOnTo = useCallback((to: string) => {
    wentOnTo.current = to;
    noteGoesOn(sessionId, to);
    if (openingRef.current === to) return;
    openingRef.current = to;
    setOpening(to);
    void warmSessionOpen(to).then(() => {
      if (openingRef.current === to && shownSidRef.current === sessionId) replacedRef.current?.(sessionId, to);
    });
  }, [sessionId]);
  const goOnNow = useLeanCallback((to: string) => { setReady(null); goOnTo(to); }, [goOnTo]);
  /** At once, or once the reader is back at the end of the chat (`held` ends) or asks for it. */
  const follow = useLeanCallback((to: string, now?: boolean) => {
    if (now || !readingUp.current || openingRef.current === to) { goOnNow(to); return; }
    noteGoesOn(sessionId, to);
    setReady(to); setHeld(true);
  }, [goOnNow, sessionId]);
  useEffect(() => () => noteGoesOn(sessionId, undefined), [sessionId]);
  useEffect(() => { if (ready && !held) goOnNow(ready); }, [goOnNow, held, ready]);
  // Told by the Transfer window, whose answer can come before the task's record does.
  useEffect(() => {
    if (!onSessionReplaced) return;
    const onGoesOn = (e: Event) => {
      const d = (e as CustomEvent<SessionGoesOn>).detail;
      if (d?.from === sessionId && d.to !== sessionId) follow(d.to, d.now);
    };
    window.addEventListener(SESSION_GOES_ON_EVENT, onGoesOn);
    return () => window.removeEventListener(SESSION_GOES_ON_EVENT, onGoesOn);
  }, [follow, onSessionReplaced, sessionId]);
  useEffect(() => {
    const onMissed = (e: Event) => {
      const d = (e as CustomEvent<TransferMissed>).detail;
      if (!taskId || d?.taskId !== taskId || !enabled) return;
      e.preventDefault();
      // The task's record has that switch: done, failed, or running (again, after a restart). It tells the rest.
      const { current: now } = lastSwitch;
      if (now && (now.state === 'pending' || now.state === 'switching' || Date.parse(now.at) >= d.asked)) return;
      setMissed({ engine: d.engine, ...(d.host ? { host: d.host } : {}), error: d.error, ...(d.unconfirmed ? { unconfirmed: true } : {}) });
    };
    window.addEventListener(TRANSFER_MISSED_EVENT, onMissed);
    return () => window.removeEventListener(TRANSFER_MISSED_EVENT, onMissed);
  }, [enabled, taskId]);
  useEffect(() => {
    if (!onSessionReplaced || !newSid || newSid === sessionId) return;
    if (server?.state !== 'done' || server.session_id !== newSid) return;
    if (watched.current !== 'sent' && watched.current !== server.id) return;
    log.info('engine-switch', 'panel follows the task to its new session', { sessionId, newSessionId: newSid, taskId: task?.id });
    follow(newSid);
  }, [follow, onSessionReplaced, newSid, sessionId, server?.state, server?.session_id, task?.id]);
  // Two switches back to back (a pick that waited, a restart between them): the task's record names the second one already,
  // from a session this panel never showed, so the first one's `done` is never seen here.
  const passedTo = switchedPast(task, sessionId);
  // The task came back to this very session while its reader was further up: there is nothing to go on to any more.
  const cameBack = !!ready && newSid === sessionId && task?.engine_switch?.session_id === sessionId && task.engine_switch.state === 'done';
  useEffect(() => {
    if (!cameBack) return;
    setReady(null); setHeld(false);
    noteGoesOn(sessionId, undefined);
  }, [cameBack, sessionId]);
  useEffect(() => {
    if (!onSessionReplaced || !passedTo || !watched.current) return;
    log.info('engine-switch', 'panel follows the task past the switch it watched', { sessionId, newSessionId: passedTo, taskId: task?.id });
    follow(passedTo);
  }, [follow, onSessionReplaced, passedTo, sessionId, task?.id]);
  // Opened on a session a switch replaced (a plugin page keeps its own session id, a link, a
  // reload): the task's current session is the one to show.
  const replacedBy = session?.archive_reason?.startsWith('engine_switched:') && session.taskId === task?.id ? newSid : undefined;
  useEffect(() => {
    if (!onSessionReplaced || !replacedBy || replacedBy === sessionId || onPurpose) return;
    log.info('engine-switch', 'panel opened on a replaced session follows the task to its current one', { sessionId, newSessionId: replacedBy, taskId: task?.id });
    onSessionReplaced(sessionId, replacedBy);
  }, [onSessionReplaced, replacedBy, sessionId, task?.id, onPurpose]);

  return {
    enabled, pick, setPick, onProviderSwitch, providerLockReason, armed, leaving, sendOptions, server, waiting: task?.engine_picks?.filter((p) => !p.send_to), markSent, commit, refused: refused ?? missed, sending, opening: opening !== null,
    /** The task went on, and this panel waits for its reader. */
    ready: ready !== null, readyOn: task?.engine_switch && task.engine_switch.session_id === ready ? task.engine_switch : undefined,
    /** An earlier session of the task, opened on purpose: the task's own session, where what is sent from here goes. */
    earlierOf: onPurpose && replacedBy && replacedBy !== sessionId ? { engine: task?.engine_switch?.session_id === replacedBy ? task.engine_switch.to.engine : undefined } : undefined,
    goOn: useLeanCallback(() => { if (ready) goOnNow(ready); }, [ready, goOnNow]), onReadingUp,
    /** Resolves once Walnut answered the pick this panel made last. */
    asked: useLeanCallback(() => newest.current?.answer ?? Promise.resolve(), []),
    clear: useCallback(() => { pickRef.current = null; setPick(null); setRefused(null); setMissed(null); }, []),
    /** The pick of a send that did not go out is picked again, unless another was made since. */
    putBack: useLeanCallback((was: EngineSwitchPick | null) => { if (!pickRef.current) setPick(was); }, []),
  };
}

/** The switch that waits or runs from this session, for the picker; `stoppable` while nothing has moved yet. */
export function leavingSwitch(task: Pick<Task, 'engine_switch'> | null | undefined, sessionId: string): { id: string; engine: string; stoppable: boolean } | undefined {
  const s = task?.engine_switch;
  if (s?.from_session_id !== sessionId || (s.state !== 'pending' && s.state !== 'switching')) return undefined;
  return { id: s.id, engine: s.to.engine, stoppable: s.state === 'pending' || !!s.step };
}

/** What a switch does to an answer that runs, said before it is asked for: in the picker, and in the Transfer window. */
export const STOPS_TURN = 'stops the running turn';

/** What the picker says while the task leaves its engine. */
export function leavingNote(leaving: { stoppable: boolean }, to: string, on: string): string {
  return leaving.stoppable ? `This task is switching to ${to}. Pick ${on} to stay on it.` : `This task is starting on ${to} now. What you pick here goes next.`;
}

/** The task's session once a later switch, from another session than `sessionId`, has the task's record. */
export function switchedPast(task: Pick<Task, 'session_id' | 'engine_switch'> | null | undefined, sessionId: string): string | undefined {
  const from = task?.engine_switch?.from_session_id;
  return from && from !== sessionId && task.session_id && task.session_id !== sessionId ? task.session_id : undefined;
}

function engineName(catalog: readonly EngineCatalogEntry[], engine: string | undefined): string {
  return engineEntry(catalog as never, engine).displayName;
}

/**
 * Who asked for a switch, by name: an agent's switch or move says it is the agent's, so it never
 * reads as the result of the person's own click (2026-11-15: a move the Walnut VP queued showed
 * right after the user changed the model, and read as the model change turning into a transfer).
 * Null: the person asked themself.
 */
export function switchAsker(server: Pick<ServerSwitch, 'by' | 'by_name'> | undefined, taskId?: string): string | null {
  const by = server?.by;
  if (!by || by === 'human') return null;
  if (taskId && by === `task:${taskId}`) return 'This task\'s agent';
  if (server?.by_name?.trim()) return server.by_name.trim();
  if (by.startsWith('automation:')) return 'Walnut';
  return 'Another task';
}

/** The asker's reason after the place: "to run browser tests" reads on, anything else after a colon. */
function reasonTail(reason: string | undefined): string {
  const r = reason?.trim().replace(/[.\s]+$/, '');
  if (!r) return '';
  return /^(to|for|because|so|since|while|as)\b/i.test(r) ? ` ${r}` : `: ${r}`;
}

/** How a switch the person called off, or a later pick replaced, ends on the task's record: what was asked for, never a failure. */
const CALLED_OFF: ReadonlySet<string> = new Set(['cancelled', 'replaced by a newer switch', 'This switch was cancelled or replaced']);

/**
 * The task's switch as the server said it last. The task a panel is given stays as it was while the person types
 * (useHeldWhileTyping), so the line offered to cancel a summary written seconds ago. Only the line's words read it: the
 * panel itself goes on when the typing lets its task through.
 */
function useSwitchNow(
  taskId: string | undefined, sessionId: string | undefined, server: ServerSwitch | undefined, waiting: Task['engine_picks'],
): { server: ServerSwitch | undefined; waiting: Task['engine_picks']; ahead: boolean } {
  const [told, setTold] = useState<{ held: ServerSwitch | undefined; task: Pick<Task, 'engine_switch' | 'engine_picks'> } | null>(null);
  const held = useCommittedRef(server);
  useEvent('task:updated', (data: unknown) => {
    const t = (data as { task?: Task } | null)?.task;
    if (!taskId || t?.id !== taskId || t.engine_switch?.from_session_id !== sessionId) return;
    setTold({ held: held.current, task: t });
  });
  if (!told || told.held !== server || !told.task.engine_switch) return { server, waiting, ahead: false };
  const now = told.task.engine_switch;
  return { server: now, waiting: told.task.engine_picks?.filter((p) => !p.send_to), ahead: now.state === 'done' && server?.state !== 'done' };
}

/** The composer's line about a switch: picked, waiting for the turn, starting, or failed. */
export function EngineSwitchLine({ pick, server: shownServer, waiting: shownWaiting, refused, sending, opening: panelOpening, ready, readyOn, earlierOf, engine, sessionId, onGoOn, asked, catalog, taskId, onHandBack, onUndo }: {
  pick: EngineSwitchPick | null;
  server: ServerSwitch | undefined;
  /** The session and engine of the panel this line is in. */
  sessionId?: string;
  engine?: string;
  /** Picks made while another switch of the task runs (core/sessions/engine-switch-picks.ts): the newest is next. */
  waiting?: Task['engine_picks'];
  refused?: RefusedSwitch | null;
  /** The engine a closed picker just asked for, before the server's state arrives. */
  sending?: string | null;
  catalog: readonly EngineCatalogEntry[];
  /** The switch is done and its session is being read, to be shown next. */
  opening?: boolean;
  /** The switch is done, and the panel stays for a reader further up: `onGoOn` goes on to the new session. */
  ready?: boolean;
  /** The switch that made the session the panel would go on to: it may be a later one than the panel's own. */
  readyOn?: ServerSwitch;
  /** The panel shows an earlier session, opened on purpose: what is typed here goes to the task's own (its engine, when known). */
  earlierOf?: { engine?: string };
  onGoOn?: () => void;
  /** Resolves once Walnut answered the pick behind `sending`. */
  asked?: () => Promise<void>;
  taskId?: string;
  /** What waited for a switch the person calls off goes back to the message box this line is over. */
  onHandBack?: (back: QueuedCancelledWire) => void;
  onUndo: () => void;
}) {
  useServerPlatform();
  const { server, waiting, ahead } = useSwitchNow(taskId, sessionId, shownServer, shownWaiting);
  // Done, and the panel is about to go on: nothing to cancel any more.
  const opening = panelOpening || ahead;
  const hostName = useHostDisplayLabels();
  const [busy, setBusy] = useState(false);
  const [dismissedFail, setDismissedFail] = useState<string | null>(null);
  const cancel = useLeanCallback(async (opts: { deliver?: boolean; only?: string }) => {
    if (!taskId) return;
    setBusy(true);
    try {
      // Not on the server's state yet: there is nothing to call off there until it answered.
      if (!opts.only) await asked?.();
      const out = await cancelEngineSwitch(taskId, opts);
      if (out.cancelled && out.back) onHandBack?.(out.back);
    } catch (err) {
      log.warn('engine-switch', 'cancel failed', { taskId, error: err instanceof Error ? err.message : String(err) });
    } finally { setBusy(false); }
  }, [taskId, asked, onHandBack]);
  // The engine of the row shown (review round 4: after a switch to Pi, picking Claude Code read
  // "Pi"): the server's only for its own pending, switching or failed row.
  const serverLive = server?.state === 'pending' || server?.state === 'switching' || server?.state === 'failed';
  const toName = useMemo(() => engineName(catalog, pick?.engine ?? sending ?? (serverLive ? server?.to.engine : undefined) ?? undefined),
    [catalog, server?.to.engine, serverLive, pick?.engine, sending]);
  // The engine the server's own switch goes to, whatever was picked after it (that one is `next`).
  const takingOver = serverLive ? engineName(catalog, server?.to.engine) : toName;
  const held = server?.display_text ?? server?.message;
  // A move to another host (task_move) is the same switch with another host: it reads as a move.
  const placeOf = (sw: ServerSwitch): string => (!sw.to.host || sw.to.host === '__local__' ? localHostWords() : hostName(sw.to.host));
  const moveTo = server?.move ? placeOf(server) : null;
  const asker = switchAsker(server, taskId);
  // What waits behind it goes next. Each has its own button, which stops that one alone.
  const next = waiting?.at(-1);
  const nextWords = waiting?.map((p) => p.display_text ?? p.message).filter(Boolean).join('\n\n');
  const nextUp = next ? <> Next it switches to <strong>{engineName(catalog, next.to.engine)}</strong>{nextWords ? <>, with: <em className="engine-switch-held">{nextWords}</em></> : '.'}</> : null;
  const cancelNext = next && <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void cancel({ only: next.id })}>Cancel {engineName(catalog, next.to.engine)}</button>;
  // With a pick behind it, the words go with that one or back to the box: "here" would stop both.
  const buttons = (only: string | undefined, sendHere: boolean) => (
    <span className="engine-switch-keys">
      {sendHere && !next && <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void cancel({ deliver: true })}>Send here instead</button>}
      <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void cancel({ only })}>{moveTo ? 'Cancel move' : next ? `Cancel ${takingOver}` : 'Cancel'}</button>
      {cancelNext}
    </span>
  );

  // A person's pick waits for nothing: it is read at once (`step`), also before the run wrote it down as begun.
  const step = server?.state === 'pending' || server?.state === 'switching' ? server.step : undefined;
  if (server?.state === 'pending' && !step) {
    const why = reasonTail(server.reason);
    // A team moves one task after another.
    const movesWhen = server.in_line ? 'It moves after the tasks ahead of it.' : 'It moves when this turn ends.';
    return (
      <div className="engine-switch-line" role="status" data-testid="engine-switch-line" data-state="pending" data-asker={asker ?? 'you'}>
        <span className="engine-switch-text">
          {moveTo
            ? asker
              ? <><strong>{asker}</strong> is moving this task to <strong>{moveTo}</strong>{why}. {movesWhen}</>
              : <>You asked to move this task to <strong>{moveTo}</strong>{why}. {movesWhen}</>
            : asker
              ? <><strong>{asker}</strong> is switching this task to <strong>{takingOver}</strong>{why}. It switches when this turn ends</>
              : <>Switches to <strong>{takingOver}</strong> when this turn ends</>}
          {held && !moveTo ? <>, then sends: <em className="engine-switch-held">{held}</em></> : moveTo ? null : '.'}
          {nextUp}
        </span>
        {/* A move's held text is Walnut's handoff for the new host, never a message for here. */}
        {buttons(server.id, !moveTo)}
      </div>
    );
  }
  const asking = !!sending && !pick && server?.state !== 'switching' && !ahead;
  if (step || asking) {
    // Nothing has moved yet, so it can be called off. The summary is the longest step, minutes on a long conversation: it says what is written and why.
    const summary = step === 'writing_summary';
    return (
      <div className="engine-switch-line" role="status" data-testid="engine-switch-line" data-state={summary ? 'summary' : 'reading'}>
        <span className="wn-spinner wn-spinner-own" aria-hidden="true" />
        <span className="engine-switch-text">{summary ? 'Writing a summary of this conversation.' : server?.turn_cut && step ? 'Stopping the answer that runs now.' : 'Reading this conversation.'} {moveTo
          ? <>Then this task moves to <strong>{moveTo}</strong> and goes on from it.</>
          : held && step
            ? <>Then <strong>{takingOver}</strong> goes on from it, with: <em className="engine-switch-held">{held}</em></>
            : <>Then <strong>{step ? takingOver : toName}</strong> goes on from it.</>}{nextUp}</span>
        {buttons(step ? server?.id : undefined, !!step && !!held && !moveTo)}
      </div>
    );
  }
  if (ready && server?.state !== 'switching' && !pick && !opening) {
    const on = readyOn ?? (server?.state === 'done' ? server : undefined);
    const name = on && engineName(catalog, on.to.engine);
    return (
      <div className="engine-switch-line" role="status" data-testid="engine-switch-line" data-state="ready">
        <span className="engine-switch-text">{on?.move ? <>This task is on <strong>{placeOf(on)}</strong> now.</>
          : name && resolveEngine(on.to.engine) !== resolveEngine(engine) ? <><strong>{name}</strong> has taken this task over.</>
            : 'This task goes on in a newer session.'} This part stays open while you read.</span>
        <button type="button" className="btn btn-sm" onClick={onGoOn}>Go on there</button>
      </div>
    );
  }
  if (server?.state === 'switching' || opening) {
    return (
      <div className="engine-switch-line" role="status" data-testid="engine-switch-line" data-state="switching">
        <span className="wn-spinner wn-spinner-own" aria-hidden="true" />
        <span className="engine-switch-text">{server?.state === 'switching' && server.interrupted && server.error
          // A restart cut it short: it runs again by itself once Walnut is back (engine-switch-restart.ts).
          ? <>{server.error}</>
          : moveTo
            ? <>{asker ? <><strong>{asker}</strong> is moving</> : 'Moving'} this task&apos;s work and conversation to <strong>{moveTo}</strong>…</>
            : <>Starting {engineName(catalog, server?.to.engine)} from this task&apos;s conversation…</>}{nextUp}</span>
        {cancelNext}
      </div>
    );
  }
  if (next && !pick) {
    // Between the two switches, or after a restart that cut the wait.
    return (
      <div className="engine-switch-line" role="status" data-testid="engine-switch-line" data-state="next">
        <span className="wn-spinner wn-spinner-own" aria-hidden="true" />
        <span className="engine-switch-text">{nextUp}</span>
        {cancelNext}
      </div>
    );
  }
  if (server?.state === 'failed' && !CALLED_OFF.has(server.error ?? '') && dismissedFail !== server.id) {
    // The engine's CLI on that host is not signed in (server: engine-switch.ts signInRefusal): the line says so and leads there.
    const signIn = parseNotSignedIn(server.error);
    const why = signIn ? signIn.line : `${server.error}${/[.!?]$/.test(server.error ?? '') ? '' : '.'}`;
    // The message the switch would have started with is still held: send it here, or let it go. A move's
    // only when the asker typed one (`typed`); an agent hears of its own (server: switch-asker.ts).
    const unsent = moveTo && !server.typed ? undefined : held;
    // An agent is told and sends its own again: never the same words from both.
    const offerSend = !!unsent && !server.by?.startsWith('task:');
    return (
      <div className="engine-switch-line engine-switch-line-error" role="alert" data-testid="engine-switch-line" data-state="failed">
        <span className="engine-switch-text">
          {moveTo ? <>The move to {moveTo} did not happen: {why}</> : <>The switch to {takingOver} did not start: {why} The task stays on this session.</>}
          {unsent ? <> {asker ? 'The message sent with it' : 'Your message'} was not {asker ? 'delivered' : 'sent'}: <em className="engine-switch-held">{unsent}</em></> : null}
        </span>
        {signIn && <EngineSignInButton signIn={signIn} host={server.to.host} />}
        {offerSend && <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void cancel({ deliver: true })}>Send here</button>}
        <button type="button" className="btn btn-sm" disabled={busy} onClick={() => { setDismissedFail(server.id); if (held) void cancel({ only: server.id }); }}>Dismiss</button>
      </div>
    );
  }
  if (refused && !pick) {
    const what = refused.host ? `move to ${refused.host === LOCAL_HOST ? localHostWords() : hostName(refused.host)}` : `switch to ${engineName(catalog, refused.engine)}`;
    return (
      <div className="engine-switch-line engine-switch-line-error" role="alert" data-testid="engine-switch-line" data-state="refused">
        <span className="engine-switch-text">{refused.unconfirmed
          ? <>The {what} is not confirmed: {refused.error}</>
          : <>The {what} did not start: {refused.error}</>}</span>
        <button type="button" className="btn btn-sm" onClick={onUndo}>Dismiss</button>
      </div>
    );
  }
  if (!pick && earlierOf) {
    return (
      <div className="engine-switch-line is-quiet" data-testid="engine-switch-line" data-state="earlier">
        <span className="engine-switch-text">Earlier session. What you send goes to the current one{earlierOf.engine ? `, ${engineName(catalog, earlierOf.engine)}` : ''}.</span>
      </div>
    );
  }
  if (!pick) return null;
  return (
    <div className="engine-switch-line" role="status" data-testid="engine-switch-line" data-state="picked">
      <span className="engine-switch-text">
        Switches this task to <strong>{toName}</strong> when you close the picker. It goes on from this conversation.
      </span>
      <button type="button" className="btn btn-sm" onClick={onUndo}>Undo</button>
    </div>
  );
}
