/**
 * The shapes GET /api/replicas/status answers (src/web/routes/replicas-status.ts)
 * and the rows Settings shows from them: one per follower and kind whose copy
 * refused, three rounds in a row, a manifest that removes most of its rows
 * (docs/plan/walnut-replica-servers-impl.md, section 4), and one per confirm the
 * user gave that no round has sent yet. A copy whose Walnut is too old for the
 * confirm (it refused one anyway) says it must be updated there first, and
 * offers no confirm. Nothing else: a copy that works says nothing here. Pure:
 * ReplicaRemovalGroup renders it, tests read it.
 */
import { clockTime } from '@/utils/time'
import { localHostLabel, localHostWords } from '@/utils/host-display-label'

export type ReplicaTargetKind = 'companion' | 'host'

export interface ReplicaRefusal {
  error: string;
  at: number;
  /** The rows this Mac has now. */
  entries: number;
  /** Their key set (what the confirm is bound to). */
  keys?: string;
  /** The rows the copy holds, and how many of them it would remove (an older copy says neither). */
  local?: number;
  removing?: number;
}

export interface ReplicaKindStatus {
  kind: string;
  refusals: number;
  needsConfirm: boolean;
  lastRefusal?: ReplicaRefusal;
  confirmArmed?: { entries: number; keys: string; at: number; expiresAt: number };
  /** The copy refused a confirm the user gave (its Walnut is older than the confirm), while it refuses still. */
  confirmRefused?: { entries: number; keys: string; at: number };
}

export interface ReplicaTargetStatus { id: string; kind: ReplicaTargetKind; label: string; kinds: ReplicaKindStatus[] }

export interface ReplicasStatusResponse { ok: boolean; targets: ReplicaTargetStatus[] }

export interface ReplicaRemovalRow {
  /** `<target>/<kind>`: the row's stable id. */
  id: string;
  target: string;
  targetKind: ReplicaTargetKind;
  label: string;
  kind: string;
  state: 'refused' | 'armed' | 'outdated';
  text: string;
  /**
   * What the row says, as a key: the same while the refusal holds still (a new
   * round of it changes only its time). An error under the row is about this.
   */
  about: string;
  /** What the confirm names: the refusal the user read (state `refused` only). */
  confirm?: { target: string; kind: string; entries: number; keys: string };
}

const NOUNS: Record<string, string> = {
  tasks: 'tasks', registry: 'project and folder entries', sessions: 'sessions', requests: 'reply requests',
  boards: 'boards', inbox: 'letters', 'inbox-bodies': 'letter bodies', notes: 'notes', memory: 'memory entries',
  skills: 'skills', attachments: 'attachments', conversations: 'chats', 'conversation-bodies': 'chat messages',
  routines: 'routines', notifications: 'notification cards', personas: 'agents', 'model-catalogs': 'model lists',
  'stt-vocab': 'vocabulary words', devices: 'devices', config: 'settings', prefs: 'layout settings', 'local-tasks': 'local task ids',
  threads: 'threads',
};

/** What a kind's rows are called in a sentence, in the words the person knows them by. */
export function rowNoun(kind: string): string {
  return NOUNS[kind] ?? `${kind.replace(/-/g, ' ')} entries`;
}

function sizeText(kind: string, r: ReplicaRefusal): string {
  const noun = rowNoun(kind);
  return typeof r.local === 'number' && typeof r.removing === 'number'
    ? `${localHostLabel()} has ${r.entries} ${noun} now, and the copy there would drop ${r.removing} of its ${r.local}.`
    : `${localHostLabel()} has ${r.entries} ${noun} now, far fewer than the copy there.`;
}

export function refusedText(kind: string, r: ReplicaRefusal): string {
  return `${sizeText(kind, r)} Walnut kept them there, in case ${localHostWords()} lost them by mistake. If you removed them on purpose, remove them there too.`;
}

export function outdatedText(kind: string, r: ReplicaRefusal): string {
  return `${sizeText(kind, r)} That copy runs an older Walnut that cannot take your confirm: update Walnut there first, then confirm here again.`;
}

export function armedText(kind: string, armed: { entries: number; expiresAt: number }): string {
  return `Confirmed: the next copy keeps only ${localHostWords()}'s ${armed.entries} ${rowNoun(kind)} there. The confirmation lapses if they change first, and at ${clockTime(armed.expiresAt)} at the latest.`;
}

/** The rows to show, for the targets of `only` (all when unset), in the order the status lists them. */
export function replicaRemovalRows(data: ReplicasStatusResponse | null, only?: ReplicaTargetKind): ReplicaRemovalRow[] {
  const out: ReplicaRemovalRow[] = [];
  for (const t of data?.targets ?? []) {
    if (only && t.kind !== only) continue;
    for (const k of t.kinds) {
      const base = { id: `${t.id}/${k.kind}`, target: t.id, targetKind: t.kind, label: t.label, kind: k.kind };
      const r = k.lastRefusal;
      const seen = r ? `${r.entries}/${r.keys ?? ''}/${r.local ?? ''}/${r.removing ?? ''}` : '';
      if (k.confirmArmed) {
        const a = k.confirmArmed;
        out.push({ ...base, state: 'armed', text: armedText(k.kind, a), about: `armed/${a.entries}/${a.keys}/${a.expiresAt}` });
      } else if (k.confirmRefused && r) {
        out.push({ ...base, state: 'outdated', text: outdatedText(k.kind, r), about: `outdated/${seen}` });
      } else if (k.needsConfirm && r?.keys) {
        out.push({ ...base, state: 'refused', text: refusedText(k.kind, r), about: `refused/${seen}`, confirm: { target: t.id, kind: k.kind, entries: r.entries, keys: r.keys } });
      }
    }
  }
  return out;
}
