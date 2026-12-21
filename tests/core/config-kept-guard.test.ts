/**
 * Who may read config.yaml as kept in memory (src/core/config-memory.ts) instead of reading the file:
 * the reads named here, and nothing else. Every other read (getConfig, a switch's on()) reads the
 * file, as it always did, so a new reader is fresh without knowing any of this. A source scan.
 *
 * A kept read can answer a text older than an edit made outside this process: normally under one
 * watch poll (2 s) plus a stat, up to POLLS_MISSED polls plus a stat (about 6 s plus a stat) when
 * stats are slow or the event loop is blocked (src/core/config-memory.ts). So each one here was measured on a path a person waits on (tests/core/send-io-counts-ratchet.test.ts:
 * a send's hints and its thread filing, GET /api/hosts/status) and reads only what may lag that long.
 *
 * Red when:
 *  1. a file not in KEPT_READERS calls getConfigKept (or the memory's kept-read marker), or a listed
 *     file calls it another number of times;
 *  2. a switch is made `kept` (experimentCache(id, { kept: true })) that KEPT_SWITCHES does not name,
 *     or a named one is no longer kept there; or a kept switch is one of ALWAYS_FRESH_SWITCHES;
 *  3. a file in either list reads a key on SENSITIVE_KEYS, or calls a function that writes the config.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '..', '..')

/** Files that read through getConfigKept: how many calls, what they read, why it may lag a few polls. */
const KEPT_READERS: Record<string, [number, string, string]> = {
  'src/core/hints/hint-send.ts': [2, 'session.hints', 'which hints a person\'s send carries and their words, and whether the queue\'s net adds the sent-from one'],
  'src/core/human-inbox/walnut-letters/languages.ts': [1, 'session reply language, agent.language', 'the language a letter is written in (a send\'s thread filing asks it several times)'],
  'src/web/routes/hosts.ts': [1, 'hosts', 'GET /api/hosts/status: the folder picker\'s rows; it dials nothing, and a dial reads the file (hosts/link.ts)'],
}

/** Switches whose on() may take the kept text: the file that makes each, and why it may lag a few polls. */
const KEPT_SWITCHES: Record<string, [string, string]> = {
  threads_reply_tag: ['src/core/org/reply-card-switch.ts', 'whether a session is told to end with a thread card line: the layout of its reply'],
  threads_each_question: ['src/core/org/thread-question.ts', 'how a person\'s message is split into threads'],
  threads_matter_home: ['src/core/org/thread-matter-home-switch.ts', 'where a matter\'s thread is filed'],
  threads_apart_own_card: ['src/core/org/reply-card-apart-switch.ts', 'whether a card of its own stays apart'],
  threads_agent_files: ['src/core/org/thread-agent-files-switch.ts', 'whether the agent files its own threads'],
  threads_chat_first: ['src/core/org/thread-agent-files-switch.ts', 'whether new words start as chat'],
  threads_explicit_open: ['src/core/org/thread-agent-files-switch.ts', 'whether a thread opens only when asked'],
  threads_reply_is_card: ['src/core/org/reply-is-card-switch.ts', 'whether a reply is read as its card'],
  threads_choice_reads_box: ['src/core/org/choice-reads-switch.ts', 'how a choice on a decision is read'],
}

/** Switches that decide what is allowed, what leaves this machine or who is trusted: never kept. */
const ALWAYS_FRESH_SWITCHES = new Set([
  'payments_always_ask', 'switchable_leader', 'walnut_connect', 'sync_masks_credentials', 'browser_opens_itself', 'passkey_given_hands_back',
  'agent_window_hides_while_sharing',
])

/** Keys a kept reader must never read: approvals, credentials, the vault, what leaves this machine, remote access, permissions, deletion. */
const SENSITIVE_KEYS: Record<string, RegExp> = {
  'approvals.ask_me': /\bask_me\b/,
  payments_always_ask: /payments_always_ask/,
  'outbound.sensitive_check': /\bsensitive_(check|phrases)\b/,
  passwords: /\bpasswords\b|\bauto_lock_minutes\b|\bunlock_for\b/,
  private_tasks: /\bprivate_tasks\b/,
  api_keys: /\bapi_keys\b/,
  push_tokens: /\bpush_tokens\b/,
  cloud_bridge: /\bcloud_bridge\b/,
  expose: /\bexpose\b/,
  net: /\bhub_ports\b|\.net\b/,
  'session.permission_prompt': /\bpermission_prompt\b/,
  'session.auto_approve_bypass': /\bauto_approve_bypass\b/,
  'hosts.*.server': /\bask_bypass\b|\.server\b/,
  'hosts.*.keep': /\.keep\b|\bnotes_exclude\b/,
  'companion updates': /\bupdate_gate_file\b|\bauto_update\b/,
  'cloud.exec': /\bcloud\??\.exec\b/,
  stt: /\bstt\b|\bsecondary_engine\b|\bkeep_recordings\b/,
  audio: /\bexclude_apps\b|\bretention_days\b|\bdelete_after_transcription\b/,
  plugin_ai: /\bplugin_ai\b/,
  providers: /\.providers\b/,
  backup: /\bbackup\b/,
  // Not followed by a slash: an import path through a folder of that name is not a read of the key.
  'provider.bedrock_bearer_token': /\bbearer_token\b/,
  'engines, host_engines': /\b(host_)?engines\b(?!\/)/,
  'plugins.*': /\bplugins\b(?!\/)/,
  'hooks, session_hooks': /\b(session_)?hooks\b(?!\/)/,
  'user_languages.outward_language': /\boutward_language\b/,
  'session.tag_requests': /\btag_requests\b|\brequestTagOn\b/,
  leader_switch: /\bleader_switch\b/,
  standby: /\bstandby\b/,
  ssh_login_files: /\bssh_login_files\b/,
  'hosts.*.autofix': /\bautofix\b/,
}

/** The functions that write config.yaml. */
const CONFIG_WRITER = /\b(updateConfig|saveConfig|modifyConfigDoc|updateHostServerConfig|writeConfigWithBackup|refreshConfigBackup|setAskMe)\s*\(/

/** The modules that make the kept read itself. */
const KEPT_MACHINERY = new Set(['src/core/config-kept.ts', 'src/core/config-memory.ts', 'src/core/config-store.ts', 'src/core/config-manager.ts'])

function srcFiles(): string[] {
  const out: string[] = []
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
      const rel = `${dir}/${e.name}`
      if (e.isDirectory()) walk(rel)
      else if (e.name.endsWith('.ts') && !e.name.endsWith('.d.ts')) out.push(rel)
    }
  }
  walk('src')
  return out.sort()
}
/** The file's code: comment lines and trailing line comments left out. */
function code(file: string): string {
  return fs.readFileSync(path.join(ROOT, file), 'utf-8').split('\n')
    .filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l))
    .map((l) => l.replace(/\s\/\/ .*$/, ''))
    .join('\n')
}

describe('reads of config.yaml as kept in memory', () => {
  const files = srcFiles()

  it('only KEPT_READERS read through getConfigKept, each as often as listed', () => {
    const calls: Record<string, number> = {}
    for (const f of files) {
      if (KEPT_MACHINERY.has(f)) continue
      const n = code(f).match(/\b(getConfigKept|withConfigReadKept|readingConfigKept)\(/g)?.length ?? 0
      if (n) calls[f] = n
    }
    expect(calls).toEqual(Object.fromEntries(Object.entries(KEPT_READERS).map(([f, [n]]) => [f, n])))
  })

  it('only KEPT_SWITCHES are kept, each where it is listed, and none decides what is allowed', () => {
    const kept: Record<string, string> = {}
    for (const f of files) {
      for (const m of code(f).matchAll(/experimentCache\(\s*'([a-z0-9_]+)'\s*,\s*\{\s*kept:\s*true\s*\}\s*\)/g)) kept[m[1]] = f
    }
    expect(kept).toEqual(Object.fromEntries(Object.entries(KEPT_SWITCHES).map(([id, [f]]) => [id, f])))
    expect(Object.keys(kept).filter((id) => ALWAYS_FRESH_SWITCHES.has(id))).toEqual([])
  })

  it('a file that reads kept reads no sensitive key and writes no config', () => {
    const listed = new Set([...Object.keys(KEPT_READERS), ...Object.values(KEPT_SWITCHES).map(([f]) => f)])
    const wrong: string[] = []
    for (const f of listed) {
      const text = code(f)
      for (const [key, re] of Object.entries(SENSITIVE_KEYS)) if (re.test(text)) wrong.push(`${f}: reads ${key}`)
      const w = CONFIG_WRITER.exec(text)
      if (w) wrong.push(`${f}: calls ${w[1]}`)
    }
    expect(wrong, 'a kept reader reads only what may lag a few polls, and never writes the config from it').toEqual([])
  })

  it('the scan is not blind', () => {
    expect(SENSITIVE_KEYS.api_keys.test('config.api_keys ?? []')).toBe(true)
    expect(SENSITIVE_KEYS['plugins.*'].test('config.plugins?.[id]')).toBe(true)
    expect(SENSITIVE_KEYS['plugins.*'].test("import { x } from '../plugins/registry.js'")).toBe(false)
    expect(SENSITIVE_KEYS['hooks, session_hooks'].test('cfg.session_hooks ?? []')).toBe(true)
    expect(SENSITIVE_KEYS['session.tag_requests'].test('config.session?.tag_requests === true')).toBe(true)
    expect(CONFIG_WRITER.test('await updateConfig({ hosts })')).toBe(true)
    expect(code('src/core/config-kept.ts')).toMatch(/withConfigReadKept\(/)
  })
})
