/**
 * What a leader switch moves, keeps on its host and leaves to confirm, in the page's words (the design's sections 4
 * and 7), from the server's facts (core/leader/switch/switch-plan.ts): the four rows of the confirm before a start,
 * and after a switch the line under Hosts ("Switched") and the four rows under the main Walnut's row. Pure: every
 * name comes in `Names`.
 */
import type { LeaderHostsFacts, PluginPlan, ReadinessCheck, SwitchedFacts } from '@/api/leader-hosts';
import type { NoticeTone } from '@/components/common/NoticeCard';
import { cap, clock, listWords, sentence, type Names } from './leader-hosts-model';
import { downWords } from './switch-model';

export interface PlanRow { key: 'moves' | 'stays' | 'confirm' | 'attention'; label: string; text: string; word?: { text: string; tone: NoticeTone } }

/** "the Mail plugin", "the Mail and Calendar plugins". */
function plugins(list: readonly PluginPlan[]): string {
  return `the ${listWords(list.map((p) => p.name))} plugin${list.length > 1 ? 's' : ''}`;
}

/** Each host with the plugins that run there: "the Browser plugin, which runs on home-pc". */
function stayingPlugins(list: readonly PluginPlan[], n: Names): string[] {
  const byHost = new Map<string, PluginPlan[]>();
  for (const p of list) if (p.host) byHost.set(p.host, [...(byHost.get(p.host) ?? []), p]);
  return [...byHost].map(([host, ps]) => `${plugins(ps)}, which ${ps.length > 1 ? 'run' : 'runs'} on ${n.host(host)}`);
}

/** A plugin that is on but not running here: "The IMAP Mail plugin is not running on this Mac: <why>." */
function downPlugins(list: readonly PluginPlan[], where: string): string[] {
  return list.filter((p) => p.group === 'attention').map((p) => `The ${p.name} plugin is not running on ${where}: ${(p.why ?? 'not known why').trim().replace(/[.]+$/, '')}.`)
}

function sessionsCount(k: number): string {
  return `${k} session${k === 1 ? '' : 's'}`;
}

/**
 * The confirm's four rows for a switch to `target` (the host row's name), from the plan of the same check (an older
 * server, or a plan of another check: the plugins are left out and the rows say only what the check found).
 */
export function confirmPlanRows(f: LeaderHostsFacts, check: ReadinessCheck, target: string, n: Names): PlanRow[] {
  const plan = f.switchPlan && f.switchPlan.checkId === check.id ? f.switchPlan : null;
  const ps = plan?.plugins ?? [];
  const facts = check.rows.find((r) => r.key === 'sessions')?.facts;
  const moving = ps.filter((p) => p.group === 'moves');
  const home = facts?.moves ? ` (${sessionsCount(facts.moves)} in the data folder)` : '';
  const rows: PlanRow[] = [{
    key: 'moves', label: 'Moves',
    text: `The CEO and your routines${home}${moving.length ? `; ${plugins(moving)}, which ${moving.length > 1 ? 'run' : 'runs'} here` : ''}. Leads and VPs follow one at a time.`,
  }];
  const stays = [
    ...(plan?.sessions.hosts.length ? [`Sessions on ${listWords(plan.sessions.hosts.map(n.host))}`] : []),
    ...(plan?.sessions.here ? [`${sessionsCount(plan.sessions.here)} of other tasks on ${n.localWords}`] : []),
    ...stayingPlugins(ps.filter((p) => p.group === 'stays'), n),
  ];
  if (stays.length) rows.push({ key: 'stays', label: 'Stays on its host', text: sentence(stays.join('; ')) });
  const confirm = ps.filter((p) => p.group === 'confirm').map((p) => (p.host === null
    ? `The ${p.name} plugin: Automatic would place it on ${n.localWords} after the switch. Where it runs shows once ${n.localWords} reports it.`
    : `The ${p.name} plugin: placed on ${n.host(p.host)}, it runs on ${target} until ${n.host(p.host)} reports it.`));
  if (confirm.length) rows.push({ key: 'confirm', label: 'To confirm', text: confirm.join(' ') });
  const ends = (facts?.ends ?? []).map((e) => `${e.title} ends: ${e.why.trim().replace(/[.]+$/, '')}.`);
  rows.push({ key: 'attention', label: 'Needs attention', text: [...ends, ...downPlugins(ps, n.localWords), `An agent that cannot move keeps working on ${n.localWords}.`].join(' ') });
  return rows;
}

/** The old machine as the result names it: its host row here, else its machine id. */
const fromName = (s: SwitchedFacts, n: Names) => (s.fromHost ? n.host(s.fromHost) : s.from);

/** The line under Hosts after a switch, while it is shown (until closed, or a day). */
export function switchedLine(s: SwitchedFacts, n: Names): { word: string; tone: NoticeTone; text: string } {
  const down = s.downtimeMs !== null ? ` Walnut was down ${downWords(s.downtimeMs / 1000)}.` : '';
  return { word: 'Switched', tone: 'ok', text: `Your main Walnut runs on ${n.localWords} since ${clock(Date.parse(s.ledAt))}.${down}` };
}

export function switchedTitle(s: SwitchedFacts, n: Names): string {
  return `Switched to ${n.localWords} at ${clock(Date.parse(s.ledAt))}`;
}

/** The result's four rows (the design's section 7): moved, stayed on its host, to confirm, needs attention. */
export function switchedRows(s: SwitchedFacts, n: Names): PlanRow[] {
  const from = fromName(s, n);
  const moving = s.plugins.filter((p) => p.group === 'moves');
  const a = s.agents;
  const agents = !a || a.of === 0 ? 'No lead or VP had to move.'
    : `Leads and VPs: ${a.moved} of ${a.of} moved${a.waiting ? `, ${a.waiting} still moving` : ''}.`;
  const home = s.sessions.moved ? ` (${sessionsCount(s.sessions.moved)} in the data folder)` : '';
  const rows: PlanRow[] = [{
    key: 'moves', label: 'Moved',
    text: `The CEO and your routines${home}${moving.length ? `; ${plugins(moving)} ${moving.length > 1 ? 'run' : 'runs'} here now` : ''}. ${agents}`,
    word: a?.waiting ? { text: 'Moving', tone: 'live' } : { text: 'Done', tone: 'ok' },
  }];
  const stays = [
    ...(s.sessions.hosts.length ? [`Sessions on ${listWords(s.sessions.hosts.map(n.host))}`] : []),
    ...stayingPlugins(s.plugins.filter((p) => p.group === 'stays'), n),
  ];
  if (stays.length) rows.push({ key: 'stays', label: 'Stayed on its host', text: sentence(stays.join('; ')) });
  const confirm = s.plugins.filter((p) => p.group === 'confirm' && p.host);
  if (confirm.length) {
    rows.push({
      key: 'confirm', label: 'To confirm', word: { text: 'Runs here', tone: 'muted' },
      text: confirm.map((p) => `The ${p.name} plugin is placed on ${n.host(p.host!)}${p.automatic ? ' by Automatic' : ''}; it runs here until ${n.host(p.host!)} reports it running.`).join(' '),
    });
  }
  const items = [
    ...s.sessions.ended.map((e) => `${e.title} ended: ${e.why.trim().replace(/[.]+$/, '')}; its transcript stays on ${from}.`),
    ...(a?.stayed ?? []).map((x) => `${x.title} stayed on ${from}: ${x.why.trim().replace(/[.]+$/, '')}.`),
    ...downPlugins(s.plugins, n.localWords),
    ...(s.copyBack && s.copyBack.state === 'waits'
      ? [s.copyBack.unreachable ? `Copying back starts when ${s.copyBack.host ? n.host(s.copyBack.host) : from} reconnects.` : `The first copy back to ${s.copyBack.host ? n.host(s.copyBack.host) : from} has not landed yet.`]
      : []),
  ];
  if (items.length) rows.push({ key: 'attention', label: 'Needs attention', text: items.join(' '), word: { text: `${items.length} item${items.length > 1 ? 's' : ''}`, tone: 'warn' } });
  return rows;
}

/** Whether the page shows the result: it is there and not closed. */
export const switchedShown = (f: LeaderHostsFacts, closed: string | null): f is LeaderHostsFacts & { switched: SwitchedFacts } => !!f.switched && f.switched.id !== closed;

export interface SwitchConfirm { title: string; rows: Array<{ key: string; label: string; text: string }>; confirmLabel: string }

/**
 * The confirm before a start (the design's section 4): the downtime as the rehearsals measured it between two machines
 * (docs/reference/leader-switch.md, Downtime: small homes 7.1 to 28.9 s, 20 GB 18.6 to 42.0 s), what moves, stays on
 * its host, is to confirm and needs attention, this machine afterwards, what moving back later takes, and when a
 * cancel still rolls it back.
 */
export function switchConfirm(f: LeaderHostsFacts, check: ReadinessCheck, target: string, n: Names): SwitchConfirm {
  return {
    title: `Switch your main Walnut to ${target}?`,
    rows: [
      { key: 'down', label: 'Walnut stops', text: `Walnut stops on ${n.localWords} and starts on ${target} from its copy. In rehearsals between two machines it was down 7 to 29 s with a small Walnut, 19 to 42 s with 20 GB.` },
      ...confirmPlanRows(f, check, target, n),
      { key: 'after', label: `${cap(n.localWords)} afterwards`, text: `This window shows ${target}'s Walnut. Copying back starts when ${n.localWords} reconnects; it leads nothing.` },
      { key: 'back', label: 'Switching back', text: `Moving back to ${n.localWords} later waits for a whole copy back here, verified, and a new readiness check.` },
      { key: 'cancel', label: 'Request cancellation', text: 'Offered until Walnut stops here and rolls it back; one that comes as it stops can be too late, and this page then says Not cancelled.' },
    ],
    confirmLabel: `Switch to ${target}`,
  };
}
