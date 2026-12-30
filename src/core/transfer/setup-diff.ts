/**
 * What an account's agent sessions have on one host and lack on another, by name (pure): the
 * "it had this server yesterday" a move used to leave to be found out. Built from both hosts'
 * `host.facts {setup}` ('host-setup-v1', providers/host-facts-types.ts HostSetup), for the engine
 * the task runs on. Only what the new host lacks is a gap: what it has more is no loss.
 */
import type { HostSetup } from '../../providers/host-facts-types.js';
import type { SessionEngine } from '../types.js';
import { engineCaps } from '../agents/engine-registry.js';

export type SetupGapKind =
  | 'mcp' | 'mcp_folder' | 'instructions' | 'rules' | 'hooks' | 'plugins' | 'skills' | 'agents' | 'commands' | 'env' | 'login' | 'tools';

export interface SetupGap {
  kind: SetupGapKind;
  /** What is missing there, by name; for `instructions`, the file. */
  names: string[];
  /** Only for `instructions`: the new host has none, or a different one. */
  state?: 'missing' | 'differs';
  /** One plain clause: "MCP servers: slack, jira". */
  words: string;
}

/** Every session gets these from Walnut itself on any host. */
const WALNUT_OWN = new Set(['walnut']);
/** The names a sentence gives before it counts the rest; `names` holds all of them. */
const NAMED_MAX = 8;

const NOUN: Record<Exclude<SetupGapKind, 'instructions'>, string> = {
  mcp: 'MCP servers', mcp_folder: 'MCP servers added for this folder', rules: 'rule files', hooks: 'hooks', plugins: 'plugins',
  skills: 'skills', agents: 'subagent types', commands: 'slash commands', env: 'variables set in settings', login: 'sign-ins of',
  tools: 'command line tools',
};

function listed(names: string[]): string {
  return names.length <= NAMED_MAX ? names.join(', ') : `${names.slice(0, NAMED_MAX).join(', ')} and ${names.length - NAMED_MAX} more`;
}

function lacks(kind: Exclude<SetupGapKind, 'instructions'>, from: string[], to: string[]): SetupGap[] {
  const there = new Set(to);
  const names = [...new Set(from)].filter((n) => !there.has(n) && !WALNUT_OWN.has(n)).sort();
  return names.length ? [{ kind, names, words: `${NOUN[kind]}: ${listed(names)}` }] : [];
}

type Memory = { sha: string; bytes: number } | null;
function instructions(file: string, from: Memory, to: Memory): SetupGap[] {
  if (!from) return [];
  if (!to) return [{ kind: 'instructions', names: [file], state: 'missing', words: `${file} (your own instructions)` }];
  // No hash: the file is there and could not be read.
  if (from.bytes === to.bytes && (from.sha === to.sha || !from.sha || !to.sha)) return [];
  return [{ kind: 'instructions', names: [file], state: 'differs', words: `${file} (a different one is there)` }];
}

/** Engines whose own setup is compared; any other compares its tools and sign-ins alone. */
export function setupCompared(engine: SessionEngine): boolean {
  return !!engineCaps(engine).hostSetup;
}

/**
 * What `to` lacks of `from`, most felt first; null when either host did not give the part the
 * engine needs, which is "not known", never "nothing missing".
 */
export function setupGaps(engine: SessionEngine, from: HostSetup, to: HostSetup): SetupGap[] | null {
  const out: SetupGap[] = [];
  const own = engineCaps(engine).hostSetup;
  if (own === 'claude') {
    const a = from.claude, b = to.claude;
    if (!a || !b) return null;
    const mcp = b.mcp.map((m) => m.name);
    out.push(
      ...lacks('mcp', a.mcp.map((m) => m.name), mcp),
      ...lacks('mcp_folder', a.folderMcp, [...mcp, ...b.folderMcp]),
      ...instructions('~/.claude/CLAUDE.md', a.memory, b.memory),
      ...lacks('rules', a.rules, b.rules),
      ...lacks('hooks', a.hooks.map((h) => `${h.name} (${h.event})`), b.hooks.map((h) => `${h.name} (${h.event})`)),
      ...lacks('plugins', a.plugins, b.plugins),
      ...lacks('skills', a.skills, b.skills),
      ...lacks('agents', a.agents, b.agents),
      ...lacks('commands', a.commands, b.commands),
      ...lacks('env', a.env, b.env),
    );
  } else if (own === 'codex') {
    const a = from.codex, b = to.codex;
    if (!a || !b) return null;
    out.push(...lacks('mcp', a.mcp, b.mcp), ...instructions('~/.codex/AGENTS.md', a.memory, b.memory));
  }
  const signedIn = (s: HostSetup) => Object.keys(s.logins).filter((k) => s.logins[k]);
  out.push(...lacks('login', signedIn(from), signedIn(to)), ...lacks('tools', from.tools, to.tools));
  return out;
}
