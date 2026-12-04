/**
 * The words Settings > Remote Hosts says about the main Walnut (the leader) and its standby copy, from the server's
 * facts (api/leader-hosts.ts): the one line under the Hosts heading, each row's tag and state, the row menu's item and
 * why it is disabled, and the readiness check's rows. Pure: every name comes in `Names`.
 *
 * "Your main Walnut" is the leader (the Overview's chip already says it; 2026-11-05 "Leads" read as jargon); the
 * help line ties the two words together once.
 */
import type { LeaderHostsFacts, ReadinessCheck, ReadinessRow } from '@/api/leader-hosts';
import type { NoticeTone } from '@/components/common/NoticeCard';
import { clockTime } from '@/utils/time';

export interface Names {
  /** The server's own machine: as a label ("This Mac") and inside a sentence ("this Mac"). */
  local: string;
  localWords: string;
  /** A host row's name. */
  host: (alias: string) => string;
}

/**
 * The main Walnut's machine by name when the caller is not at it: a phone, a browser elsewhere, or the old leader's
 * window after a switch (it acts there, so `canAct` no longer says it; `here.atCaller` does). Its own host row's name
 * first (cloud-box), else its host name. Null at its machine.
 */
export function elsewhereName(f: LeaderHostsFacts | null, labels: Record<string, string>): string | null {
  const h = f?.on ? f.here : undefined;
  if (!h || !(h.atCaller === false || (h.atCaller === undefined && f!.canAct === false))) return null;
  // The server's own name for itself (own-host-row.ts ownMachineLabelOf), the one source; an older server names none.
  return h.label || (h.host ? labels[h.host] ?? h.host : null) || (h.name || null);
}

/**
 * The copy's host stayed out of reach through the last batch and nothing reached it since: no copy there yet and none
 * on its way (the old leader after a switch, before its host service dials in; a standby host that is down). The
 * runner says out of reach only when a batch ended so (core/standby/copy-state.ts), with its reason; the next batch,
 * under way, has sent nothing until the host answers.
 */
export function waitsForHost(s: NonNullable<LeaderHostsFacts['standby']>): boolean {
  return !!s.host && !!s.unreachable && !s.held && !s.underWay?.sentBytes && !s.underWay?.applying;
}

/**
 * The first copy is on its way to the standby: none there yet, and the batch under way has reached the host (some of
 * its chunks arrived, or it is being applied there). A batch that only started (it marks itself under way before it
 * reaches the host) is not yet.
 */
export function firstCopyGoing(s: NonNullable<LeaderHostsFacts['standby']>): boolean {
  return !s.held && (!!s.underWay?.sentBytes || !!s.underWay?.applying);
}

/**
 * A batch's reason as the page says it: a sentence, without the "Error:" its exception text starts with, the copy's
 * host by its row's name ("downbox" -> "Beta box").
 */
function reasonText(reason: string, host: string | null, name: string): string {
  const bare = reason.replace(/^(?:[A-Za-z]*Error:\s*)+/, '');
  const key = host ? new RegExp(`(?<![\\w.-])${host.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w-]|\\.\\w)`, 'g') : null;
  return sentence(key && name !== host ? bare.replace(key, () => name) : bare);
}

/** How long a copy may be behind before the page says so: the switch's own limit for a recent batch (300 s). */
export const COPY_BEHIND_S = 300;

export const HELP_LINE = 'Your main Walnut is the leader: it keeps your tasks and runs the CEO. Move it from a host\'s ··· menu.';

export function clock(ms: number): string {
  return clockTime(ms);
}

export function sizeText(bytes: number): string {
  // A home of a few hundred KB (a fresh Walnut) is never "0.0 GB".
  if (bytes >= 1024 ** 3 * 0.95) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${Math.round(bytes / 1024 ** 2)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** "12 s", "9 min", "3 h". */
export function ago(s: number): string {
  if (s < 60) return `${Math.max(0, Math.round(s))} s`;
  if (s < 3600) return `${Math.round(s / 60)} min`;
  return `${Math.round(s / 3600)} h`;
}

export const cap = (s: string) => (s ? s[0]!.toUpperCase() + s.slice(1) : s);
/** "a, b and c": one list in the page's words (every leader view uses this one). */
export const listWords = (items: readonly string[]): string => (items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`);
export const sentence = (s: string) => { const t = cap(s.trim()); return /[.!?]$/.test(t) ? t : `${t}.`; };

/**
 * Where a witness is kept: this machine, its host row, the paired Cloud companion (its door is the companion's, or
 * other witnesses are relayed through it), or its door's host; `name` as a sentence says it.
 */
export type WitnessWhere = { kind: 'here' | 'host' | 'companion' | 'door' | 'unknown'; name: string };
export function witnessWhere(id: string, f: LeaderHostsFacts, n: Names): WitnessWhere {
  const w = f.witnessPlaces?.find((p) => p.id === id);
  if (w?.here) return { kind: 'here', name: n.localWords };
  if (w?.host) return { kind: 'host', name: n.host(w.host) };
  if (w?.companion || w?.relays) return { kind: 'companion', name: 'the Cloud companion' };
  if (w?.doorHost) return { kind: 'door', name: w.doorHost };
  return { kind: 'unknown', name: `witness ${id}` };
}

/** A witness by where it is kept, as the subject of a sentence ("cloud-box's witness"). */
export function witnessName(id: string, f: LeaderHostsFacts, n: Names): string {
  const w = witnessWhere(id, f, n);
  switch (w.kind) {
    case 'here': return `${n.local}'s witness`;
    case 'host': return `${w.name}'s witness`;
    case 'companion': return 'The Cloud companion\'s witness';
    case 'door': return `The witness at ${w.name}`;
    default: return `Witness ${id}`;
  }
}

export interface HostsLine { word: string; tone: NoticeTone; text: string; help: string | null }

/** The check of the standby host that finished last, when it refused (the page says Not ready until a new one passes). */
function refusedCheck(f: LeaderHostsFacts): ReadinessCheck | null {
  const c = f.check;
  if (!c?.finishedAt || c.verdict !== 'refused') return null;
  return f.standby?.host === c.host ? c : null;
}

/** The line under the Hosts heading, or null when the experiment is off (the page as it is). */
export function hostsLine(f: LeaderHostsFacts, n: Names): HostsLine | null {
  if (!f.on) return null;
  const calm = f.canAct
    ? HELP_LINE
    // Away from it, `localWords` is the main Walnut's machine by its own host row (elsewhereName).
    : `Your main Walnut is the leader. To move it, open Remote Hosts in Walnut on ${n.localWords}.`;
  const s = f.standby;
  const standbyName = s?.host ? n.host(s.host) : null;
  const where = standbyName ?? `a folder on ${n.localWords}`;
  // An undo took the settings out while the permission it loaded still runs (until Walnut restarts).
  if (!s && f.here?.permit && !f.section?.ok) {
    return { word: 'Restart needed', tone: 'warn', text: `The setup was undone. Restart Walnut on ${n.localWords}: it still runs the permission it loaded, and sends and routines wait until then.`, help: null };
  }
  if (!s) return { word: 'Not set up', tone: 'muted', text: `Your main Walnut runs on ${n.localWords}, with no standby copy yet.`, help: calm };
  if (f.section && !f.section.ok) {
    return { word: 'Not set up', tone: 'muted', text: `Your main Walnut runs on ${n.localWords}; its standby copy is on ${where}. The leader switch is not set up: ${f.section.problem ?? 'its settings are missing'}.`, help: calm };
  }
  const rec = f.setup?.record;
  if (f.here?.leads && !f.here.permit) {
    return { word: 'Restart needed', tone: 'warn', text: `${rec ? 'Setup saved. ' : ''}Restart Walnut on ${n.localWords} to load the permission: it is loaded only when Walnut starts.`, help: null };
  }
  if (rec && rec.host === s.host && f.here?.leads && !(rec.init?.ok && f.witnesses && f.witnesses.naming === f.witnesses.of)) {
    const done = rec.init?.results.filter((r) => r.ok).length ?? 0;
    const copy = s.held ? 'The first copy is whole.' : s.underWay ? `The first copy is sending${s.underWay.sentBytes ? `: ${sizeText(s.underWay.sentBytes)} so far` : ''}.` : '';
    if (rec.follow?.state === 'stopped') {
      return { word: 'Needs a look', tone: 'warn', text: `Walnut stopped trying to set up the witnesses at ${clock(rec.follow.stoppedAt ?? Date.now())}: ${done} of ${rec.witnesses.length} set up. Retry is in the setup under ${n.host(rec.host)}.`, help: null };
    }
    return { word: 'Setting up', tone: 'live', text: `Setting up the witnesses: ${done} of ${rec.witnesses.length} set up.${copy ? ` ${copy}` : ''}`, help: null };
  }
  if (!s.held) {
    // Out of reach with nothing there yet: no promise, the reason in the help. A batch that failed with the host
    // answering says Copy stopped below.
    if (waitsForHost(s)) {
      return { word: 'Not connected', tone: 'warn', text: `Your main Walnut runs on ${n.localWords}. No copy goes to ${where} until it connects.`, help: s.lastFailure ? reasonText(s.lastFailure.reason, s.host, where) : calm };
    }
    if (s.underWay) {
      // Under way, nothing there yet (a batch marks itself under way before it reaches the host): starting, not sending.
      if (!firstCopyGoing(s)) return { word: 'Starting', tone: 'live', text: `Starting the first copy to ${where}: nothing has reached it yet.`, help: calm };
      const sent = s.underWay.applying ? 'it is being applied there' : `${sizeText(s.underWay.sentBytes ?? 0)} sent so far`;
      return { word: 'Sending', tone: 'live', text: `Sending the first copy to ${where}: ${sent}.`, help: calm };
    }
    if (s.lastFailure) return { word: 'Copy stopped', tone: 'error', text: `The first copy to ${where} stopped. ${cap(n.localWords)} runs as usual.`, help: reasonText(s.lastFailure.reason, s.host, where) };
    return { word: 'Sending', tone: 'live', text: `The first copy to ${where} starts with the next batch.`, help: calm };
  }
  const refused = refusedCheck(f);
  if (refused) {
    const count = refused.rows.filter((r) => r.state === 'refused').length;
    return { word: 'Not ready', tone: 'warn', text: `${cap(n.localWords)} runs as usual. ${standbyName ?? 'The standby'} cannot take over yet: ${count === 1 ? 'one check' : `${count || 'some'} checks`} refused.`, help: null };
  }
  if (s.behindS !== null && s.behindS > COPY_BEHIND_S) {
    return { word: 'Copy behind', tone: 'warn', text: `${cap(n.localWords)} runs as usual. ${standbyName ? `${standbyName}'s copy` : 'The standby copy'} is ${ago(s.behindS)} behind; try again once it catches up.`, help: s.lastFailure ? reasonText(s.lastFailure.reason, s.host, where) : null };
  }
  const w = f.witnesses;
  if (w?.error && !w.naming) return { word: 'Needs a look', tone: 'warn', text: `The witnesses could not be read: ${w.error}.`, help: null };
  if (w && w.unconfirmed.length) {
    const first = w.unconfirmed[0]!;
    const who = witnessName(first.id, f, n);
    const others = w.unconfirmed.length > 1 ? ` and ${w.unconfirmed.length - 1} more` : '';
    const since = first.since ? ` since ${clock(first.since)}` : '';
    return { word: 'Needs a look', tone: 'warn', text: `${who}${others} has not confirmed ${n.localWords}${since}; ${w.naming} of ${w.of} still ${w.naming === 1 ? 'does' : 'do'} (${w.need} needed).`, help: null };
  }
  const answer = w ? ` ${w.answered} of ${w.of} witnesses answer.` : '';
  return { word: 'Ready', tone: 'ok', text: `Your main Walnut runs on ${n.localWords}; its standby copy is on ${where}.${answer}`, help: calm };
}

export interface RowMenuSpec { key: string; label: string; disabled: boolean; why?: string }

export interface RowBits {
  tag: 'main' | 'standby' | null;
  /** Said after the row's own state line. */
  state: string | null;
  item: RowMenuSpec | null;
}

/** What one host row shows of the leader: its tag, a few words after its state, and its menu's first item. */
export function rowBits(f: LeaderHostsFacts, row: { alias: string; local: boolean }, n: Names): RowBits | null {
  if (!f.on) return null;
  const leads = !!f.here?.leads;
  if (row.local) return { tag: leads ? 'main' : null, state: null, item: null };
  const role = f.hosts?.[row.alias];
  const s = f.standby;
  const isStandby = role?.role === 'standby' || (!!s?.host && s.host === row.alias);
  const name = n.host(row.alias);
  let state: string | null = null;
  // Out of reach with nothing there yet: no standby tag and no copy words beyond that (its own line says since when).
  const waits = isStandby && !!s && waitsForHost(s);
  if (waits) state = 'no copy goes there until it connects';
  else if (isStandby && s) {
    if (s.held) state = s.behindS === null ? 'standby copy' : `standby copy ${ago(s.behindS)} behind`;
    else if (s.underWay) state = firstCopyGoing(s) ? 'sending the first copy' : 'starting the first copy';
    else if (s.lastFailure) state = 'first copy stopped';
    else state = 'standby copy not sent yet';
  }
  let item: RowMenuSpec | null = null;
  if (f.canAct && leads) {
    if (isStandby) {
      const why = !f.section?.ok ? `The leader switch is not set up: ${f.section?.problem ?? 'its settings are missing'}.`
        : !role?.switchTarget ? `${name} is not one of the machines the leader switch moves between.`
        : !f.here?.permit ? `Restart Walnut on ${n.localWords} first: it loads the permission only when it starts.`
        : f.here.permit.state !== 'leading' ? `${cap(n.localWords)} does not hold the write permission now (${f.here.permit.state}).`
        : undefined;
      item = { key: 'leader-move', label: 'Move main Walnut here...', disabled: !!why, ...(why ? { why } : {}) };
    } else if (s) {
      const where = s.host ? n.host(s.host) : `a folder on ${n.localWords}`;
      item = { key: 'leader-standby-here', label: 'Move the standby copy here...', disabled: true, why: `Walnut keeps one standby copy, on ${where}; moving it is not offered here.` };
    } else {
      // Before any setup: the setup from this page, on a host that can keep a copy (setup-plan.ts placesFor).
      const place = f.setup?.places?.find((p) => p.kind === 'host' && p.host === row.alias);
      if (place) item = { key: 'leader-setup', label: 'Keep a standby copy here...', disabled: !!place.why, ...(place.why ? { why: sentence(place.why) } : {}) };
    }
  }
  return { tag: isStandby && !waits ? 'standby' : null, state, item };
}

export interface RowWords { title: string; line: string; detail?: string; word: string; tone: NoticeTone }

const STATE_WORD: Record<ReadinessRow['state'], { word: string; tone: NoticeTone }> = {
  checking: { word: 'Checking...', tone: 'live' },
  ready: { word: 'Ready', tone: 'ok' },
  refused: { word: 'Refused', tone: 'error' },
  'not-yet': { word: 'Not yet', tone: 'muted' },
  waits: { word: 'Waits', tone: 'muted' },
};

/** One row of the readiness check in words. `target` is the host's name. */
export function readinessRowWords(r: ReadinessRow, target: string, n: Names): RowWords {
  const f = r.facts ?? {};
  const st = STATE_WORD[r.state];
  const why = r.why ? sentence(r.why) : undefined;
  const pending = r.state === 'checking' ? 'Checking...' : undefined;
  const base = (title: string, ready: string, refused?: string): RowWords => ({
    title,
    line: pending ?? (r.state === 'ready' ? ready : refused ?? why ?? ''),
    ...(r.state !== 'ready' && refused && why && refused !== why ? { detail: why } : {}),
    ...st,
  });
  switch (r.key) {
    case 'permit':
      return base(`${n.local} holds the write permission`, 'Only your running main Walnut can hand it over.');
    case 'witnesses-here': {
      const counted = f.answered !== undefined && f.of !== undefined;
      return base(`Witnesses, as ${n.localWords} reads them`, counted ? `${f.answered} of ${f.of} answer and name ${n.localWords}.` : `A majority answer and name ${n.localWords}.`, counted && f.naming !== undefined && f.need !== undefined ? `${f.answered} of ${f.of} answer; ${f.naming} name ${n.localWords} (${f.need} needed).` : undefined);
    }
    case 'copy': {
      const last = f.landedAgoS !== undefined && f.landedAgoS !== null ? `Last copy ${ago(f.landedAgoS)} ago. ` : '';
      return base(`${target}'s copy`, `${last}It verifies; nothing in it was changed by hand.`);
    }
    case 'witnesses-there': {
      const counts = f.alone !== undefined && f.of !== undefined && f.need !== undefined ? `${f.alone} of ${f.of} on its own (${f.need} needed).` : undefined;
      return base(`Witnesses ${target} reaches without ${n.localWords}`, counts ?? 'A majority on its own.', counts);
    }
    case 'run': {
      const disk = f.freeBytes !== undefined && f.freeBytes !== null && f.needBytes ? `${sizeText(f.freeBytes)} free where the new home goes, ${sizeText(f.needBytes)} needed. ` : '';
      const ver = f.version ? (f.version === f.ourVersion ? `Walnut ${f.version}, the same as ${n.localWords}.` : `Walnut ${f.version}; ${n.localWords} runs ${f.ourVersion}.`) : '';
      return base(`${target} can run it`, `${disk}${ver}`.trim());
    }
    case 'caught-up': {
      const win = f.windowMs ? `${Math.round(f.windowMs / 60_000)} minute` : '';
      return base('Caught up', `The last part of the copy fits the ${win} switch window.`.replace('the  switch', 'the switch'));
    }
    case 'sessions': {
      const moves = f.moves ?? 0;
      const ends = f.ends ?? [];
      const moved = moves ? `${moves} move${moves === 1 ? 's' : ''} to ${target}.` : 'No session moves.';
      const ended = ends.length ? ` ${ends.length} end${ends.length === 1 ? 's' : ''}: ${ends.map((e) => e.title).join(', ')}.` : '';
      return base('Sessions', moves || ends.length ? `${moved}${ended}` : 'No session works in the data home.');
    }
    case 'way-back': {
      const reach = f.alone !== undefined ? `${n.local} would reach ${f.alone} of ${f.of} witnesses` : `${n.local}'s reach of the witnesses was not read`;
      const notYet = f.relayNeeded && !f.relayCommit
        ? `${reach}: the relay a way back needs stays off until it was run on real machines.`
        : f.alone !== undefined ? `${reach} on its own (${f.need} needed).` : `${reach}.`;
      const ready = f.alone !== undefined && f.of !== undefined && f.need !== undefined ? `${n.local} reaches ${f.alone} of ${f.of} witnesses on its own (${f.need} needed).` : `${n.local} reaches a majority of the witnesses on its own.`;
      const w = base(`A way back to ${n.localWords}`, ready, notYet);
      return f.oldMachine ? { ...w, detail: sentence(f.oldMachine) } : w;
    }
    default:
      return base('Before the switch', '');
  }
}

export interface CheckHead { tone: NoticeTone | 'plain'; text: string }

/** The readiness check's first line: running, refused, one-way (no move offered here), or ready. */
export function checkHead(c: ReadinessCheck | null, target: string, n: Names): CheckHead {
  if (!c) return { tone: 'plain', text: 'Checks every part of the switch; nothing changes.' };
  if (!c.finishedAt) return { tone: 'live', text: 'Checking. Nothing changes while it checks.' };
  const at = `Checked ${clock(c.finishedAt)}.`;
  if (c.verdict === 'ready') return { tone: 'ok', text: `${at} Ready: ${target} can take over, and ${n.localWords} could lead again after it.` };
  if (c.verdict === 'one-way') {
    const back = c.rows.find((r) => r.key === 'way-back');
    const relay = back?.facts?.relayNeeded && !back.facts.relayCommit;
    const head = `${at} Moving is not offered here yet: your main Walnut could not move back to ${n.localWords}`;
    return {
      tone: 'warn',
      text: relay ? `${head}. This stays so until the way back was run on real machines.`
        : back?.why ? `${head}: ${back.why.replace(/[.\s]+$/, '')}.`
          : `${head}, which would not reach enough witnesses on its own.`,
    };
  }
  // Refused, or a verdict this window does not know: never ready.
  const count = c.rows.filter((r) => r.state === 'refused').length;
  const what = count === 1 ? 'one check refused' : count ? `${count} checks refused` : 'some checks could not run';
  return { tone: 'warn', text: `${at} Not ready: ${what}. Nothing changed; ${n.localWords} runs as usual.` };
}
