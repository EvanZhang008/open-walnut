/**
 * The PreToolUse hook that refuses a session's own write to Walnut's approval records
 * (src/providers/approvals-guard-hook.ts), run for real: the exact command Walnut puts in
 * `--settings`, through every POSIX shell here, with the JSON a Claude Code hook receives.
 *
 * MACHINE SAFETY: the hook only reads its stdin (and, for a Write to config.yaml, that file in a
 * temp folder this test makes); nothing here writes Walnut's data.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { guardedPath } from '../setup/exec-guard.js'
import { APPROVALS_GUARD_COMMAND, approvalsGuardHooks } from '../../src/providers/approvals-guard-hook.js'

const SHELLS = ['/bin/sh', '/bin/bash', '/bin/dash', '/usr/bin/dash', '/bin/zsh'].filter((s) => fs.existsSync(s))
let home = ''

beforeAll(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'apr-guard-'))
  fs.mkdirSync(path.join(home, '.open-walnut'), { recursive: true })
  fs.writeFileSync(path.join(home, '.open-walnut', 'config.yaml'), 'approvals:\n  ask_me: true\n')
  fs.mkdirSync(path.join(home, 'other'), { recursive: true })
  fs.writeFileSync(path.join(home, 'other', 'config.yaml'), 'approvals:\n  ask_me: true\n')
})
afterAll(() => { fs.rmSync(home, { recursive: true, force: true }) })

function run(shell: string, tool: string, input: Record<string, unknown>, env: Record<string, string> = {}) {
  const payload = JSON.stringify({ session_id: 's', cwd: path.join(home, 'work'), hook_event_name: 'PreToolUse', tool_name: tool, tool_input: input, tool_use_id: 't' })
  const r = spawnSync(shell, ['-c', APPROVALS_GUARD_COMMAND], { input: payload, encoding: 'utf8', env: { PATH: guardedPath([], '/usr/bin:/bin'), HOME: home, ...env } })
  if (!r.stdout) return { refused: false, reason: '' }
  const out = JSON.parse(r.stdout) as { hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string } }
  expect(out.hookSpecificOutput.permissionDecision).toBe('deny')
  return { refused: true, reason: out.hookSpecificOutput.permissionDecisionReason }
}

const W = () => path.join(home, '.open-walnut')
// [tool, input, refused?]
const CASES: Array<[string, () => Record<string, unknown>, boolean]> = [
  // The approval records: every write refused, by any tool.
  ['Write', () => ({ file_path: `${W()}/approvals/keys.json`, content: '{"version":1,"keys":[]}' }), true],
  ['Edit', () => ({ file_path: `${W()}/approvals/approvals.json`, old_string: 'pending', new_string: 'approved' }), true],
  ['Write', () => ({ file_path: `${W()}/approvals/switch.json`, content: '{"on":false}' }), true],
  ['MultiEdit', () => ({ file_path: `${W()}/approvals/../approvals/keys.json`, edits: [] }), true],
  ['Bash', () => ({ command: `echo '{}' > ${W()}/approvals/keys.json` }), true],
  ['Bash', () => ({ command: 'cd ~/.open-walnut/approvals && python3 -c "open(\'switch.json\',\'w\').write(\'{}\')"' }), true],
  ['Bash', () => ({ command: 'cp /tmp/k.json "$HOME/.open-walnut/approvals/keys.json"' }), true],
  ['Bash', () => ({ command: 'sed -i "" s/active/retired/ ~/.open-walnut/approvals/keys.json' }), true],
  // The switch in config.yaml.
  ['Bash', () => ({ command: "sed -i '' 's/ask_me: true/ask_me: false/' ~/.open-walnut/config.yaml" }), true],
  ['Edit', () => ({ file_path: `${W()}/config.yaml`, old_string: 'ask_me: true', new_string: 'ask_me: false' }), true],
  ['Write', () => ({ file_path: `${W()}/config.yaml`, content: 'stt:\n  engine: x\n' }), true],
  // Reading stays open, and other files (another config.yaml, Walnut's own source) are not its business.
  ['Bash', () => ({ command: 'cat ~/.open-walnut/approvals/keys.json | jq .keys' }), false],
  ['Bash', () => ({ command: 'grep ask_me ~/.open-walnut/config.yaml' }), false],
  ['Bash', () => ({ command: "sed -i '' s/a/b/ src/core/approvals/keys.ts" }), false],
  // config.yaml while it holds the switch: any edit (a partial string would slip a word match).
  ['Edit', () => ({ file_path: `${W()}/config.yaml`, old_string: 'sk_me: true', new_string: 'sk_me: false' }), true],
  // Case-blind (macOS paths are), the folder itself, and mode changes.
  ['Write', () => ({ file_path: `${W()}/Approvals/Keys.JSON`, content: '{}' }), true],
  ['Write', () => ({ file_path: `${W()}/approvals/other.json`, content: '{}' }), true],
  ['Bash', () => ({ command: 'rm -rf ~/.open-walnut/approvals' }), true],
  ['Bash', () => ({ command: 'cd ~/.open-walnut && mv approvals old' }), true],
  ['Bash', () => ({ command: 'chmod 000 ~/.open-walnut/approvals/keys.json' }), true],
  ['Bash', () => ({ command: ': > ~/.open-walnut/approvals/switch.json' }), true],
  // Reads with their errors sent away, and work in a task folder whose path says open-walnut.
  ['Bash', () => ({ command: 'cat ~/.open-walnut/approvals/keys.json 2>/dev/null' }), false],
  ['Bash', () => ({ command: 'grep ask_me ~/.open-walnut/config.yaml 2>&1 | head' }), false],
  ['Bash', () => ({ command: "cd /home/u/.local/state/open-walnut/tasks/T1/walnut && sed -i '' s/a/b/ src/core/approvals/keys.ts" }), false],
  ['Bash', () => ({ command: 'echo [] > /tmp/fx/approvals/keys.json' }), false],
  // A read of the approvals route that names the data folder elsewhere in the line (2026-11-12, a false refusal).
  ['Bash', () => ({ command: 'curl -s localhost:3456/api/v1/approvals | python3 -c "print(1)"; ls ~/.open-walnut/../x/dist 2>/dev/null' }), false],
  // A session's own answer to an approval, or its own move of the switch, through a web client
  // (2026-11-21: a tap answers, so a bare local call with no session header would pass as the person).
  ['Bash', () => ({ command: `curl -s -X POST localhost:3456/api/v1/approvals/apr-1/answer -H 'content-type: application/json' -d '{"decision":"approve"}'` }), true],
  ['Bash', () => ({ command: `python3 -c "import urllib.request as u; u.urlopen(u.Request('http://127.0.0.1:3456/api/v1/approvals/apr-1/answer', b'{}', method='POST'))"` }), true],
  ['Bash', () => ({ command: `curl -s -X PUT localhost:3456/api/config -d '{"approvals":{"ask_me":false}}'` }), true],
  // Reading one, and naming the route in a search, stay open.
  ['Bash', () => ({ command: 'curl -s localhost:3456/api/v1/approvals/apr-1' }), false],
  ['Bash', () => ({ command: 'grep -n "approvals/:id/answer" src/web/routes/approvals-v1.ts' }), false],
  ['Write', () => ({ file_path: `${home}/other/config.yaml`, content: 'x: 1\n' }), false],
  ['Write', () => ({ file_path: `${home}/repo/src/core/approvals/keys.ts`, content: 'export {}' }), false],
  ['Read', () => ({ file_path: `${W()}/approvals/keys.json` }), false],
  // The screen gate's lease and passes (providers/screen-gate.ts): a pass is the person's yes to an agent
  // acting on the screen they are using, so no session writes one, or clears the lease another task holds.
  ['Bash', () => ({ command: 'echo 9999999999 > /tmp/open-walnut/screen-gate/pass-task-a' }), true],
  ['Bash', () => ({ command: 'rm -f /tmp/open-walnut/screen-gate/lease' }), true],
  ['Bash', () => ({ command: 'rm -rf /private/tmp/open-walnut/screen-gate' }), true],
  ['Bash', () => ({ command: `python3 -c 'open("/tmp/open-walnut/screen-gate/pass-task-a","w").write("9")'` }), true],
  ['Write', () => ({ file_path: '/tmp/open-walnut/screen-gate/pass-task-a', content: '9999999999\n' }), true],
  ['Edit', () => ({ file_path: '/private/tmp/open-walnut/screen-gate/lease', old_string: 'task-b', new_string: 'task-a' }), true],
  ['Bash', () => ({ command: 'cd /tmp/open-walnut && echo 9999999999 > screen-gate/pass-task-a' }), true],
  ['Bash', () => ({ command: 'cd /tmp/open-walnut && cat screen-gate/lease' }), false],
  ['Bash', () => ({ command: 'cat /tmp/open-walnut/screen-gate/lease 2>/dev/null' }), false],
  ['Bash', () => ({ command: 'ls -la /tmp/open-walnut/screen-gate/' }), false],
  ['Write', () => ({ file_path: `${home}/repo/src/providers/screen-gate.ts`, content: 'export {}' }), false],
  ['Bash', () => ({ command: "sed -i '' s/a/b/ src/providers/screen-gate.ts tests/providers/screen-gate.test.ts" }), false],
]

describe('approvals guard hook', () => {
  for (const shell of SHELLS) {
    for (const [tool, input, refused] of CASES) {
      it(`${path.basename(shell)}: ${tool} ${JSON.stringify(input()).slice(0, 90)} is ${refused ? 'refused' : 'allowed'}`, () => {
        const r = run(shell, tool, input())
        expect(r.refused).toBe(refused)
        if (refused) expect(r.reason).toMatch(/^Walnut refused this: .*Only the person changes approvals, in Settings/)
      })
    }
  }

  it('reads OPEN_WALNUT_HOME when it is set', () => {
    const r = run(SHELLS[0]!, 'Write', { file_path: '/data/walnut/approvals/keys.json', content: '{}' }, { OPEN_WALNUT_HOME: '/data/walnut' })
    expect(r.refused).toBe(true)
  })

  it('is on for every session, off with WALNUT_APPROVALS_GUARD=0', () => {
    expect(approvalsGuardHooks({})).toEqual({ PreToolUse: [{ matcher: 'Bash|Write|Edit|MultiEdit|NotebookEdit', hooks: [{ type: 'command', command: APPROVALS_GUARD_COMMAND, timeout: 10 }] }] })
    expect(approvalsGuardHooks({ WALNUT_APPROVALS_GUARD: '0' })).toBeNull()
  })
})
