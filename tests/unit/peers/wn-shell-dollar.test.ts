/**
 * A "$14.99" the shell already ate is refused, not delivered.
 *
 * When the JSON for `walnut tools call` is in double quotes, zsh expands "$14" as a positional
 * parameter (empty), so the receiver reads ".99". Nothing later in the pipeline can see the loss,
 * so the command has to be refused before it runs.
 *
 * Driven through a real shell here. zsh leaves "$14.99" as ".99"; sh and bash read "$14" as "$1"
 * then "4" and leave "4.99", which no check of the parsed text can tell from a real price. So every
 * Claude Code session carries a Bash PreToolUse hook that reads the command as typed and refuses a
 * `$` and a digit the shell would expand in a walnut call (shell-dollar-guard-hook.ts). The CLI
 * guesses nothing from the text it was given.
 */
import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { SHELL_DOLLAR_GUARD_COMMAND } from '../../../src/providers/shell-dollar-guard-hook.js';
import { guardInGroup } from '../../../src/providers/guard-group.js';
import { sessionSettingsHooks } from '../../../src/providers/session-settings-hooks.js';

const REPO = path.resolve(__dirname, '../../..');

const HAS_ZSH = spawnSync('zsh', ['-c', 'true']).status === 0;
const shells = ['/bin/sh', ...(HAS_ZSH ? ['zsh'] : [])];
const TEXT = 'seeded rye loaf $14.99';
// Exactly what an agent typed: the JSON inside double quotes.
const DOUBLE = `tools call task_send "{\\"to\\":\\"t_9f3a\\",\\"title\\":\\"Rye\\",\\"text\\":\\"${TEXT}\\"}"`;
const SINGLE = `tools call task_send '{"to":"t_9f3a","title":"Rye","text":"${TEXT}"}'`;
const HEREDOC = `tools call task_send - <<'EOF'\n{"to":"t_9f3a","title":"Rye","text":"it's $14.99"}\nEOF`;
const LOOSE_HEREDOC = `tools call task_send - <<EOF\n{"to":"t_9f3a","title":"Rye","text":"${TEXT}"}\nEOF`;

/** The hook's answer to a command, the way the engine asks it (JSON on stdin). */
function hookDenies(command: string): boolean {
  const r = spawnSync('/bin/sh', ['-c', SHELL_DOLLAR_GUARD_COMMAND], {
    input: JSON.stringify({ tool_name: 'Bash', tool_input: { command } }), encoding: 'utf8',
  });
  if (!r.stdout) return false;
  const out = JSON.parse(r.stdout) as { hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string } };
  expect(out.hookSpecificOutput.permissionDecisionReason).toMatch(/single quotes/);
  return out.hookSpecificOutput.permissionDecision === 'deny';
}

describe('the Bash hook reads the command as typed', () => {
  it('refuses every form the shell would expand, and passes every quoted one', () => {
    expect(hookDenies(`walnut ${DOUBLE}`)).toBe(true);
    expect(hookDenies(`walnut ${LOOSE_HEREDOC}`)).toBe(true);
    expect(hookDenies(`cat > a.json <<EOF\n{"text":"$12.50"}\nEOF\nwalnut tools call task_send @a.json`)).toBe(true);
    expect(hookDenies(`walnut tools call board_post --text "shelf label $5,000"`)).toBe(true);
    expect(hookDenies(`walnut ${SINGLE}`)).toBe(false);
    expect(hookDenies(`walnut ${HEREDOC}`)).toBe(false);
    expect(hookDenies(`walnut tools call task_send "{\"text\":\"Rye \\$14.99\"}"`)).toBe(false);
    // Braced is meant; a command that is not a walnut call is not this hook's.
    expect(hookDenies('f() { walnut tools call task_get "{\\"id\\":\\"${1}\\"}"; }')).toBe(false);
    expect(hookDenies('echo "$1" && ls')).toBe(false);
    // A path or tool that only contains the word is not a walnut call.
    expect(hookDenies('cd /repo/open-walnut && echo "$1"')).toBe(false);
    expect(hookDenies('walnut-dev run sh -c "echo $1"')).toBe(false);
    expect(hookDenies('~/.local/bin/walnut tools call y "{\\"t\\":\\"$1\\"}"')).toBe(true);
    // A here-string is a quoted word like any other.
    expect(hookDenies(`walnut tools call x - <<< '{"a":"Rye $14"}'`)).toBe(false);
    expect(hookDenies(`walnut tools call x - <<< "{\"a\":\"$14\"}"`)).toBe(true);
    // An apostrophe in a comment opens no quote.
    expect(hookDenies(`# don't forget\nwalnut tools call y "{\"t\":\"$1\"}"`)).toBe(true);
    // <<- with a tab-indented delimiter ends the body; the command after it is still read.
    expect(hookDenies(`cat <<-'EOF' > a\n\tx\n\tEOF\nwalnut tools call y "{\"t\":\"$1\"}"`)).toBe(true);
  });

  it('rides every Claude Code session\'s settings, and can be turned off', () => {
    const commands = (env: NodeJS.ProcessEnv) => JSON.stringify(sessionSettingsHooks(env));
    expect(commands({})).toContain(JSON.stringify(guardInGroup(SHELL_DOLLAR_GUARD_COMMAND)).slice(1, 40));
    expect(commands({ WALNUT_SHELL_DOLLAR_GUARD: '0' })).not.toContain(JSON.stringify(guardInGroup(SHELL_DOLLAR_GUARD_COMMAND)).slice(1, 40));
  });

  it.each(shells)('what %s does to a double-quoted $14.99 without it: the loss the hook stops', (shell) => {
    const r = spawnSync(shell, ['-c', `printf '%s' "${TEXT}"`], { encoding: 'utf8' });
    expect(r.stdout).not.toContain('$14.99');
    expect(r.stdout).toMatch(shell === 'zsh' ? /loaf \.99$/ : /loaf 4\.99$/);
  });
});

/** A socket that answers ok and records every line that reaches it. */
async function gatewaySocket(dir: string): Promise<{ sock: string; received: () => string; close: () => void }> {
  const sock = path.join(dir, `gw-${Math.random().toString(36).slice(2, 8)}.sock`);
  let received = '';
  const server = net.createServer((c) => {
    c.on('data', (d) => {
      received += d.toString('utf-8');
      if (received.includes('\n')) c.write(JSON.stringify({ ok: true, result: { delivery: 'queued' } }) + '\n');
    });
  });
  await new Promise<void>((resolve) => server.listen(sock, () => resolve()));
  fs.chmodSync(sock, 0o600);
  return { sock, received: () => received, close: () => server.close() };
}

function run(shell: string, script: string, env: NodeJS.ProcessEnv): Promise<{ code: number | null; err: string }> {
  return new Promise((resolve) => {
    const child = spawn(shell, ['-c', script], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let err = '';
    child.stderr.on('data', (d) => { err += d; });
    child.on('close', (code) => resolve({ code, err }));
  });
}

describe('the CLI (wn-cli.ts) sends the text it was given', () => {
  let dir = '';
  let cmd = '';
  const env = () => ({ ...process.env, WALNUT_DAEMON_DIR: dir, WALNUT_SESSION_ID: 'probe-sid' });
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wn-dollar-'));
    const runner = path.join(dir, 'runner.ts');
    fs.writeFileSync(runner, `import { runWalnutCli } from ${JSON.stringify(path.join(REPO, 'src/providers/wn-cli.ts'))}\n`
      + 'process.exit(await runWalnutCli(process.argv.slice(2)))\n');
    cmd = `"${process.execPath}" "${runner}"`;
  });
  afterAll(() => { fs.rmSync(dir, { recursive: true, force: true }); });

  async function call(shell: string, script: string, extra: NodeJS.ProcessEnv = {}) {
    const gw = await gatewaySocket(dir);
    const r = await run(shell, `${cmd} ${script}`, { ...env(), WALNUT_AGENT_SOCKET: gw.sock, ...extra });
    gw.close();
    return { ...r, received: gw.received() };
  }

  it('words that look like a cut price arrive as written, from a file and typed on the command line', async () => {
    const file = path.join(dir, 'args.json');
    fs.writeFileSync(file, JSON.stringify({ to: 't_9f3a', title: 'Rye', text: 'loaf .99' }));
    const r = await call('/bin/sh', `tools call task_send @${file}`);
    expect(r.code, r.err).toBe(0);
    expect(r.received).toContain('loaf .99');
    const typed = await call('/bin/sh', `tools call task_send '{"to":"t_9f3a","title":"Ratio","text":"the ratio is .99 now"}'`);
    expect(typed.code, typed.err).toBe(0);
    expect(typed.received).toContain('ratio is .99');
  }, 120_000);

  it.each(shells)('%s, single quotes or a quoted heredoc: the amount arrives whole', async (shell) => {
    for (const script of [SINGLE, HEREDOC]) {
      const r = await call(shell, script);
      expect(r.code, r.err).toBe(0);
      expect(r.received).toContain('$14.99');
    }
  }, 120_000);
});
