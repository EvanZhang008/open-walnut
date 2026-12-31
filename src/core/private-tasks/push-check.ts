/**
 * The check on every push of new text to an outside service, in two steps (a keyword filter, then
 * a model check): before a title, description, note, summary or conversation log of a synced task
 * leaves Walnut, it is matched against the user's private words and the fast model reads what is
 * about to be posted. sync-guard.ts calls it for every plugin method that carries text, so every push
 * path, today's and a future one, goes through it.
 *
 *   - Only new text is judged: each task keeps, per field, the hash of the last text that may go
 *     out (`approvals`, on disk, so a restart does not judge every task again): text the model
 *     judged work, text the user sent out themself, and text already outside (pulled from the
 *     service, or synced before this check existed, recorded once at the first start). A task
 *     released at birth was judged on the very text its first push carries.
 *   - A private word the user accepted for a task (they answered "Sync" on its letter) is not
 *     held against that task again.
 *   - The model judging the text private, or not answering, stops the push: the task turns local
 *     in its project (edit-stop.ts), with all of its content, and the user and Main are told.
 *   - No model to ask (the user turned the check off, or no model provider is set up): only the
 *     words are checked.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { WALNUT_HOME } from '../../constants.js';
import { log } from '../../logging/index.js';
import { TASK_TEXT_FIELDS, type Task, type TaskTextField } from '../types.js';
import { compilePrivateWords, ruleMatches } from './private-words.js';
import { judgeTaskPrivacy, type PrivacyVerdict } from './privacy-judge.js';

/** The text fields a push carries, as they will be after it. */
export interface PushText {
  title: string;
  description?: string;
  note?: string;
  summary?: string;
}

type TextField = TaskTextField;
const TEXT_FIELDS = TASK_TEXT_FIELDS;

interface Approval {
  /** Per field, the hash of the last text that may go out: judged work, sent by the user, or
   *  already outside (pulled from the service, or synced before this check existed). */
  fields?: Partial<Record<TextField, string>>;
  /** Hash of the last conversation log approved. */
  logKey?: string;
  by: 'user' | 'model' | 'outside';
  at: string;
  /** Private words the user accepted for this task. */
  words?: string[];
  /** The plugin the approval holds for. Text that may go to one service may not go to another
   *  (the task moved to a project that syncs elsewhere): an approval for another one is none.
   *  Unset on approvals an older Walnut wrote, which hold for whichever service. */
  target?: string;
}

interface ApprovalFile {
  /** When the tasks already synced at the first start with this check were recorded as outside. */
  seededAt?: string;
  tasks: Record<string, Approval>;
}

const FILE = () => path.join(WALNUT_HOME, 'private-tasks', 'approved.json');
const MAX_ENTRIES = 20_000;

let approvals: Map<string, Approval> | null = null;
let seededAt: string | undefined;
let loading: Promise<Map<string, Approval>> | null = null;
let saveTimer: NodeJS.Timeout | null = null;
let saving: Promise<void> = Promise.resolve();

async function store(): Promise<Map<string, Approval>> {
  if (approvals) return approvals;
  loading ??= (async () => {
    const map = new Map<string, Approval>();
    try {
      const raw = JSON.parse(await fs.readFile(FILE(), 'utf8')) as ApprovalFile;
      if (typeof raw?.seededAt === 'string') seededAt = raw.seededAt;
      for (const [id, a] of Object.entries(raw?.tasks ?? {})) if (a && typeof a === 'object') map.set(id, a);
    } catch { /* none yet, or unreadable: judged again */ }
    approvals = map;
    return map;
  })();
  return loading;
}

function scheduleSave(): void {
  if (saveTimer) return;
  saveTimer = setTimeout(() => { saveTimer = null; saving = saving.then(writeNow); }, 500);
  saveTimer.unref?.();
}

async function writeNow(): Promise<void> {
  const map = approvals;
  if (!map) return;
  while (map.size > MAX_ENTRIES) map.delete(map.keys().next().value as string);
  try {
    await fs.mkdir(path.dirname(FILE()), { recursive: true });
    const tmp = `${FILE()}.${process.pid}.tmp`;
    const file: ApprovalFile = { ...(seededAt ? { seededAt } : {}), tasks: Object.fromEntries(map) };
    await fs.writeFile(tmp, JSON.stringify(file), 'utf8');
    await fs.rename(tmp, FILE());
  } catch (err) {
    log.task.warn('private tasks: approvals not saved', { error: err instanceof Error ? err.message : String(err) });
  }
}

/** Write pending approvals now (tests, shutdown). */
export async function flushApprovals(): Promise<void> {
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; saving = saving.then(writeNow); }
  await saving;
}

/** Tests: forget what is in memory (the file is read again). */
export function resetApprovalsForTest(opts: { seeded?: boolean } = {}): void {
  approvals = null;
  unanswered.clear();
  seeding = null;
  seededAt = opts.seeded === false ? undefined : 'test';
  loading = null;
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
}

const hash = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 32);
const fieldHashes = (t: Partial<PushText>): Partial<Record<TextField, string>> => {
  const out: Partial<Record<TextField, string>> = {};
  for (const f of TEXT_FIELDS) if (typeof t[f] === 'string') out[f] = hash(t[f]!);
  return out;
};

/** The task's approval when it holds for `target` (or `target` is not known). */
function approvalFor(map: Map<string, Approval>, taskId: string, target?: string): Approval | undefined {
  const a = map.get(taskId);
  return a && target && a.target && a.target !== target ? undefined : a;
}

function record(map: Map<string, Approval>, taskId: string, patch: Partial<Approval> & Pick<Approval, 'by'>): void {
  const prev = approvalFor(map, taskId, patch.target);
  map.delete(taskId); // re-insert: the newest are kept when the file is trimmed
  map.set(taskId, {
    ...prev,
    ...patch,
    fields: { ...prev?.fields, ...patch.fields },
    at: new Date().toISOString(),
    ...(prev?.words?.length || patch.words?.length ? { words: [...new Set([...(prev?.words ?? []), ...(patch.words ?? [])])] } : {}),
  });
  scheduleSave();
}

/**
 * Record that a task's text may go out: `model` after a work verdict on exactly this text,
 * `user` when the user sent it (their letter answer, the task menu), which also accepts every
 * private word the text matches now. Never throws.
 */
export async function approveTaskText(task: Pick<Task, 'id' | 'conversation_log'> & Partial<PushText>, by: 'user' | 'model', words?: readonly string[], target?: string): Promise<void> {
  try {
    // The whole task went out on the user's word, its conversation log too; the model judged no log here.
    const log = by === 'user' ? task.conversation_log?.trim() && task.conversation_log : undefined;
    const accepted = by === 'user' ? acceptedEntries(words, [task.title, task.description, task.note, task.summary, log || undefined]) : [];
    record(await store(), task.id, { by, fields: fieldHashes({ title: task.title ?? '', description: task.description ?? '', note: task.note ?? '', summary: task.summary ?? '' }), words: accepted, ...(log ? { logKey: hash(log) } : {}), ...(target ? { target } : {}) });
  } catch (err) {
    log.task.warn('private tasks: approval not recorded', { taskId: task.id, error: err instanceof Error ? err.message : String(err) });
  }
}

/** Text that is outside already (a pull wrote it from the service): pushing it back sends
 *  nothing new, so it is not judged. Only the fields given. Never throws. */
export async function approveOutsideText(taskId: string, fields: Partial<PushText>, target?: string): Promise<void> {
  try {
    const hashes = fieldHashes(fields);
    if (Object.keys(hashes).length) record(await store(), taskId, { by: 'outside', fields: hashes, ...(target ? { target } : {}) });
  } catch (err) {
    log.task.warn('private tasks: approval not recorded', { taskId, error: err instanceof Error ? err.message : String(err) });
  }
}

/** The parts of a task a plugin may send whole with any call: its text fields and conversation log. */
const SENT_PARTS = [...TEXT_FIELDS, 'conversation_log'] as const;
type SentPart = typeof SENT_PARTS[number];
type SentHashes = Partial<Record<SentPart, string>>;

/** What Walnut's record says is out at `target` already. */
const outsideByRecord = (a: Approval | undefined): SentHashes => ({ ...a?.fields, ...(a?.logKey ? { conversation_log: a.logKey } : {}) });

/**
 * The hash of each part of `task` its copy at `target` holds as the task stops syncing (SyncHold
 * `outside.said`). `stopped`: a push was refused, so only what the record says went out counts.
 * `judged`: every push there is judged, so a part that differs from its record waits, unsent; with no
 * such check a push leaves no record, and the copy has what the task says.
 */
export async function textHeldOutside(
  task: Pick<Task, 'id' | 'conversation_log'> & Partial<PushText>, target: string, how: { stopped: boolean; judged: boolean },
): Promise<SentHashes> {
  const recorded = outsideByRecord(approvalFor(await store(), task.id, target));
  const held: SentHashes = {};
  for (const part of SENT_PARTS) {
    if (!task[part]) continue;
    const now = hash(task[part]!);
    if (recorded[part] === now || (!how.stopped && !(how.judged && recorded[part] !== undefined))) held[part] = now;
  }
  return held;
}

/** The parts of a task kept local that its outside copy never held (`said`; an older Walnut's hold has
 *  none: the record then, and nothing on record counts as never held). */
export async function textNotOutside(task: Pick<Task, 'id' | 'conversation_log'> & Partial<PushText>, target: string, said: SentHashes | undefined): Promise<SentPart[]> {
  const held = said ?? outsideByRecord(approvalFor(await store(), task.id, target));
  return SENT_PARTS.filter((part) => !!task[part] && held[part] !== hash(task[part]!));
}

/** When this process started: a task last changed before it had its text pushed by the Walnut
 *  that ran then. */
const PROCESS_STARTED_AT = Date.now() - Math.round(process.uptime() * 1000);

let seeding: Promise<number> | null = null;

/**
 * Once, at the first push with this check: every task already synced and not changed since this
 * process started has its text outside (the Walnut before pushed it), so it is recorded as such;
 * only text changed after that is judged. Returns how many it recorded.
 */
export async function seedOutsideBaseline(
  tasks?: ReadonlyArray<Pick<Task, 'id' | 'source' | 'updated_at'> & Partial<PushText>>,
): Promise<number> {
  await store();
  if (seededAt) return 0;
  seeding ??= (async () => {
    const list = tasks ?? await (await import('../task-manager.js')).listTasks();
    const n = seedFrom(list);
    log.task.info('private tasks: recorded the text of tasks already synced', { count: n });
    return n;
  })().finally(() => { seeding = null; });
  return seeding;
}

function seedFrom(tasks: ReadonlyArray<Pick<Task, 'id' | 'source' | 'updated_at'> & Partial<PushText>>): number {
  const map = approvals!;
  if (seededAt) return 0;
  let n = 0;
  for (const t of tasks) {
    if (!t.source || t.source === 'local' || map.has(t.id)) continue;
    const at = Date.parse(t.updated_at ?? '');
    if (Number.isFinite(at) && at >= PROCESS_STARTED_AT) continue;
    record(map, t.id, { by: 'outside', target: t.source, fields: fieldHashes({ title: t.title ?? '', description: t.description ?? '', note: t.note ?? '', summary: t.summary ?? '' }) });
    n++;
  }
  seededAt = new Date().toISOString();
  scheduleSave();
  return n;
}

function acceptedEntries(words: readonly string[] | undefined, texts: ReadonlyArray<string | undefined>): string[] {
  const out: string[] = [];
  for (const rule of compilePrivateWords(words)) {
    if (texts.some((t) => t && ruleMatches(rule, t))) out.push(rule.entry);
  }
  return out;
}

/** The private words the user accepted for this task (for `target`, when given). */
export async function acceptedWords(taskId: string, target?: string): Promise<readonly string[]> {
  return approvalFor(await store(), taskId, target)?.words ?? [];
}

/** A neutralized copy's text (task-manager neutralTitle, and the emptied fields): nothing of the
 *  task, so nothing to judge. */
export function isNeutralText(text: string): boolean {
  return !text.trim() || /^\[Moved\] \(title removed\) \[open-walnut:[^\]]+\]$/.test(text);
}

export type PushVerdict = { ok: true } | { ok: false; state: 'private' | 'unjudged'; reason: string; misses?: number };

const judging = new Map<string, Promise<PushVerdict>>();
/** Checks in a row with no answer, per task and kind of text. Kept while the task goes out again
 *  (its other text can pass while this one never gets an answer), so the wait before the next check
 *  keeps growing (hold-tending.ts) and the task does not go in and out every few minutes. */
const unanswered = new Map<string, number>();
/** One retry of a model that did not answer, before the push is stopped. */
const MODEL_TRIES = 2;

/**
 * Judge the text a push carries, when any of it is new: a field whose text differs from the one
 * approved for the task (empty text is never new). `log` is a conversation log push (judged on its
 * own). The same text pushed twice at once is judged once.
 */
export async function checkPushText(
  task: Pick<Task, 'id' | 'project'>, text: PushText, opts: { service?: string; target?: string; log?: string; rule?: string } = {},
): Promise<PushVerdict> {
  const map = await store();
  if (!seededAt) await seedOutsideBaseline();
  const prev = approvalFor(map, task.id, opts.target);
  const isLog = opts.log !== undefined;
  const hashes = fieldHashes(text);
  const changed = isLog
    ? prev?.logKey !== hash(opts.log!)
    : TEXT_FIELDS.some((f) => (text[f] ?? '').trim() && prev?.fields?.[f] !== hashes[f]);
  if (!changed) return { ok: true };
  const key = isLog ? `log:${hash(opts.log!)}` : JSON.stringify(hashes);
  const flight = `${task.id}:${opts.target ?? ''}:${hash(opts.rule ?? '')}:${key}`;
  const running = judging.get(flight);
  if (running) return running;
  const work = (async (): Promise<PushVerdict> => {
    let verdict: PrivacyVerdict | null = null;
    let failure = '';
    for (let attempt = 1; attempt <= MODEL_TRIES && !verdict; attempt++) {
      try {
        verdict = await judgeTaskPrivacy(isLog
          ? { title: text.title, description: opts.log!, project: task.project, service: opts.service, rule: opts.rule }
          : { ...text, project: task.project, service: opts.service, rule: opts.rule });
      } catch (err) {
        failure = err instanceof Error ? err.message : String(err);
      }
    }
    const missKey = `${task.id}:${isLog ? 'log' : 'text'}`;
    if (!verdict) {
      const misses = (unanswered.get(missKey) ?? 0) + 1;
      unanswered.set(missKey, misses);
      log.task.warn('private tasks: the check on a push could not answer, the push was stopped', { taskId: task.id, error: failure, misses });
      return { ok: false, state: 'unjudged', reason: `Walnut could not check whether the change is private and will check again (${failure.slice(0, 160)})`, misses };
    }
    unanswered.delete(missKey);
    if (verdict.private) {
      log.task.info('private tasks: a push was judged private and stopped', { taskId: task.id, reason: verdict.reason });
      return { ok: false, state: 'private', reason: `It did not pass the AI rule: ${verdict.reason}` };
    }
    const target = opts.target ? { target: opts.target } : {};
    record(map, task.id, isLog ? { by: 'model', logKey: hash(opts.log!), ...target } : { by: 'model', fields: hashes, ...target });
    return { ok: true };
  })().finally(() => judging.delete(flight));
  judging.set(flight, work);
  return work;
}

/** Wait for every running push check (tests). */
export async function settlePushChecks(): Promise<void> {
  while (judging.size) await Promise.allSettled([...judging.values()]);
}
