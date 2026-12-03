/**
 * The words of Remote Hosts > More settings > Main Walnut (MainWalnutGroup.tsx), from the server's facts
 * (api/leader-hosts.ts): the witnesses of the write permission as this server reads them, each one under "Show witness
 * details", whether the standby takes over by itself, and the two rules that never change (when it would act, what
 * ends the permission). Pure: every name comes in `Names`.
 *
 * The takeover switch: no window turns it on while a main Walnut it moved could not move back (the server refuses the
 * write, core/leader/switch/takeover-window.ts). One turned on in config.yaml the window at the main Walnut turns off
 * (POST /api/leader-hosts/setup/takeover-off): "Still active" until the standby's watch reads back that it will not
 * start a takeover, then "Off" with when it confirmed.
 */
import type { LeaderHostsFacts } from '@/api/leader-hosts';
import type { NoticeTone } from '@/components/common/NoticeCard';
import { ago, clock, witnessWhere, type Names } from './leader-hosts-model';
import { readBackWords } from './standby-part-model';

/** A reason inside a sentence: as written, one full stop. */
const reason = (s: string) => `${s.trim().replace(/[.]+$/, '')}.`;

export interface WitnessDetail {
  id: string;
  label: string;
  word: 'Confirms' | 'Not confirming' | 'Not read';
  tone: NoticeTone;
  help: string | null;
  /** Its state is the Cloud companion's: the line points to Phones & Cloud. */
  phones: boolean;
}

export interface MainWitnesses { line: string; tone: 'warn' | null; details: WitnessDetail[] }

/** "cloud-box, spare-box and the Cloud companion". */
function andList(names: string[]): string {
  return names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

export function mainWitnesses(f: LeaderHostsFacts, n: Names): MainWitnesses {
  const places = f.witnessPlaces ?? [];
  const rec = f.setup?.record ?? null;
  const w = f.witnesses ?? null;
  const details = places.map((p): WitnessDetail => {
    const where = witnessWhere(p.id, f, n);
    const label = where.kind === 'door' ? `At ${where.name}` : where.kind === 'unknown' ? `Witness ${p.id}` : `On ${where.name}`;
    const phones = where.kind === 'companion';
    if (!w) return { id: p.id, label, word: 'Not read', tone: 'muted', help: null, phones: false };
    const missing = w.unconfirmed.find((u) => u.id === p.id);
    if (!missing) return { id: p.id, label, word: 'Confirms', tone: 'ok', help: null, phones: false };
    const since = missing.since ? `since ${clock(missing.since)}` : 'since Walnut started here';
    return { id: p.id, label, word: 'Not confirming', tone: 'warn', help: `Has not confirmed ${n.localWords} ${since}.`, phones };
  });
  if (!f.section?.ok) {
    if (!f.section?.problem) {
      // Only the window at the main Walnut's computer sets one up (a phone reads).
      const where = f.canAct === false ? ` in Walnut on ${n.localWords}` : '';
      return { line: `None yet: setting up a standby copy from a host's Details${where} picks three.`, tone: null, details: [] };
    }
    return { line: `Not read: ${reason(f.section.problem)}`, tone: 'warn', details: [] };
  }
  if (rec && !rec.init?.ok) return { line: `Not set up yet: the setup under ${n.host(rec.host)} shows each step.`, tone: null, details };
  if (!w) return { line: 'Not read: this Walnut does not run the write permission now.', tone: null, details };
  if (w.error && !w.naming) return { line: `Could not be read: ${reason(w.error)}`, tone: 'warn', details };
  if (w.naming === w.of && w.of > 0) {
    const names = places.map((p) => witnessWhere(p.id, f, n).name);
    return { line: `${w.of} of ${w.of} answer: on ${andList(names)}.`, tone: null, details };
  }
  return { line: `${w.naming} of ${w.of} confirm ${n.localWords}, as it reads them at ${clock(w.at)}; ${w.need} are needed.`, tone: w.naming < w.need ? 'warn' : null, details };
}

export interface TakeoverRow {
  help: string;
  on: boolean;
  word: string;
  /** The word's dot: amber while the standby has not confirmed it off. */
  tone?: 'warn' | null;
  /** This window turns it off now: it is on, and this window acts at the main Walnut. */
  canTurnOff?: boolean;
  /** Turned off here and not confirmed: the standby's own line (Check again reads it back). */
  standby?: { label: string; word: string; help: string } | null;
}

/** "The standby takes over by itself": its state, and what this window may do with it. */
export function takeoverRow(f: LeaderHostsFacts, n: Names): TakeoverRow {
  const host = f.standby?.host ?? null;
  const standby = host ? n.host(host) : null;
  const t = f.section?.takeover ?? null;
  if (t) {
    const rule = `${standby ?? 'the standby'} takes over ${ago(t.afterS)} after your main Walnut is gone, from a copy at most ${ago(t.maxBehindS)} behind`;
    // The window at the main Walnut turns it off; turning it on again stays config.yaml's.
    if (f.canAct && f.here?.leads) return { on: true, word: 'On', canTurnOff: true, help: `On: ${rule}. Once off, only config.yaml turns it on again.` };
    return { on: true, word: 'In config.yaml', help: `On in config.yaml: ${rule}. Change it there.` };
  }
  // Turned off from this server: the standby's last read back (for the standby kept now) says whether it took it.
  const last = f.takeoverOff && f.takeoverOff.host === host ? f.takeoverOff : null;
  if (last && !last.confirmed && standby) {
    const why = readBackWords({ code: last.code, step: last.step, why: last.why }, standby);
    return {
      on: false, word: 'Still active', tone: 'warn',
      help: `Turned off here. Still active until ${standby} reads back that it will not start a takeover.`,
      standby: { label: `On ${standby}`, word: 'Still active', help: `Read back at ${clock(last.at)}: ${why}.` },
    };
  }
  if (last?.confirmed) {
    const at = last.readBack ? Date.parse(last.readBack) : NaN;
    return {
      on: false, word: 'Off',
      help: standby && Number.isFinite(at)
        ? `Off. ${standby} confirmed at ${clock(at)} that it won't take over automatically. Only config.yaml turns it on again.`
        : 'Off. No other machine keeps a copy to take over with. Only config.yaml turns it on again.',
    };
  }
  const refusal = f.section?.takeoverRefusal;
  const off = (help: string): TakeoverRow => ({ on: false, word: 'Not available', help });
  // An older server says no reason: the same as one-way, since a window never turned it on there.
  if (refusal === 'one-way' || refusal === undefined) {
    return off(standby
      ? `Off. Not available: ${standby} would take over for good, because the main Walnut could not move back to ${n.localWords} yet.`
      : `Off. Not available: there is no standby copy yet, and your main Walnut could not move back to ${n.localWords} after a takeover.`);
  }
  if (refusal === 'no-standby' || !standby) return off('Off. Not available: there is no standby copy to take over with yet.');
  if (refusal === 'unchecked') return off(`Off. Not available until Check readiness on ${standby} finds a way back to ${n.localWords}.`);
  return off('Off. Turning it on from this window comes later; config.yaml and the command line do it now.');
}

export const WHEN_IT_ACTS = 'All three: most witnesses agree the permission ran out, for the whole wait, and the copy is fresh enough.';

export function whatEndsPermission(n: Names): string {
  return `A crash, a lost network, a long sleep, and also quitting Walnut or shutting ${n.localWords} down.`;
}

/** More settings' summary: Main Walnut joins it while the experiment is on. */
export function moreSummary(o: { main: boolean; relay: boolean; away?: boolean }): string {
  const parts = [o.main && 'Main Walnut', o.relay && 'relay', 'secrets'].filter(Boolean) as string[];
  const head = andList(parts);
  // While the main Walnut is away a host's Details do not open (the page reads only).
  return `${head[0]!.toUpperCase()}${head.slice(1)}. ${o.away ? 'Read only while your main Walnut is away.' : 'A host\'s own settings are in its Details.'}`;
}
