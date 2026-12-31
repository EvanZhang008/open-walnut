/**
 * The texts the sync exit's rule left alone, remembered over a restart (sync-exit-mask.ts).
 *
 * The first sync poll after a start hands a plugin every task, and the rule's regexes over every note, summary and
 * log took about 2 s of the loop at each start, in the minute the hosts reconnect, though nearly every text is the
 * same as before it. Kept is the key of each text the rule changed nothing in (its length and a hash), never a
 * text and never a masked copy: a text with a credential runs the rule again.
 *
 * The keys hold for one rule: the file carries the identity of the rule that judged them (credentialRuleIdentity),
 * and another rule, another runtime or a file that cannot be read starts from nothing. Losing the file costs one
 * slow poll, so nothing here ever fails a sync.
 */
import { createHash } from 'node:crypto';
import path from 'node:path';
import { WALNUT_HOME } from '../../constants.js';
import { log } from '../../logging/index.js';
import { readJsonFile, writeJsonFile } from '../../utils/fs.js';
import { credentialRuleIdentity } from '../credential-text.js';

const keptFile = (): string => path.join(WALNUT_HOME, 'cache', 'sync-exit-clean.json');

/** `<length>:<hash>` as sync-exit-mask.ts makes it; anything else in the file is no key. */
const KEY_RE = /^\d{1,10}:[A-Za-z0-9+/=-]{6,40}$/;

/**
 * What the keys hold for: the credential rule, the exit's own step around it (`exitRule`, its function's text) and
 * the runtime, whose hash and pattern engine made the answer. A step the exit takes that is not in here would keep
 * a text judged clean before a fix of that step going out as it was.
 */
export function cleanHeldFor(exitRule: string): string {
  const runtime = `bun ${process.versions.bun ?? 'none'} ${(globalThis as { Bun?: { revision?: string } }).Bun?.revision ?? ''} node ${process.version}`;
  return `${credentialRuleIdentity()} ${createHash('sha256').update(`${exitRule}\u0000${runtime}`).digest('hex').slice(0, 16)}`;
}

/** The keys an earlier run kept for the rule this process runs, oldest first. */
export async function readCleanKeys(exitRule: string): Promise<string[]> {
  try {
    const ruleId = cleanHeldFor(exitRule);
    const kept = await readJsonFile<{ rule?: unknown; clean?: unknown }>(keptFile(), {});
    if (!kept || kept.rule !== ruleId || typeof kept.clean !== 'string') return [];
    return kept.clean.split(' ').filter((key) => KEY_RE.test(key));
  } catch (err) {
    log.task.warn('sync exit: the kept list of clean texts could not be read, the rule runs over each once', { error: String(err) });
    return [];
  }
}

/** True when the list was written. */
export async function writeCleanKeys(exitRule: string, keys: readonly string[]): Promise<boolean> {
  try {
    await writeJsonFile(keptFile(), { rule: cleanHeldFor(exitRule), clean: keys.join(' ') });
    return true;
  } catch (err) {
    log.task.warn('sync exit: the list of clean texts was not kept, the next start runs the rule over each once', { error: String(err) });
    return false;
  }
}
