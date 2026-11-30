/**
 * Settings, Sessions: "Share new tasks" (EngineSplitRow), the engines new task work takes
 * turns between (`defaults.engine_split`, core/agents/engine-split.ts).
 *
 * Every entry is one checkbox, keyed as the split keys it: the engine id, `engine:model` for
 * an entry that names a model (Claude Code on another model), then `>subagent_model` for one that
 * names the model of its subagents (`claude:opus>sonnet`). An entry the config gives a weight
 * keeps it, and so every other field it has. Like the default engine's save, every sibling of `defaults` is spread back.
 */
import type { Config, EngineSplitEntry, SessionEngine } from '@open-walnut/core';

type Defaults = Pick<Config, 'defaults'>;

/** The split's switch is off: its entries are kept, nothing is shared (`defaults.engine_split_off`). */
export function splitIsOff(config: Defaults | undefined): boolean {
  return (config?.defaults as { engine_split_off?: unknown } | undefined)?.engine_split_off === true;
}

/** The write for the switch: off keeps every entry, on clears the flag. */
export function engineSplitSwitchSave(config: Defaults, on: boolean): Partial<Config> {
  const { engine_split_off: _off, ...rest } = config.defaults as Config['defaults'] & { engine_split_off?: boolean };
  return { defaults: on ? rest : { ...rest, engine_split_off: true } } as Partial<Config>;
}

function entries(config: Defaults | undefined): EngineSplitEntry[] {
  const raw = (config?.defaults as { engine_split?: unknown } | undefined)?.engine_split;
  if (!Array.isArray(raw)) return [];
  return raw.map((e) => (typeof e === 'string' ? { engine: e as SessionEngine } : e as EngineSplitEntry))
    .filter((e) => e && typeof e.engine === 'string');
}

/** The engines that take no model here (ACP): the server ignores a subagent model on them. */
type NoModel = ReadonlySet<string>;
const NONE: NoModel = new Set();

/**
 * An entry's key, as the split names it (core/agents/engine-split.ts splitKey): `claude`, `claude:sonnet`,
 * `claude:opus>sonnet`. As the server reads the entry: both models are trimmed, and a subagent model on an
 * engine in `noModel` is ignored.
 */
export function entryKey(e: { engine: string; model?: string; subagent_model?: string }, noModel: NoModel = NONE): string {
  const model = e.model?.trim();
  const subagent = noModel.has(e.engine) ? '' : e.subagent_model?.trim();
  return `${e.engine}${model ? `:${model}` : ''}${subagent ? `>${subagent}` : ''}`;
}

/** The entry a key names (an engine id holds no colon; a model id may; no model value holds a `>`). */
export function entryOfKey(key: string): EngineSplitEntry {
  const gt = key.indexOf('>');
  const head = gt < 0 ? key : key.slice(0, gt);
  const subagent = gt < 0 ? '' : key.slice(gt + 1);
  const at = head.indexOf(':');
  return {
    engine: (at < 0 ? head : head.slice(0, at)) as SessionEngine,
    ...(at >= 0 ? { model: head.slice(at + 1) } : {}),
    ...(subagent ? { subagent_model: subagent } : {}),
  };
}

/** An entry that is more than its engine: it names a model or a subagent model, so it has its own row. */
const isPlain = (e: { engine: string; model?: string; subagent_model?: string }, noModel: NoModel = NONE): boolean => entryKey(e, noModel) === e.engine;

/** The entries checked now, as one comparable string: plain engines in `order`, then the other entries in config order. */
export function splitChecked(config: Defaults | undefined, order: readonly string[], noModel: NoModel = NONE): string {
  const all = entries(config);
  const plain = new Set(all.filter((e) => isPlain(e, noModel)).map((e) => e.engine as string));
  const keys = [...order.filter((id) => plain.has(id)), ...[...plain].filter((id) => !order.includes(id)),
    ...all.filter((e) => !isPlain(e, noModel)).map((e) => entryKey(e, noModel))];
  return [...new Set(keys)].join(',');
}

/** The entries that name a model or a subagent model, as the config keeps them. */
export function splitModelEntries(config: Defaults | undefined, noModel: NoModel = NONE): EngineSplitEntry[] {
  return entries(config).filter((e) => !isPlain(e, noModel));
}

/** The write for a new set of checked entries (keys, in the order they should take turns). */
export function engineSplitSave(config: Defaults, checked: string, _order: readonly string[], noModel: NoModel = NONE): Partial<Config> {
  const current = new Map(entries(config).map((e) => [entryKey(e, noModel), e]));
  const want = [...new Set(checked ? checked.split(',') : [])];
  const next = want.map((key) => current.get(key) ?? entryOfKey(key));
  return { defaults: { ...config.defaults, engine_split: next } } as Partial<Config>;
}

/**
 * How many entries the split would really have: two or more turn it on. As the server reads them
 * (core/agents/engine-split.ts): a model or subagent model on an engine in `noModel` (an ACP engine) is ignored, so
 * "Codex" and "Codex on gpt-x" are one entry.
 */
export function splitSize(checked: string, noModel: ReadonlySet<string> = new Set()): number {
  if (!checked) return 0;
  return new Set(checked.split(',').map((k) => {
    const e = entryOfKey(k);
    return !isPlain(e) && !noModel.has(e.engine) ? k : e.engine;
  })).size;
}

/** The projects the split shares, as the config keeps them; [] = every project (`defaults.engine_split_projects`). */
export function splitProjectsOf(config: Defaults | undefined): string[] {
  const raw = (config?.defaults as { engine_split_projects?: unknown } | undefined)?.engine_split_projects;
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  return raw.filter((n): n is string => typeof n === 'string' && !!n.trim()).map((n) => n.trim())
    .filter((n) => !seen.has(n.toLowerCase()) && !!seen.add(n.toLowerCase()));
}

/** The write for a new list of projects (one per line of `names`): none left removes the key, so the split shares every project. */
export function engineSplitProjectsSave(config: Defaults, names: string): Partial<Config> {
  const { engine_split_projects: _p, ...rest } = config.defaults as Config['defaults'] & { engine_split_projects?: string[] };
  const list = splitProjectsOf({ defaults: { engine_split_projects: names ? names.split('\n') : [] } } as unknown as Defaults);
  return { defaults: list.length ? { ...rest, engine_split_projects: list } : rest } as Partial<Config>;
}
