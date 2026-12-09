/**
 * A flagged feature is delivered when its switch is on in the user's live config and they can see
 * it, never when it is only built. 2026-12-07, the CEO: a task told him "the phone plugin apps are
 * live, under Settings, Apps" while `phone_plugin_apps` was off in his config, so his phone showed
 * no such row; nobody knew until a screen recording a day later.
 *
 * The check the server can make on its own: a session's close or answer whose `result` names an
 * experiment that is off in this server's config, with no word about it in `not_done`. It never
 * judges free text or evidence (a question about a flag is no claim), a person's own call, or a
 * throwaway test server. The honest way through is the one the team already has: name the flag in `not_done`
 * ("<id> is off in the user's config"), which shows the reply as Partial; or turn the switch on
 * when the user asked for the feature (his own Walnut), look at it, and report again.
 */
import { EXPERIMENTAL_FEATURES, experimentalEnabled, type ExperimentalFeatureId, type ExperimentalFlags } from './experimental.js';

const WORD = /[A-Za-z0-9_]/;

/**
 * Whether `text` names `id` as the flag, not as a word or part of a path or another name: an id
 * with no underscore (`topics`) is an ordinary word and counts only in backticks; one with an
 * underscore counts as a whole token that is no part of a path (`src/web/routes/topics-v1.ts`).
 */
const tokenAt = (text: string, id: string): boolean => {
  const plainWord = !id.includes('_');
  for (let at = text.indexOf(id); at >= 0; at = text.indexOf(id, at + 1)) {
    const before = at === 0 ? '' : text[at - 1];
    const after = text[at + id.length] ?? '';
    const after2 = text[at + id.length + 1] ?? '';
    if (WORD.test(before) || /[/-]/.test(before) || WORD.test(after) || after === '-') continue;
    if ((after === '.' || after === '/') && WORD.test(after2)) continue;
    if (plainWord && !(before === '`' && after === '`')) continue;
    return true;
  }
  return false;
};

/** The registered experiments the text names by id. */
export function namedExperiments(text: string): ExperimentalFeatureId[] {
  return EXPERIMENTAL_FEATURES.filter((f) => tokenAt(text, f.id)).map((f) => f.id);
}

export interface FlagClaimFields { result?: string; evidence?: readonly string[]; not_done?: readonly string[] }

/**
 * The experiments a result names that its not_done says nothing about, whatever the config holds.
 * Only `result` is judged: evidence is paths and links, where an id is a name of something else.
 */
export function claimNamesFlags(fields: FlagClaimFields | null | undefined): ExperimentalFeatureId[] {
  if (!fields?.result?.trim()) return [];
  const told = (fields.not_done ?? []).join('\n');
  return namedExperiments(fields.result).filter((id) => !tokenAt(told, id));
}

/** The experiments the result names that are off in `flags` and that `not_done` says nothing about. */
export function claimedButOff(fields: FlagClaimFields | null | undefined, flags: ExperimentalFlags | undefined): ExperimentalFeatureId[] {
  return claimNamesFlags(fields).filter((id) => !experimentalEnabled(flags, id));
}


export function flagClaimMessage(ids: readonly string[]): string {
  const list = ids.join(', ');
  return `${list} ${ids.length > 1 ? 'are' : 'is'} off in the user's live config (GET /api/config experimentalEffective), so what it changes is not there for them to see. `
    + `A feature behind a flag is delivered only when the flag is on and they can see it. Either turn it on when the user asked for the feature (their own Walnut: PUT /api/config {"experimental":{"<id>":true}}), look at it, and report again, `
    + `or say so in not_done ("${ids[0]} is off in the user's config") and the reply reads as Partial.`;
}

/**
 * Whether a session's result may go out. Skips a person's own write (no session), a throwaway
 * server (an ephemeral child, a test run), and a server whose config cannot be read.
 */
export async function admitFlagClaim(
  fields: FlagClaimFields | null | undefined, opts: { bySession: boolean },
): Promise<{ ok: true } | { ok: false; flags: ExperimentalFeatureId[]; message: string }> {
  if (!opts.bySession || !fields?.result) return { ok: true };
  try {
    const [{ IS_EPHEMERAL }, { ambientTestRun }] = await Promise.all([import('../constants.js'), import('./test-run.js')]);
    if (IS_EPHEMERAL || ambientTestRun()) return { ok: true };
    const { getConfig } = await import('./config-manager.js');
    const flags = claimedButOff(fields, (await getConfig()).experimental);
    return flags.length ? { ok: false, flags, message: flagClaimMessage(flags) } : { ok: true };
  } catch {
    return { ok: true };
  }
}
