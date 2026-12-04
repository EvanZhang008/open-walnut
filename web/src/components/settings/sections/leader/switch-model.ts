/**
 * The words of a leader switch from Settings > Remote Hosts, from the server's facts (api/leader-hosts.ts `switch`,
 * `switchOffer`, `switchResume`): the line under the Hosts heading while one runs or just ended, the view under the
 * host row it goes to (its steps in their order, each done, now or still to come), which keys it offers, and the confirm
 * before a start. Pure: every name comes in `Names`.
 *
 * Cancellation is always "Request cancellation", offered only while the server reads the switch as one a cancel still
 * rolls back for sure (before the switch stop); after the witnesses accepted the new leader it only goes forward
 * ("Finish the switch"). A record that says rolled back is read with who holds the write permission: lost means the
 * new leader took over first ("Not cancelled"). A switch stopped
 * before its commit is resumed only past the start's gate ("Recheck and resume"); where that gate is closed the view
 * gives the command and the machine to run it on instead. This server answers only while it runs: from the switch stop
 * on, the view says it shows what it last heard.
 */
import type { LeaderHostsFacts, ReadinessCheck, SwitchStep, WindowSwitch } from '@/api/leader-hosts';
import type { NoticeTone } from '@/components/common/NoticeCard';
import { ago, cap, clock, readinessRowWords, type Names } from './leader-hosts-model';

/** The forward steps of the old leader's job, in order (core/leader/switch/flow.ts). */
export const SWITCH_STEPS = ['preflight', 'handover', 'stop-source', 'wait-target', 'hand-off'] as const;
const ROLLING_BACK = new Set<SwitchStep>(['cancel', 'restore', 'start-source']);
/** How long a switch that ended (rolled back, refused) is still shown. */
export const SHOW_ENDED_MS = 60 * 60_000;

/** A reason inside a sentence: as written, one full stop. */
const reason = (s: string) => `${s.trim().replace(/[.]+$/, '')}.`;

export function stepTitle(step: (typeof SWITCH_STEPS)[number], target: string, n: Names): string {
  switch (step) {
    case 'preflight': return `Checks ${target} and the witnesses again`;
    case 'handover': return `Hands the write permission over to ${target}`;
    case 'stop-source': return `Stops Walnut on ${n.localWords} and sends the last changes`;
    case 'wait-target': return `${target} takes over`;
    case 'hand-off': return `${cap(n.localWords)} turns into a standby`;
  }
}

export type SwitchPhase = 'starting' | 'running' | 'rolling-back' | 'stopped' | 'stopped-committed' | 'cancelled' | 'rolled-back' | 'not-cancelled' | 'refused' | 'no-update';

/** The phases of a switch that ended: its view stays until closed (or a check of its row is opened), with Close. */
const ENDED_PHASES: ReadonlySet<SwitchPhase> = new Set(['cancelled', 'rolled-back', 'not-cancelled', 'refused']);
export const switchEnded = (v: { phase: SwitchPhase }): boolean => ENDED_PHASES.has(v.phase);
/** Whether the page shows this switch (its row's view, the Hosts line): while it is under way, or ended and not closed. */
export const switchShown = (v: { phase: SwitchPhase }, switchId: string | null | undefined, dismissed: string | null): boolean =>
  !switchEnded(v) || dismissed !== (switchId ?? null);

export interface SwitchStepRow { key: string; title: string; state: 'done' | 'now' | 'next' }

export interface SwitchView {
  phase: SwitchPhase;
  /** The host row it goes to, and its name. */
  host: string;
  target: string;
  word: string;
  tone: NoticeTone;
  text: string;
  /** A second sentence: what happens next, or what to do. */
  help: string | null;
  /** The steps in their order (step N of 5 is the Nth row), each done, now or still to come; the phone's too. */
  steps: SwitchStepRow[];
  /** "Request cancellation": offered, asked (waiting for the job's answer), or not there. */
  cancel: 'offer' | 'asked' | null;
  /** Before the commit: "Recheck and resume" (`recheck`: the job checks again and goes on only if safe), or only the command where the one-way gate is closed. */
  resume: 'recheck' | 'command' | null;
  finish: boolean;
  /** The command for the person at the machine, and that machine. */
  command: string | null;
}

function ended(sw: WindowSwitch, now: number): boolean {
  const at = Date.parse(sw.last?.at ?? sw.startedAt);
  return Number.isFinite(at) && now - at > SHOW_ENDED_MS;
}

/** The step number of a forward step (1-based), or the last forward step a rollback started from. */
function stepIndex(sw: WindowSwitch): number {
  const i = SWITCH_STEPS.indexOf(sw.step as (typeof SWITCH_STEPS)[number]);
  return i >= 0 ? i + 1 : 0;
}

/**
 * The switch as this window shows it, or null: none, one that ended over an hour ago, or one done (this server then
 * no longer leads, and never answers for it). `failedSince`: this page's reads fail since then (the server stopped
 * for the switch, or the link is down): the view is what it last heard.
 */
export function switchView(f: LeaderHostsFacts, n: Names, o: { now?: number; failedSince?: number | null } = {}): SwitchView | null {
  const sw = f.switch;
  if (!f.on || !sw) return null;
  const now = o.now ?? Date.now();
  // Done: nothing to show, unless a cancel was asked after the final mark (the switch went on: said, for an hour).
  if (sw.step === 'done' && (!sw.cancelTooLate || ended(sw, now))) return null;
  const final = sw.step === 'rolled-back';
  if (final && ended(sw, now)) return null;
  const host = sw.host ?? sw.to;
  const target = n.host(host);
  if (sw.step === 'done') {
    return {
      host, target, steps: [], cancel: null, resume: null, finish: false, command: null,
      phase: 'not-cancelled', word: 'Not cancelled', tone: 'warn',
      text: `${target} took over: the cancellation asked at ${clock(Date.parse(sw.cancelTooLate!))} came after ${n.localWords} had stopped for the switch, so it went on.`,
      help: `Your main Walnut runs on ${target} now.`,
    };
  }
  const index = stepIndex(sw);
  const steps: SwitchStepRow[] = [];
  if (!final && !ROLLING_BACK.has(sw.step)) {
    const rows = SWITCH_STEPS.map((k, i): SwitchStepRow => ({ key: k, title: stepTitle(k, target, n), state: i + 1 < index ? 'done' : i + 1 === index ? 'now' : 'next' }));
    // In their order: the head says "step N of 5", so the Nth row is that step (a step now moved up read as step 1).
    steps.push(...rows);
  }
  const of = SWITCH_STEPS.length;
  const acts = f.canAct === true;
  const base = { host, target, steps, cancel: null, resume: null, finish: false, command: null } as const;
  const asked = sw.cancelAsked && !sw.committed && !sw.cancelTooLate;
  const cancel: SwitchView['cancel'] = acts && sw.cancellable ? (sw.cancelAsked ? 'asked' : 'offer') : null;
  const notCancelled = sw.cancelTooLate
    ? `Not cancelled: the request came after ${n.localWords} had stopped for the switch, so the switch goes on to its end.`
    : sw.cancelAsked && sw.committed
      ? `Not cancelled: the witnesses had accepted ${target} when the request came, so the switch only goes forward.` : null;

  if (o.failedSince && !final) {
    const heard = f.at ? ` Last update ${ago((now - f.at) / 1000)} ago: step ${index || 1} of ${of}.` : '';
    return {
      ...base, phase: 'no-update', word: 'No update', tone: 'warn',
      text: `Reconnecting.${heard} This page shows what it last heard.`,
      help: `Walnut on ${n.localWords} stops for the switch from step 3; ${target} serves your main Walnut once it takes over.`,
      command: acts ? 'walnut leader switch --status' : null,
    };
  }
  if (sw.refused !== null) {
    return { ...base, phase: 'refused', word: 'Not ready', tone: 'warn', text: `The switch to ${target} was refused: ${reason(sw.refused)} Nothing changed; ${n.localWords} runs as usual.`, help: null };
  }
  if (final) {
    const at = clock(Date.parse(sw.last?.at ?? sw.startedAt));
    const byHand = sw.rollbackWhy === 'cancelled by hand';
    // The job's record says rolled back; who holds the write permission says whether it was: the witnesses decide.
    const permit = f.here?.permit?.state ?? null;
    const lostTo = f.here?.permit?.lostTo;
    if (permit === 'lost' && lostTo === sw.to) {
      return {
        ...base, phase: 'not-cancelled', word: 'Not cancelled', tone: 'warn',
        text: `${target} took over before the ${byHand ? 'cancellation' : 'roll back'} could stop it: the witnesses name it, and ${n.localWords} no longer holds the write permission.`,
        help: `Your main Walnut runs on ${target} now.`,
      };
    }
    const why = byHand || !sw.rollbackWhy ? '' : `: ${sw.rollbackWhy.trim().replace(/[.]+$/, '')}`;
    if (permit === 'lost') {
      // Lost for another cause (another machine named, or another server of this machine took its lock): said as it is.
      const other = lostTo ? Object.entries(f.hosts ?? {}).find(([, h]) => h.machine === lostTo)?.[0] : undefined;
      return {
        ...base, phase: byHand ? 'cancelled' : 'rolled-back', word: byHand ? 'Cancelled' : 'Rolled back', tone: 'warn',
        text: `The switch to ${target} rolled back at ${at}${why}, but ${n.localWords} no longer holds the write permission${lostTo ? `: the witnesses name ${other ? n.host(other) : lostTo}` : ''}.`,
        help: `On ${n.localWords}, walnut leader status says which Walnut leads.`,
      };
    }
    return {
      ...base, phase: byHand ? 'cancelled' : 'rolled-back', word: byHand ? 'Cancelled' : 'Rolled back', tone: 'muted',
      text: permit === 'leading'
        ? `The switch to ${target} rolled back at ${at}${why}. Your main Walnut runs on ${n.localWords} again.`
        : `The switch to ${target} rolled back at ${at}${why}. ${cap(n.localWords)} takes the write permission back once its handover runs out (up to a minute).`,
      help: 'Nothing moved.',
    };
  }
  if (ROLLING_BACK.has(sw.step)) {
    return { ...base, phase: 'rolling-back', word: 'Switching', tone: 'live', text: `Rolling the switch to ${target} back: nothing moves.`, help: sw.running ? null : `Its job stopped while it rolled back: on ${n.localWords}, run the command to finish it.`, command: !sw.running && acts ? 'walnut leader switch --resume' : null };
  }
  if (sw.running) {
    if (!sw.last) return { ...base, phase: 'starting', word: 'Switching', tone: 'live', text: `Starting the switch to ${target}.`, help: `${cap(n.localWords)} runs as usual while it checks again.` };
    return {
      ...base, phase: 'running', word: 'Switching', tone: 'live', cancel,
      text: `Moving your main Walnut to ${target}: step ${index} of ${of}.`,
      help: notCancelled ?? (asked ? 'Cancellation requested: the switch rolls back at its next step if it still can.'
        : index < 3 ? `${cap(n.localWords)} runs as usual until step 3; then Walnut is down for a few seconds while ${target} takes over.` : null),
    };
  }
  // The job stopped before the switch ended.
  if (sw.committed) {
    return {
      ...base, phase: 'stopped-committed', word: 'Waits for you', tone: 'warn', finish: acts,
      text: `The witnesses accepted ${target}, but the switch stopped at step ${index} of ${of}.`,
      help: notCancelled ?? (acts ? 'It only goes forward now: Finish the switch completes it.' : `It only goes forward now: Walnut on ${n.localWords} finishes it.`),
    };
  }
  // An older server says nothing of the gate: closed.
  const gate = f.switchResume && f.switchResume.host === host ? f.switchResume.refusal : { code: 'unknown', why: 'this Walnut does not say whether the way back is there' };
  const closed = gate !== null;
  return {
    ...base, phase: 'stopped', word: 'Waits for you', tone: 'warn', cancel,
    resume: acts ? (closed ? 'command' : 'recheck') : null,
    command: acts && closed ? 'walnut leader switch --resume' : null,
    text: `The switch to ${target} stopped at step ${index} of ${of}.`,
    // The help names only the keys this view offers: past the handover no cancel, and a window elsewhere none.
    help: notCancelled ?? (asked ? 'Cancellation requested: the switch rolls back at its next step if it still can.'
      : closed ? `Resuming is not offered here: ${reason(gate.why)}`
        : !acts ? `Walnut on ${n.localWords} resumes${sw.cancellable ? ' or cancels' : ''} it.`
          : cancel ? 'Recheck and resume goes on only if it is safe; Request cancellation rolls it back. Neither loses anything.'
            : `Recheck and resume goes on only if it is safe. Cancelling is no longer offered ${index > 2 ? 'past the handover' : 'at this step'}.`),
  };
}

export interface SwitchConfirm { title: string; lines: string[]; confirmLabel: string }

/**
 * The confirm before a start: the downtime as the rehearsals measured it between two machines
 * (docs/reference/leader-switch.md, Downtime: small homes 7.1 to 28.9 s, 20 GB 18.6 to 42.0 s), the sessions the
 * check found moving and ending, when a cancel still rolls it back, and what moving back later takes.
 */
export function switchConfirm(check: ReadinessCheck, target: string, n: Names): SwitchConfirm {
  const sessions = check.rows.find((r) => r.key === 'sessions');
  return {
    title: `Switch your main Walnut to ${target}?`,
    lines: [
      `Walnut stops on ${n.localWords} and starts on ${target} from its copy. In rehearsals between two machines it was down 7 to 29 s with a small Walnut, 19 to 42 s with 20 GB.`,
      ...(sessions ? [`Sessions: ${readinessRowWords(sessions, target, n).line}`] : []),
      `Request cancellation is offered until Walnut stops here and rolls it back; one that comes as it stops can be too late, and this page then says Not cancelled.`,
      `Moving back to ${n.localWords} later waits for a whole copy back here, verified, and a new readiness check.`,
    ],
    confirmLabel: `Switch to ${target}`,
  };
}
