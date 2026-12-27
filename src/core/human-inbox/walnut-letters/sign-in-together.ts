/**
 * One command that renews several machines at once, as the user set it (config `sign_in_together`):
 * which machines, the command, where to run it, and what to do while it runs. Every sign-in letter and
 * the sign-in card then ask for that one step first, and each machine's own step is the backup
 * (sign-in-words.ts). Nothing set: each machine is asked on its own, as before.
 */
import { isOwnMachineHost, yourMachine } from '../../own-machine.js';
import { credentialHost } from '../../hosts/credential-host.js';
import { ownRowsOf } from '../../hosts/this-machine-row.js';
import type { Config } from '../../types.js';
import { credentialAskContext } from '../credential-ask.js';
import type { LetterLang } from './languages.js';
import { machineLabel, type SignInTogether } from './sign-in-words.js';

const STEPS_MAX = 12;

/** The user's words on one line: a blank line would end a part of the letter. */
const line = (v: unknown, max = Infinity): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const lines = (v: unknown, max?: number): string[] => (Array.isArray(v) ? v.map((x) => line(x, max)).filter(Boolean) : []);

/**
 * The command that renews a machine together with others, by the machine's key (a letter's ask holds the
 * key), or undefined. An entry with no command or no machine counts for nothing. The command is never
 * cut: the user pastes it.
 */
export async function togetherReader(config: Config, lang: LetterLang): Promise<(host: string) => SignInTogether | undefined> {
  const raw: unknown = config.sign_in_together;
  if (!Array.isArray(raw) || !raw.length) return () => undefined;
  const own = ownRowsOf(config);
  const isOwn = (name: string) => isOwnMachineHost(name) || own.includes(name);
  const { names } = await credentialAskContext(config);
  // A machine by its key in Settings or its label there, as the alias the letters ask by: two rows of one machine are one.
  const machineOf = async (name: string): Promise<{ key: string; name: string }> => {
    if (isOwn(name)) return { key: '__local__', name: machineLabel(lang, yourMachine()) };
    const labelled = names.some((n) => n.host === name) ? [] : names.filter((n) => n.names.some((x) => String(x).toLowerCase() === name.toLowerCase()));
    const found = await Promise.all((labelled.length ? labelled.map((n) => n.host) : [name]).map((h) => credentialHost(h, config)));
    // A label two machines share names neither.
    const one = new Set(found.map((f) => f.host)).size === 1 ? found[0]! : { host: name, label: name };
    return { key: one.host, name: machineLabel(lang, one.label) };
  };
  const groups: Array<{ keys: string[]; together: SignInTogether }> = [];
  for (const g of raw as Array<Record<string, unknown> | null>) {
    const run = line(g?.run).replace(/^`+|`+$/g, '').trim();
    const machines = new Map((await Promise.all(lines(g?.machines).map(machineOf))).map((m) => [m.key, m.name]));
    if (!run || !machines.size) continue;
    const note = line(g?.note, 300);
    groups.push({ keys: [...machines.keys()], together: {
      run, on: (await machineOf(line(g?.on) || '__local__')).name, names: [...machines.values()],
      steps: lines(g?.steps, 300).slice(0, STEPS_MAX), ...(note ? { note } : {}),
    } });
  }
  return (host) => groups.find((g) => g.keys.includes(isOwn(host) ? '__local__' : host))?.together;
}
