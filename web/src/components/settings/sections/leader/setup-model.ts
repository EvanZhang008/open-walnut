/**
 * The words of a standby copy set up from Settings > Remote Hosts (the setup panel under a host row, SetupPanel.tsx):
 * the witness picker's places, the check's rows, and after the save the three steps (saved, restart, witnesses), the
 * first copy beside them and "Standby ready". Pure: the facts are the server's (api/leader-hosts.ts), every name comes
 * in `Names`.
 */
import type { LeaderHostsFacts, SetupCheck, SetupFollow, SetupPlace, SetupRow, SetupView } from '@/api/leader-hosts';
import type { NoticeTone } from '@/components/common/NoticeCard';
import { cap, clock, sizeText, sentence, type Names, type RowWords } from './leader-hosts-model';

/** What a place says in the picker (its name is its label). */
export function placeLine(p: SetupPlace, slot: number, picks: readonly (string | null)[], names: Names): { line: string; disabled: boolean } {
  const other = picks.findIndex((k, i) => i !== slot && k === p.key);
  if (other >= 0) return { line: `Unavailable: already witness ${other + 1}.`, disabled: true };
  if (p.why) return { line: `Unavailable: ${p.why}.`, disabled: true };
  if (p.kind === 'companion') return { line: 'Kept by the Cloud companion\'s witness door.', disabled: false };
  return { line: p.beforeLead ? 'Keeps a witness in its Walnut service.' : `Keeps a witness in its Walnut service; it has not dialed ${names.localWords}.`, disabled: false };
}

/** Where a picked witness is, in a row's help line. */
export function placeWhere(p: SetupPlace | undefined): string {
  if (!p) return 'Pick a place: three places, two must agree, so pick machines rarely off at once.';
  return p.kind === 'companion' ? 'On the Cloud companion.' : `On ${p.label}, kept by its Walnut service.`;
}

/** The first pick: the standby host, the companion, then the first other host that can keep one. */
export function defaultPicks(places: readonly SetupPlace[], target: string): Array<string | null> {
  const ok = (p: SetupPlace | undefined) => (p && !p.why ? p.key : null);
  const own = ok(places.find((p) => p.kind === 'host' && p.host === target));
  const companion = ok(places.find((p) => p.kind === 'companion'));
  const other = ok(places.find((p) => p.kind === 'host' && p.host !== target && !p.why));
  return [own, companion, other];
}

const WORD: Record<SetupRow['state'], { word: string; tone: NoticeTone }> = {
  checking: { word: 'Checking...', tone: 'live' },
  ready: { word: 'Ready', tone: 'ok' },
  refused: { word: 'Not ready', tone: 'error' },
  note: { word: 'Not yet', tone: 'muted' },
};

const count = (f: SetupRow['facts']) => (f && typeof f.count === 'number' && typeof f.of === 'number' && typeof f.need === 'number' ? `${f.count} of ${f.of}` : null);

/** One row of the setup's check. */
export function setupRowWords(r: SetupRow, target: string, n: Names): RowWords {
  const { word, tone } = WORD[r.state];
  const f = r.facts ?? {};
  const why = r.why ? sentence(r.why) : '';
  switch (r.key) {
    case 'walnut':
      return { title: `Walnut on ${target}`, line: r.state === 'ready' && f.version ? `${f.version}, the same as ${n.localWords}.` : why || 'Asking the host which Walnut it has...', word, tone };
    case 'room': {
      const nums = typeof f.needBytes === 'number' && typeof f.homeBytes === 'number'
        ? `a first copy needs up to ${sizeText(f.needBytes)}, twice the ${sizeText(f.homeBytes)} home` : null;
      const free = typeof f.freeBytes === 'number' ? `${sizeText(f.freeBytes)} free where the copy goes` : null;
      const line = r.state === 'checking' ? `Measuring the Walnut data on ${n.localWords}...`
        : r.state === 'ready' && free && nums ? `${free}; ${nums}.`
        : [why, free && nums ? `${cap(free)}; ${nums}.` : nums ? `${cap(nums)}.` : ''].filter(Boolean).join(' ');
      return { title: `Room on ${target}`, line, word, tone };
    }
    case 'copy-link':
      return { title: 'Copy link', line: r.state === 'ready' ? `${cap(n.localWords)} reaches ${target}'s Walnut service.` : why, word, tone };
    case 'witnesses-there': {
      const c = count(f);
      return { title: `Witnesses ${target} reaches without ${n.localWords}`, line: r.state === 'ready' && c ? `${c} on its own (${f.need} needed).` : [c ? `${c} on its own (${f.need} needed).` : '', why].filter(Boolean).join(' '), word, tone };
    }
    case 'first-lead': {
      const c = count(f);
      return { title: `Witnesses ${n.localWords} reaches before it leads`, line: r.state === 'ready' && c ? `${c} (${f.need} needed), each holding nothing yet: it can take the permission after the restart.` : [c ? `${c} (${f.need} needed).` : '', why].filter(Boolean).join(' '), word, tone };
    }
    case 'way-back':
      return {
        title: `A way back to ${n.localWords}`,
        line: r.state === 'ready' && f.hostKey ? `After a switch, the copy comes back through ${n.host(f.hostKey)}'s row.` : `${why} The setup goes ahead without it.`.trim(),
        word, tone,
      };
  }
}

/** The head of the check: what the Save setup row says. */
export function checkSummary(c: SetupCheck | null, picked: number): string {
  if (picked < 3) return 'Runs once three witnesses are picked; changes nothing.';
  if (!c) return 'Checking...';
  if (c.problems.length) return sentence(c.problems.join('; '));
  if (c.rows.some((r) => r.state === 'checking')) return 'Checking...';
  return c.ready ? 'Saves the settings and starts the first copy. Walnut then restarts once to load the permission and sets up the witnesses.'
    : 'Not ready: the rows above say what to change.';
}

export interface StepWords extends RowWords { action?: 'restart' | 'retry-witnesses' | 'retry-copy' | 'check-readiness' | 'undo' }

/** What the witnesses' follow does next, in a sentence. */
export function followWords(fo: SetupFollow | undefined): string {
  if (fo?.state === 'running') return 'Walnut is trying again now.';
  if (fo?.state === 'waiting' && fo.nextAt) return `Walnut tries again at ${clock(fo.nextAt)}; Retry tries now.`;
  // The server's own word (its follow's state 'stopped'), its time read first: the line names no field after its words.
  if (fo?.state === 'stopped' && fo.stoppedAt) { const at = clock(fo.stoppedAt); return `Walnut stopped trying at ${at}: Retry tries again.`; }
  return 'Retry tries again.';
}

/**
 * How long after every witness was set up the page's own read may still lag (it reads the witnesses every 15 s, as
 * the permission's runtime last reached them) before a witness that does not name this computer is a problem.
 */
export const READ_BACK_GRACE_MS = 90_000;

/** After the save: the steps, the first copy beside them, and whether the standby is ready. */
export function setupSteps(f: LeaderHostsFacts, v: SetupView, target: string, n: Names, now = Date.now()): { steps: StepWords[]; copy: StepWords; ready: boolean; undo: StepWords | null } {
  const rec = v.record!;
  const of = rec.witnesses.length;
  const saved: StepWords = { title: '1. Settings saved', line: `${clock(rec.savedAt)}: the standby host and the ${of} witnesses are written to the settings.`, word: 'Done', tone: 'ok' };
  const restart: StepWords = v.permitLoaded
    ? { title: '2. Restart Walnut to load the permission', line: `Restarted ${clock(v.startedAt)}.`, word: 'Done', tone: 'ok' }
    : v.canRestart
      ? { title: '2. Restart Walnut to load the permission', line: 'The permission loads only when Walnut starts. Phones and browsers wait a few seconds.', word: '', tone: 'muted', action: 'restart' }
      : { title: '2. Restart Walnut to load the permission', line: `The permission loads only when Walnut starts, and this Walnut cannot restart itself: quit Walnut on ${n.localWords} and open it again.`, word: 'Waiting', tone: 'warn' };
  const results = rec.init?.results ?? [];
  const setUp = results.filter((r) => r.ok).length;
  const w = f.witnesses;
  const readBack = !!rec.init?.ok && !!w && !w.error && w.naming === w.of;
  let witnesses: StepWords;
  if (!v.permitLoaded) witnesses = { title: '3. Set up the witnesses', line: 'After the restart: Walnut sets up the witnesses and reads them back. Sends and routines wait until then.', word: 'Next', tone: 'muted' };
  else if (readBack) witnesses = { title: '3. Set up the witnesses', line: `Read back ${clock(w!.at)}: ${setUp} of ${of} set up, and ${n.localWords} holds its write permission at all ${of}.`, word: 'Done', tone: 'ok' };
  else if (rec.initRunning || !rec.init) witnesses = { title: '3. Set up the witnesses', line: `Setting up and reading back${rec.init ? `: ${setUp} of ${of} so far` : ''}. Sends and routines wait until then.`, word: rec.init ? `${setUp} of ${of}` : 'Setting up', tone: 'live' };
  // Every one set up: the page's read may lag a little, and the setup tries no more (its follow ends once all are set up).
  else if (rec.init.ok && now - rec.init.at < READ_BACK_GRACE_MS) witnesses = { title: '3. Set up the witnesses', line: `${setUp} of ${of} set up, ${clock(rec.init.at)}; reading them back.`, word: 'Reading back', tone: 'live' };
  else if (rec.init.ok) witnesses = { title: '3. Set up the witnesses', line: `${setUp} of ${of} set up, ${clock(rec.init.at)}, but ${w ? `${w.naming} of ${w.of} name ${n.localWords}` : 'none read back yet'}. Retry sets them up and reads them again.`, word: `${w?.naming ?? 0} of ${of}`, tone: 'warn', action: 'retry-witnesses' };
  else {
    const missing = results.filter((r) => !r.ok).map((r) => `${r.witness}: ${r.error ?? 'not set up'}`);
    const why = rec.init.why ?? (missing.join('; ') || 'not set up');
    witnesses = { title: '3. Set up the witnesses', line: `${setUp} of ${of} set up, ${clock(rec.init.at)}. ${sentence(why)} ${followWords(rec.follow)}`, word: `${setUp} of ${of}`, tone: 'warn', action: 'retry-witnesses' };
  }
  const s = f.standby;
  const total = typeof v.homeBytes === 'number' && v.homeBytes > 0 ? v.homeBytes : null;
  const sent = s?.underWay?.sentBytes ?? s?.underWay?.stagedBytes;
  // The witnesses' keys are minted at their setup, in config.yaml: a copy that landed before it does not carry them, and
  // the standby could not reach the companion's door with it (the next batch brings them).
  const keysIn = !rec.init?.ok || !s?.landedAt || s.landedAt > rec.init.at;
  let copy: StepWords;
  if (s?.held && !keysIn) copy = { title: 'First copy', line: `Whole and verified at ${clock(s.landedAt!)}; the next batch brings the witnesses' keys.`, word: 'Sending', tone: 'live' };
  else if (s?.held) copy = { title: 'First copy', line: s.landedAt ? `Whole and verified at ${clock(s.landedAt)}.` : 'Whole and verified.', word: 'Done', tone: 'ok' };
  else if (s?.underWay) copy = { title: 'First copy', line: s.underWay.applying ? `Sent; ${target} applies it now. Verified once whole.` : `${typeof sent === 'number' ? sizeText(sent) : 'Nothing yet'}${total ? ` of ${sizeText(total)}` : ''} sent. Verified once whole.`, word: 'Sending', tone: 'live' };
  else if (s?.lastFailure) copy = { title: 'First copy', line: `Stopped ${clock(s.lastFailure.at)}: ${s.lastFailure.reason.replace(/\.$/, '')}. Retry starts the copy again.`, word: 'Stopped', tone: 'error', action: 'retry-copy' };
  else copy = { title: 'First copy', line: 'Starts with the next batch.', word: 'Waiting', tone: 'muted' };
  return { steps: [saved, restart, witnesses], copy, ready: readBack && !!s?.held && keysIn, undo: undoStep(f, v, target) };
}

/**
 * Undo setup, while no witness was set up (a witness set up keeps a record of this Walnut, which an undo would leave
 * behind) and this Walnut does not lead on them. Not in the reviewed design (docs/reference/leader-switch-hosts.md, Setup).
 */
export function undoStep(f: LeaderHostsFacts, v: SetupView, target: string): StepWords | null {
  const rec = v.record;
  if (!f.canAct || !rec || rec.initRunning || (rec.init?.results ?? []).some((r) => r.ok) || f.here?.permit?.state === 'leading') return null;
  return {
    title: 'Undo setup',
    line: `Takes the standby and witness settings out again, as before the save${v.permitLoaded ? ', and restarts Walnut' : ''}. What the first copy sent stays on ${target}. Offered until a witness is set up.`,
    word: '', tone: 'muted', action: 'undo',
  };
}

/** The setup row in a host's Details (This host): what it says, and whether its button opens a setup. */
export function standbyEntry(f: LeaderHostsFacts, alias: string, n: Names): { help: string; button: 'Set up...' | 'Show setup' | null } | null {
  if (!f.on || !f.canAct || !f.here?.leads) return null;
  const name = n.host(alias);
  const rec = f.setup?.record;
  // Only the config's standby says where the copy is kept: a setup record outlives a stop of the copy.
  const keeps = f.standby?.host ?? null;
  if (keeps === alias) return { help: rec ? `Kept here: set up from this page ${clock(rec.savedAt)}.` : 'Kept here.', button: rec ? 'Show setup' : null };
  if (keeps) return { help: `Not kept here: your Walnut keeps its standby copy on ${n.host(keeps)}.`, button: null };
  if (f.standby) return { help: `Not kept here: your Walnut keeps its standby copy in a folder on ${n.localWords}.`, button: null };
  const place = f.setup?.places?.find((p) => p.kind === 'host' && p.host === alias);
  if (!place) return null;
  if (place.why) return { help: `Not kept here. ${sentence(place.why)}`, button: null };
  return { help: `Not kept here. With a copy, ${name} can take over as your main Walnut.`, button: 'Set up...' };
}
