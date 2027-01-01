/**
 * The Transfer dialog's rules, kept apart from its markup: what each choice
 * means, which pairs are blocked, when nothing would change, and the request
 * body the choices make.
 */
import { LOCAL_HOST, type TransferBody, type TransferMode, type TransferOptions, type TransferSource } from '@/api/transfer';
import { localHostLabel } from '@/utils/host-display-label';

export type DirChoice = 'auto' | 'same' | 'custom';

export interface TransferForm {
  engine: string;
  host: string;
  /** null = follow the host: "Let Walnut choose" on a new host, else "Same directory". */
  dir: DirChoice | null;
  customPath: string;
  /** null = the person picked no way: the server's default, shown as picked (effectiveMode). */
  mode: TransferMode | null;
  /** The new session's model; undefined = the engine's default. */
  model?: string;
  /** Claude Code reasoning effort; undefined = the CLI's default. */
  effort?: string;
  /** Permission mode the new session starts in; undefined = the launch default. */
  permissionMode?: string;
  message: string;
}

const KIND_LABELS: Record<string, string> = {
  laptop: 'Laptop',
  'public-cloud-vm': 'Cloud VM (public)',
  'private-cloud-vm': 'Cloud VM (private)',
  'dev-box': 'Dev box',
  unknown: 'Unknown',
};

export const HOST_KIND_OPTIONS = Object.entries(KIND_LABELS).map(([value, label]) => ({ value, label }));

export function hostKindLabel(kind: string | undefined | null): string {
  return KIND_LABELS[kind ?? 'unknown'] ?? 'Unknown';
}

/** The host's name: the label the server sent (the cloud box is "Cloud"), else its alias. */
export function hostLabel(host: string, hosts?: readonly { alias: string; label?: string }[]): string {
  if (host === LOCAL_HOST) return localHostLabel();
  return hosts?.find((h) => h.alias === host)?.label ?? host;
}

/** What a new session on `engine` starts with by default: the source's own model
 *  and effort on the same engine, the engine's defaults on another one. */
export function launchDefaults(source: TransferSource, engine: string): Pick<TransferForm, 'model' | 'effort'> {
  if (engine !== source.engine) return { model: undefined, effort: undefined };
  // 'default' is the CLI's own default, which the picker calls Auto.
  const model = source.model && source.model !== 'default' ? source.model : undefined;
  return { model, effort: source.effort ?? undefined };
}

export function initialForm(source: TransferSource): TransferForm {
  return {
    engine: source.engine, host: source.host, dir: null, customPath: '', mode: null,
    ...launchDefaults(source, source.engine),
    permissionMode: source.permissionMode ?? undefined,
    message: '',
  };
}

/** Another engine: its own model list, so the model (and effort) go back to its defaults. */
export function withEngine(form: TransferForm, source: TransferSource, engine: string): Partial<TransferForm> {
  return engine === form.engine ? {} : { engine, ...launchDefaults(source, engine) };
}

export function effectiveDir(form: TransferForm, source: TransferSource): DirChoice {
  return form.dir ?? (form.host !== source.host ? 'auto' : 'same');
}

/** How the conversation goes as the form stands: the person's pick, else the server's default. */
export function effectiveMode(form: TransferForm, opts: Pick<TransferOptions, 'defaultMode'>): TransferMode {
  return form.mode ?? opts.defaultMode ?? 'carry';
}

/** The server said this host is not connected now (absent on an older server: not known). */
export function hostAway(opts: TransferOptions, host: string): boolean {
  return opts.hosts.find((h) => h.alias === host)?.connected === false;
}

/** Why this engine cannot run on this host, or null. */
export function blockedReason(opts: TransferOptions, engine: string, host: string): string | null {
  return opts.options.find((o) => o.engine === engine && o.host === host)?.blockedReason ?? null;
}

/**
 * Why this host cannot be picked, or null. One the picked engine cannot run on is locked, except when
 * it runs an engine the picked host does not: then host first, engine after is the only order of
 * clicks that reaches the pair, so it opens (and the window says why the pair as it stands cannot go).
 */
export function hostLock(opts: TransferOptions, form: TransferForm, host: string): string | null {
  const why = blockedReason(opts, form.engine, host);
  if (!why || host === form.host || hostAway(opts, host)) return why;
  return opts.engines.some((e) => !blockedReason(opts, e.id, host) && blockedReason(opts, e.id, form.host)) ? null : why;
}

export function engineName(opts: TransferOptions, id: string): string {
  return opts.engines.find((e) => e.id === id)?.displayName ?? id;
}

/** Why the Transfer button is off, or null when it can go. */
export function submitBlocker(opts: TransferOptions, form: TransferForm): string | null {
  const source = opts.source;
  if (!source) return 'This task has no conversation to move.';
  const blocked = blockedReason(opts, form.engine, form.host);
  if (blocked) return `${blocked}. ${hostAway(opts, form.host) ? 'Pick another host.' : 'Pick another engine or host.'}`;
  const dir = effectiveDir(form, source);
  const custom = form.customPath.trim();
  if (dir === 'custom' && !custom) return 'Enter the folder.';
  if (dir === 'custom' && !custom.startsWith('/') && !custom.startsWith('~')) return 'The folder must be a full path, starting with / or ~/.';
  // "Let Walnut choose" on the same host keeps the folder; a trailing slash names the same one (as the server reads it).
  const trimmed = custom.replace(/(.)\/+$/, '$1');
  const sameDir = dir === 'same' || (dir === 'auto' && form.host === source.host) || (dir === 'custom' && trimmed === source.cwd);
  const defaults = launchDefaults(source, form.engine);
  const sameModel = (form.model ?? '') === (defaults.model ?? '');
  const sameEffort = !form.effort || form.effort === defaults.effort;
  const sameMode = !form.permissionMode || form.permissionMode === (source.permissionMode ?? undefined);
  if (form.engine === source.engine && form.host === source.host && sameDir && sameModel && sameEffort && sameMode && form.mode !== 'brief') {
    return 'Nothing would change yet. Pick another engine or host.';
  }
  return null;
}

/** Whether the task goes on in a new session, which ends what the one it has is doing: all but a change of model, effort or mode alone. */
export function startsNewSession(opts: TransferOptions, form: TransferForm): boolean {
  const source = opts.source;
  if (!source) return false;
  const dir = effectiveDir(form, source);
  const otherDir = dir === 'custom' && form.customPath.trim().replace(/(.)\/+$/, '$1') !== source.cwd;
  // As the request says it (buildTransferBody): a way nobody picked is no start from a summary.
  return form.engine !== source.engine || form.host !== source.host || otherDir || form.mode === 'brief';
}

export function buildTransferBody(source: TransferSource, form: TransferForm): TransferBody {
  const dir = effectiveDir(form, source);
  const cwd = dir === 'auto' ? 'auto' : dir === 'custom' ? form.customPath.trim() : source.cwd ?? undefined;
  const message = form.message.trim();
  // Only what differs from the server's own default (launchDefaults is the same rule),
  // so an untouched dialog sends no launch fields at all.
  const defaults = launchDefaults(source, form.engine);
  return {
    engine: form.engine,
    host: form.host,
    ...(cwd ? { cwd } : {}),
    // Left alone, the server's default applies: it takes the conversation whole when no summary could be written.
    ...(form.mode ? { mode: form.mode } : {}),
    // 'default' says "the engine's default", which is not the same as saying nothing
    // when the default would have been the source session's model.
    ...((form.model ?? '') !== (defaults.model ?? '') ? { model: form.model || 'default' } : {}),
    ...(form.effort && form.effort !== defaults.effort ? { effort: form.effort } : {}),
    ...(form.permissionMode && form.permissionMode !== (source.permissionMode ?? undefined) ? { permission_mode: form.permissionMode } : {}),
    ...(message ? { message } : {}),
  };
}

/** What the person picked in a window they closed, for the same session's next window; null when nothing. */
export interface KeptPicks { sessionId: string; patch: Partial<TransferForm> }

/** The picks of `form`. The two texts are not among them: they are kept as drafts (useKeptWords). */
export function picksOf(source: TransferSource, form: TransferForm): KeptPicks | null {
  const start = initialForm(source);
  const changed = (Object.keys(start) as (keyof TransferForm)[])
    .filter((k) => k !== 'message' && k !== 'customPath' && form[k] !== start[k]);
  return changed.length ? { sessionId: source.sessionId, patch: Object.fromEntries(changed.map((k) => [k, form[k]])) } : null;
}

/** A fresh form with the picks a closed window left, when they were made for this session and its host is still listed. */
export function formWithPicks(opts: TransferOptions, source: TransferSource, kept: KeptPicks | null | undefined): TransferForm {
  const start = initialForm(source);
  if (!kept || kept.sessionId !== source.sessionId) return start;
  const host = kept.patch.host;
  return host && !opts.hosts.some((h) => h.alias === host) ? start : { ...start, ...kept.patch };
}

/** The quiet row over model, permissions and folder: what they are now, in a few words. */
export function restLine(opts: TransferOptions, source: TransferSource, form: TransferForm, words: { model: string; permission?: string }): string {
  const defaults = launchDefaults(source, form.engine);
  const sameModel = form.engine === source.engine && (form.model ?? '') === (defaults.model ?? '') && (form.effort ?? '') === (defaults.effort ?? '');
  const samePermission = (form.permissionMode ?? '') === (source.permissionMode ?? '');
  const dir = effectiveDir(form, source);
  const sameDir = dir === 'same' || (dir === 'auto' && form.host === source.host);
  if (sameModel && samePermission && sameDir) return 'as now';
  return [
    sameModel ? 'same model' : form.engine !== source.engine && !form.model && !form.effort ? `${engineName(opts, form.engine)}'s own model` : words.model,
    samePermission ? 'same permissions' : words.permission ?? 'other permissions',
    sameDir ? 'same folder' : dir === 'auto' ? 'a folder Walnut picks' : form.customPath.trim() || 'another folder',
  ].join(', ');
}

/** One short line naming where the work runs now. */
export function sourceLine(opts: TransferOptions): string {
  const s = opts.source;
  if (!s) return '';
  return `Now: ${engineName(opts, s.engine)} on ${hostLabel(s.host, opts.hosts)}`;
}
