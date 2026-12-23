/**
 * One run of Organize on a node's Threads (experiment threads_organize), as a pure reducer: the steps
 * in the registry's order, each `next`, `running`, `done`, `refused` or `failed`, and the words every
 * state is said in. The page makes ONE call per step and reads this to know the next one
 * (useThreadOrganize.ts drives it); nothing here calls anything.
 *
 *   start      a press of Run (all the actions) or of one row. Ignored while a run is on its way, so
 *              a second Run never starts beside the first. It carries the id of that press (`run`):
 *              a continue reuses it, so the request to agents can never go out twice;
 *   stop       between calls only: a call in flight is never cut. While one runs the run is
 *              `stopping` and ends `stopped` when that call answers; what was done stays;
 *   continue   from `stopped` or `failed`: every finished step is skipped, a failed one is tried again;
 *   refused    one of the server's rules refused a step (409 organize_refused): said in the server's
 *              sentence, and the run goes on to the next step;
 *   failed     any other failure ends the run there, with Retry (a continue). A step that got NO
 *              answer (`unsure`: a timeout, a restart) may have run on the server, so it is never
 *              run again blind: "Refresh" reads what is left for it (`checking`, `checked`), and
 *              only the step that sends is retried as it is, its request id being sent once. A
 *              Refresh whose count the server could not finish (`uncounted`) knows nothing yet: it
 *              is never read as "nothing is left", and Refresh stays;
 *   resend     the send again for the agents it failed for, under the same request id;
 *   review     the merges opened with no run (the menu's "Merges" row): a panel with no steps.
 *
 * A step the run leaves out at its start (`skip`: the send, when his confirm said no request would
 * go) is ended from the first moment, with its words and no call.
 *
 * A `start` over a finished result replaces it, undo rows and all: the page asks him first while
 * that result still holds a change he could undo (thread-organize-undo.ts replaceWords).
 *
 * The result's own marks live here too, so they last as long as the result does: each change taken
 * back (`undo`), the list of changes open, the closed list shown whole, the merge proposals open,
 * and the closes the node's list has shown as Organize's (`saw`: thread-organize-undo.ts).
 */
import type { OrganizeActionId, OrganizeResults } from '@/api/org-organize';
import { UNCOUNTED_WORDS, countOf, mayRequest, notDeliveredWords, requestWords, stepDone, type RequestCount, type StepDone } from './thread-organize-model';

export type StepStatus = 'next' | 'running' | 'done' | 'refused' | 'failed';
export type RunPhase = 'running' | 'stopping' | 'stopped' | 'failed' | 'done';

export interface RunStep {
  id: OrganizeActionId;
  name: string;
  status: StepStatus;
  /** What the server answered (done). */
  result?: OrganizeResults[OrganizeActionId];
  /** The server's sentence (refused), or what went wrong (failed). */
  why?: string;
  /** Which of the server's rules refused it. */
  rule?: string;
  /** What its row says when it ended with no answer to show: left out of the run, or run with its answer lost. */
  note?: string;
  /** Its answer was lost and nothing is left for it to do: what it changed is not in the result. */
  unlisted?: boolean;
  /** Failed with no answer at all: it may have run on the server. */
  unsure?: boolean;
  /** A Refresh of it is out. */
  checking?: boolean;
  /** A Refresh found work left for it: he may run it again, knowing what is there. */
  again?: boolean;
  /** What the send answered before a Retry for the agents it failed for (the server answers the whole again). */
  before?: OrganizeResults['stale'];
}

/**
 * A change of the result taken back: on its way, done, not done and why (`failed`: its key stays),
 * or refused by the server for good (`refused`: the close is no longer Organize's, the replies were
 * combined again since; its row says the sentence and has no key).
 */
export type UndoMark = 'busy' | 'done' | { failed: string } | { refused: string };

export interface OrganizeRun {
  /** The id of the press that started it: sent with every call, and again by a continue. */
  run: string;
  /** `review`: no run at all, the merges opened from the menu. */
  kind: 'all' | 'one' | 'review';
  phase: RunPhase;
  steps: RunStep[];
  /** The request to agents as the preview counted it at his press (for the rows that say it was not sent); `uncounted`: the count was not finished. */
  request?: RequestCount;
  /** By `compact:<thread>` and `close:<thread>`. */
  undo: Record<string, UndoMark>;
  /** The list of what the run changed, open ("Each change (5)"): closed when the run ends. */
  changes: boolean;
  /** The closed list shown whole ("Show all 12"). */
  allClosed: boolean;
  /** The merge proposals open under the result. */
  merges: boolean;
  /** Threads of this run's closes the node's list has shown closed by Organize, with that close's time. */
  saw: Record<string, string>;
}

export type RunEvent =
  | { type: 'start'; run: string; kind: 'all' | 'one'; steps: ReadonlyArray<{ id: OrganizeActionId; name: string; skip?: string }>; request?: RequestCount }
  | { type: 'began'; id: OrganizeActionId }
  | { type: 'done'; id: OrganizeActionId; result: OrganizeResults[OrganizeActionId] }
  | { type: 'refused'; id: OrganizeActionId; why: string; rule: string }
  | { type: 'failed'; id: OrganizeActionId; why: string; unsure?: boolean }
  | { type: 'checking'; id: OrganizeActionId }
  /** `left`: what the preview says is still to do for the step; null: nothing; undefined: the read got no answer either. `uncounted`: it answered, with the step's count not finished. */
  | { type: 'checked'; id: OrganizeActionId; left?: string | null; uncounted?: boolean }
  | { type: 'resend' }
  | { type: 'review' }
  | { type: 'stop' }
  | { type: 'continue' }
  | { type: 'close' }
  | { type: 'undo'; key: string; mark: UndoMark | null }
  | { type: 'saw'; closed: Readonly<Record<string, string>> }
  | { type: 'show'; what: 'changes' | 'closed' | 'merges'; open: boolean };

/** What a step with no answer says once a Refresh found nothing left for it. */
export const UNLISTED_WORDS = 'nothing is left for it; what it changed is not listed here';
/** What it says when the Refresh got no answer either. */
export const STILL_NO_ANSWER_WORDS = 'Still no answer from the server. Refresh reads again what is left for this step; nothing is run.';
/** What it says when the Refresh was answered with the step's count not finished: nothing is known yet, and never "nothing is left". */
export const STILL_UNCOUNTED_WORDS = `${UNCOUNTED_WORDS}: the server could not finish reading what is left for this step. Refresh reads it again; nothing is run.`;
/** What it says when work is left: he may run it again, knowing what is there. Pure. */
export function stillToDoWords(left: string): string {
  return `Still to do: ${left}. What this step already changed may not be listed here.`;
}

/** A run is on its way: no second one starts and the panel cannot be closed. Pure. */
export function runBusy(s: OrganizeRun | null): boolean {
  return !!s && (s.phase === 'running' || s.phase === 'stopping');
}

const finished = (st: StepStatus): boolean => st === 'done' || st === 'refused';

/** The phase after a step ended (not failed): stopped when he asked, done when none is left. */
function afterStep(phase: RunPhase, steps: readonly RunStep[]): RunPhase {
  const left = steps.some((x) => x.status === 'next');
  if (!left) return 'done';
  return phase === 'stopping' ? 'stopped' : phase;
}

const withStep = (s: OrganizeRun, id: OrganizeActionId, to: Partial<RunStep>): RunStep[] => s.steps.map((x) => (x.id === id ? { ...x, ...to } : x));

/** A run before anything of it happened. */
const EMPTY: Pick<OrganizeRun, 'undo' | 'changes' | 'allClosed' | 'merges' | 'saw'> = { undo: {}, changes: false, allClosed: false, merges: false, saw: {} };

/** The run after one event. Returns the same object when the event changes nothing. Pure. */
export function reduceRun(s: OrganizeRun | null, e: RunEvent): OrganizeRun | null {
  if (e.type === 'start') {
    if (runBusy(s) || !e.steps.length) return s;
    const steps = e.steps.map((x): RunStep => (x.skip ? { id: x.id, name: x.name, status: 'done', note: x.skip } : { id: x.id, name: x.name, status: 'next' }));
    return { ...EMPTY, run: e.run, kind: e.kind, phase: steps.some((x) => x.status === 'next') ? 'running' : 'done', steps, ...(e.request ? { request: e.request } : {}) };
  }
  if (e.type === 'review') {
    if (runBusy(s)) return s;
    // Over a result that is still there, its proposals open; with no run, a panel of the merges alone.
    if (s) return s.merges ? s : { ...s, merges: true };
    return { ...EMPTY, run: '', kind: 'review', phase: 'done', steps: [], merges: true };
  }
  if (!s) return s;
  switch (e.type) {
    case 'began': {
      const step = s.steps.find((x) => x.id === e.id);
      if (!step || step.status !== 'next' || s.phase !== 'running' || s.steps.some((x) => x.status === 'running')) return s;
      return { ...s, steps: withStep(s, e.id, { status: 'running' }) };
    }
    case 'done':
    case 'refused': {
      if (s.steps.find((x) => x.id === e.id)?.status !== 'running') return s;
      const steps = s.steps.map((x): RunStep => (x.id !== e.id ? x : e.type === 'done' ? { id: x.id, name: x.name, status: 'done', result: e.result } : { id: x.id, name: x.name, status: 'refused', why: e.why, rule: e.rule }));
      // A merge step run on its own opens its proposals at once; in a run of all, he opens them from the result.
      const merges = s.merges || (e.type === 'done' && e.id === 'merge' && s.kind === 'one' && (e.result as OrganizeResults['merge']).proposals.length > 0);
      return { ...s, steps, phase: afterStep(s.phase, steps), merges };
    }
    case 'failed':
      if (s.steps.find((x) => x.id === e.id)?.status !== 'running') return s;
      return { ...s, steps: withStep(s, e.id, { status: 'failed', why: e.why, ...(e.unsure ? { unsure: true } : {}) }), phase: 'failed' };
    case 'checking': {
      const step = s.steps.find((x) => x.id === e.id);
      if (!step || step.status !== 'failed' || !step.unsure || step.checking) return s;
      return { ...s, steps: withStep(s, e.id, { checking: true }) };
    }
    case 'checked': {
      const step = s.steps.find((x) => x.id === e.id);
      if (!step || step.status !== 'failed' || !step.unsure) return s;
      const as = (to: RunStep): RunStep[] => s.steps.map((x) => (x.id === e.id ? to : x));
      // Answered, with this step's count cut short: a 0 there is not "nothing is left". Refresh stays.
      if (e.uncounted) return { ...s, steps: as({ id: step.id, name: step.name, status: 'failed', unsure: true, why: STILL_UNCOUNTED_WORDS }) };
      // The read got no answer either: nothing is known yet, Refresh stays.
      if (e.left === undefined) return { ...s, steps: as({ id: step.id, name: step.name, status: 'failed', unsure: true, why: STILL_NO_ANSWER_WORDS }) };
      // Work is left: he may run the step again, knowing what is there.
      if (e.left !== null) return { ...s, steps: as({ id: step.id, name: step.name, status: 'failed', why: stillToDoWords(e.left), again: true }) };
      // Nothing is left: it ended, its changes unlisted; the steps after it wait for his continue.
      const steps = as({ id: step.id, name: step.name, status: 'done', note: UNLISTED_WORDS, unlisted: true });
      return { ...s, steps, phase: afterStep('stopping', steps), merges: s.merges || step.id === 'merge' };
    }
    case 'resend': {
      const step = s.steps.find((x) => x.id === 'stale');
      const result = step?.result as OrganizeResults['stale'] | undefined;
      if (runBusy(s) || !step || step.status !== 'done' || !result?.failed.length) return s;
      return { ...s, steps: s.steps.map((x): RunStep => (x.id === 'stale' ? { id: x.id, name: x.name, status: 'next', before: result } : x)), phase: 'running' };
    }
    case 'stop':
      if (s.phase !== 'running') return s;
      // Between calls it stops now; with a call in flight, when that call answers.
      return { ...s, phase: s.steps.some((x) => x.status === 'running') ? 'stopping' : afterStep('stopping', s.steps) };
    case 'continue': {
      if (s.phase !== 'stopped' && s.phase !== 'failed') return s;
      const steps = s.steps.map((x): RunStep => (x.status === 'failed' ? { id: x.id, name: x.name, status: 'next', ...(x.before ? { before: x.before } : {}) } : x));
      return steps.some((x) => x.status === 'next') ? { ...s, steps, phase: 'running' } : { ...s, steps, phase: 'done' };
    }
    case 'close':
      return runBusy(s) ? s : null;
    case 'undo': {
      const undo = { ...s.undo };
      if (e.mark === null) delete undo[e.key];
      else undo[e.key] = e.mark;
      return { ...s, undo };
    }
    case 'saw': {
      const fresh = Object.entries(e.closed).filter(([thread]) => !(thread in s.saw));
      return fresh.length ? { ...s, saw: { ...s.saw, ...Object.fromEntries(fresh) } } : s;
    }
    case 'show':
      if (e.what === 'changes') return s.changes === e.open ? s : { ...s, changes: e.open };
      if (e.what === 'closed') return s.allClosed === e.open ? s : { ...s, allClosed: e.open };
      return s.merges === e.open ? s : { ...s, merges: e.open };
  }
}

/** The step the page calls next, or null: only while the run runs and no call is out. Pure. */
export function nextStep(s: OrganizeRun | null): OrganizeActionId | null {
  if (!s || s.phase !== 'running' || s.steps.some((x) => x.status === 'running')) return null;
  return s.steps.find((x) => x.status === 'next')?.id ?? null;
}

/** A step the run left out at its start: ended with its words and no answer (his confirm said no request would go). It is not one of the steps the run counts. Pure. */
const leftOut = (x: RunStep): boolean => x.status === 'done' && x.result === undefined && !x.unlisted;

/** How many steps ended (done or refused), a step the run left out not among them. Pure. */
export function stepsEnded(s: OrganizeRun): number {
  return s.steps.filter((x) => finished(x.status) && !leftOut(x)).length;
}

/** How many steps a continue would still run. Pure. */
export function stepsLeft(s: OrganizeRun): number {
  return s.steps.filter((x) => x.status === 'next' || x.status === 'failed').length;
}

/** What a finished step did, or null while it has no answer. Pure. */
export function doneOf(step: RunStep): StepDone | null {
  return step.status === 'done' && step.result !== undefined ? stepDone(step.id, step.result) : null;
}

/**
 * Reads what a finished step did. The panel hands the reader of what stands NOW
 * (thread-organize-undo.ts doneNow: an Undo or a Reopen since changes it); `doneOf` is what the step
 * answered, before anything was taken back.
 */
export type DoneReader = (step: RunStep) => StepDone | null;

/** The panel's head: what the run is doing or how it ended, and a quiet note beside it. `done`: the reader of what each step did. Pure. */
export function runHead(s: OrganizeRun, done: DoneReader = doneOf): { title: string; note: string } {
  // No run: the merges opened from the menu.
  if (!s.steps.length) return { title: 'Merges', note: '' };
  // The steps the run counts: one left out at its start is neither done nor still to do.
  const steps = s.steps.filter((x) => !leftOut(x));
  const n = steps.length;
  const ended = stepsEnded(s);
  const of = n > 1 ? `${ended} of ${n} done` : (steps[0] ?? s.steps[0])?.name ?? '';
  if (s.phase === 'running') return { title: 'Organizing', note: of };
  if (s.phase === 'stopping') return { title: 'Organizing', note: 'Stopping after this step' };
  const did = s.steps.map(done).filter((d): d is StepDone => !!d && !d.quiet).map((d) => d.words);
  const said = did.length ? `${did.join('. ')}.` : '';
  if (s.phase === 'stopped') return { title: `Stopped after ${ended} of ${n}.`, note: said };
  if (s.phase === 'failed') {
    const at = steps.findIndex((x) => x.status === 'failed');
    const step = steps[at];
    const how = step?.unsure ? 'gave no answer' : 'did not finish';
    return { title: n > 1 ? `Stopped at step ${at + 1} of ${n}: ${step?.name ?? 'a step'} ${how}.` : `${step?.name ?? 'The step'} ${how}.`, note: said };
  }
  // A step whose answer was lost: the head does not read as if the list under it were whole.
  const unlisted = s.steps.some((x) => x.unlisted) ? UNLISTED_HEAD_WORDS : '';
  if (said) return { title: said, note: unlisted };
  if (unlisted) return { title: 'Finished.', note: unlisted };
  // Every step ended and none changed anything: refused ones say why on their rows.
  return { title: s.steps.some((x) => x.status === 'refused') ? 'Nothing was changed.' : 'Nothing to do.', note: '' };
}
/** Beside the head when a step ended with its answer lost. */
export const UNLISTED_HEAD_WORDS = 'A step gave no answer: what it changed may not be listed here.';

/** How a step's row is marked, and its words at the right. `undone`: all it changed was taken back since (no check mark). `undelivered`: the agents the send failed for, by name, with a Retry beside them. `unfinished`: the step answered with all its work left for another press (no check mark). */
export interface StepLine { mark: 'done' | 'undone' | 'running' | 'next' | 'refused' | 'failed' | 'not-run'; words: string; details: string[]; undelivered?: string; unfinished?: true }

/** What a step's row draws before its name: a check once it is done whole (never while its Retry stands, with all its work left, or once all it changed was taken back), a spinner while it runs, else nothing. Pure. */
export const stepMark = (line: StepLine): 'check' | 'spinner' | null =>
  line.mark === 'done' && !line.undelivered && !line.unfinished ? 'check' : line.mark === 'running' ? 'spinner' : null;

/** One step's row: done with its numbers, undone, running, next, refused in the server's sentence, failed, or not run. `done`: the reader of what the step did. Pure. */
export function stepLine(s: OrganizeRun, step: RunStep, done: DoneReader = doneOf): StepLine {
  const sends = step.id === 'stale';
  if (step.status === 'done') {
    const d = done(step);
    // Ended with no answer to show: left out of the run, or its answer lost.
    if (!d) return { mark: 'not-run', words: step.note ?? 'done', details: [] };
    const undelivered = sends ? notDeliveredWords(step.result as OrganizeResults['stale']) : null;
    return { mark: d.undone === 'all' ? 'undone' : 'done', words: d.words, details: d.details, ...(undelivered ? { undelivered } : {}), ...(d.unfinished ? { unfinished: true as const } : {}) };
  }
  if (step.status === 'refused') return { mark: 'refused', words: step.why ?? 'Refused by the server.', details: [] };
  if (step.status === 'failed') return { mark: 'failed', words: step.why ?? 'It did not finish.', details: [] };
  if (step.status === 'running') return { mark: 'running', words: sends ? 'sending the request' : 'running', details: [] };
  // Not started. While the run goes on it is next; after a stop or a failure it did not run.
  if (runBusy(s)) return { mark: 'next', words: sends ? 'next · not sent yet' : 'next', details: [] };
  return { mark: 'not-run', words: sends ? 'not sent' : 'did not run', details: [] };
}

/** A request of the step that sends was recorded as asked with its hand-over not confirmed. */
const unconfirmed = (x: RunStep): boolean => x.id === 'stale' && x.status === 'done' && ((x.result as OrganizeResults['stale'] | undefined)?.unsure?.length ?? 0) > 0;

/**
 * Did the run end with nothing left for him to see to: every step answered and none with all its work
 * left, and its request delivered to everyone, each delivery confirmed? And does something it did
 * still stand: a run whose every change was taken back since is not marked done. The head's check
 * mark stands for that. `done`: the reader of what each step did. Pure.
 */
export function endedWhole(s: OrganizeRun, done: DoneReader = doneOf): boolean {
  if (s.phase !== 'done' || !s.steps.length || s.steps.some((x) => x.unlisted || !!stepLine(s, x).undelivered || !!stepLine(s, x).unfinished || unconfirmed(x))) return false;
  const changed = s.steps.map(done).filter((d): d is StepDone => !!d && !d.quiet);
  return !changed.length || changed.some((d) => d.undone !== 'all');
}

/** A step's name on its row: the one that sends names its request while it has not gone. Pure. */
export function stepName(s: OrganizeRun, step: RunStep): string {
  // Once any of it went (a Retry for the agents it failed for is no new request), the row says what was sent.
  if (step.id !== 'stale' || step.status === 'done' || step.before || !s.request || !mayRequest(s.request)) return step.name;
  // Not counted in time: the row names the request and no number (the confirm said why).
  return `${step.name} · ${s.request.uncounted ? 'the request to agents' : requestWords(s.request)}`;
}

export const REFRESH_NOTE = 'Reads what is left for this step. Nothing is run again.';

/**
 * The key that goes on after a stop ("Run the other 2") or a failure, with its note; null when
 * nothing is left. `act`: `resume` runs the steps left; `refresh` only reads what is left for a step
 * that gave no answer, since it may have finished on the server (the step that sends is retried as
 * it is: its request id is sent once). Pure.
 */
export function continueOf(s: OrganizeRun): { words: string; note: string; act: 'resume' | 'refresh'; busy?: boolean } | null {
  const left = stepsLeft(s);
  if (!left || (s.phase !== 'stopped' && s.phase !== 'failed')) return null;
  const failed = s.steps.find((x) => x.status === 'failed');
  if (s.phase === 'failed' && failed?.unsure && failed.id !== 'stale') return { words: failed.checking ? 'Reading…' : 'Refresh', note: REFRESH_NOTE, act: 'refresh', ...(failed.checking ? { busy: true } : {}) };
  const stale = s.steps.find((x) => x.id === 'stale');
  // The request is promised only when one was counted at his press, its count was not finished (so it may go), or part of it already went.
  const sends = !!stale && (stale.status === 'next' || stale.status === 'failed') && (mayRequest(s.request) || !!stale.before);
  // Left out of the run at its start: his confirm said no request would go.
  const noSend = !!stale && leftOut(stale);
  const ended = stepsEnded(s);
  const skips = ended > 0 ? `Skips the ${countOf(ended, 'step', 'steps')} already done` : '';
  const tail = sends ? 'sends the request once' : noSend ? 'sends no request' : '';
  const note = skips && tail ? `${skips} and ${tail}.` : skips ? `${skips}.` : tail ? `${tail[0]!.toUpperCase()}${tail.slice(1)}.` : '';
  if (s.phase === 'failed') return { words: failed?.again ? 'Run it again' : 'Retry', note, act: 'resume' };
  return { words: left === 1 ? 'Run the other step' : `Run the other ${left}`, note, act: 'resume' };
}
