/**
 * The server's own machine is named by its platform (src/core/own-machine.ts): "this Mac" on macOS,
 * "this computer" anywhere else. The leader was always a Mac until a leader switch could move it to
 * a Linux box (docs/reference/leader-switch.md), and words that named the server's machine (host
 * `__local__`, `local`, no host) "this Mac" were then false there (2026-11-29: 38 such places, 12
 * on the task move's path).
 *
 * The class: a literal "this Mac" (any case) in a string or JSX text of src/** or web/src/**,
 * read by the TypeScript parser (comments never count). Each file that still has one is listed
 * below with its count and why it stays; a new one fails until it uses the helper (server:
 * thisMachine / thisMachineLabel / hostWords; web console: localHostWords / localHostLabel in
 * web/src/utils/host-display-label.ts) or is listed with a reason. A count may only fall: a literal
 * that goes makes its row lower (or go). Never raise a row to pass.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const SCANNED = ['src', 'web/src']
/** The helper itself, which holds the words. */
const HELPER = 'src/core/own-machine.ts'
const WORDS = /\bthis mac\b/i

const MAC_ONLY = 'a feature only macOS has (Keychain, Screen Time, Full Disk Access, call detection, TCC prompts, the Command Line Tools, Local Network privacy, Homebrew, a Mac shared by two Walnuts): the server is a Mac whenever it shows'
const TIMELINE = 'the day timeline and time report: built from macOS Screen Time and call detection, so they exist only on a Mac'
const LOG = 'a log line, read in Walnut\'s own logs by whoever debugs it, not a sentence a person reads in Walnut'
const STATIC = 'static text (a tool description, CLI help, a registry row, a policy description) read by agents and generated into docs: it must read the same on every machine that builds it'
const CALLER_SIDE = 'written by the caller\'s own process (the CLI or MCP server, often on another machine) before the server answers, so the server\'s platform is not known there (src/ops/answer-platform.ts covers answers only)'
const MAC_TOOLS = 'a start that stays because it asks for macOS tools (Xcode, simulators): the words name a Mac\'s tools, and whether such a start should stay on a server that is not a Mac is the rule\'s own question (hosts/placement.ts needsMacTools)'
const STORED = 'a stored project name (where imported sessions land): naming it by platform would split one project in two after a leader switch'
const INPUT = 'words a person may type to name this machine, matched as input; "this computer" is accepted beside it'
const THE_MAC = 'a letter or conflict reason that names the leader "the Mac" throughout; one phrase changed alone would read half-changed'
const GITIGNORE = 'comment lines of the data folder\'s .gitignore, written the same on every machine so the file never flips between them'
const EXPERIMENTS = 'the experiments registry\'s text (Settings lists it; summaries capped at 120 characters): static, and the experiments it names are Mac features (screen sharing detection, Apple Silicon voice, the extension browser) or what they do on the Mac that leads'
const WEB_MAC_ONLY = 'a console pane about a macOS-only feature (Keychain unlock, macOS Calendar accounts, Mail on the Mac, audio capture, Rosetta, macOS notifications)'
const WEB_LEADER = 'Settings copy about the Mac that leads (Phones & Cloud, the companion, phone pairing, host servers, voice models, copies kept while it is away), much of it module-level text built before the console learns its server\'s platform; a pane reads all one way until it moves to localHostWords as a whole'

const ROWS: Array<[string, number, string]> = [
  ['src/core/companion-build/mac.ts', 1, LOG],
  ['src/core/experimental.ts', 6, EXPERIMENTS],
  ['src/core/hooks/daemon-policies.ts', 1, STATIC],
  ['src/core/host-server/manager.ts', 1, LOG],
  ['src/core/hosts/placement.ts', 1, MAC_TOOLS],
  ['src/core/human-inbox/credential-ask.ts', 1, INPUT],
  ['src/core/human-inbox/walnut-letters/local-network-blocked.ts', 1, MAC_ONLY],
  ['src/core/human-inbox/walnut-letters/offline-conflict.ts', 1, THE_MAC],
  ['src/core/net/net-invites.ts', 1, LOG],
  ['src/core/offline-handover.ts', 2, LOG],
  ['src/core/offline-merge/apply-agent-memory.ts', 1, THE_MAC],
  ['src/core/offline-merge/apply-session.ts', 5, LOG],
  ['src/core/offline-merge/journal-fill.ts', 1, LOG],
  ['src/core/peers/capability-router.ts', 1, CALLER_SIDE],
  ['src/core/permissions/darwin-fda.ts', 1, MAC_ONLY],
  ['src/core/permissions/fda-rows.ts', 1, MAC_ONLY],
  ['src/core/routines/run-placement.ts', 1, MAC_TOOLS],
  ['src/core/session-channel/revoked-reach.ts', 2, STATIC],
  ['src/core/sessions/external-session-import.ts', 1, STORED],
  ['src/core/sessions/start-placement.ts', 1, MAC_TOOLS],
  ['src/core/tailscale-install.ts', 2, MAC_ONLY],
  ['src/core/time-tracking/timeline/core-sources.ts', 3, TIMELINE],
  ['src/core/vault/background.ts', 2, MAC_ONLY],
  ['src/core/vault/keychain-secret.ts', 1, MAC_ONLY],
  ['src/core/vault/keychain-unlock.ts', 1, MAC_ONLY],
  ['src/core/vault/sources/bitwarden/run.ts', 1, MAC_ONLY],
  ['src/integrations/cloud-bridge-config.ts', 3, LOG],
  ['src/integrations/git-sync.ts', 1, GITIGNORE],
  ['src/lib/caller-origin.ts', 2, CALLER_SIDE],
  ['src/ops/engine-switch.ts', 2, STATIC],
  ['src/ops/executor.ts', 1, CALLER_SIDE],
  ['src/ops/health.ts', 2, STATIC],
  ['src/ops/host-bridge-token.ts', 1, STATIC],
  ['src/ops/mcp.ts', 2, STATIC],
  ['src/ops/origin-policy.ts', 1, CALLER_SIDE],
  ['src/ops/places.ts', 3, STATIC],
  ['src/ops/time.ts', 6, TIMELINE],
  ['src/ops/transfer.ts', 1, STATIC],
  ['src/providers/daemon-busy-retry.ts', 1, STATIC],
  ['src/providers/daemon-connection.ts', 4, LOG],
  ['src/providers/daemon-update-behind.ts', 5, STATIC],
  ['src/providers/daemon-update-paths.ts', 1, STATIC],
  ['src/providers/host-exec-core.ts', 2, MAC_ONLY],
  ['src/providers/host-exec-script.ts', 1, MAC_ONLY],
  ['src/providers/mac-shared-slot.ts', 2, MAC_ONLY],
  ['src/providers/mcp-cli-args.ts', 1, STATIC],
  ['src/web/middleware/health-access.ts', 1, LOG],
  ['src/web/routes/devices.ts', 1, LOG],
  ['src/web/routes/time-report.ts', 1, TIMELINE],
  ['src/web/routes/time-timeline.ts', 1, TIMELINE],
  ['web/src/components/approvals/ApprovalPrompts.tsx', 1, WEB_MAC_ONLY],
  ['web/src/components/apps-page/builtin-apps.ts', 1, WEB_MAC_ONLY],
  ['web/src/components/inbox/EmailItem.tsx', 2, WEB_MAC_ONLY],
  ['web/src/components/layout/app-update-logic.ts', 1, WEB_MAC_ONLY],
  ['web/src/components/settings/core-settings-registry.tsx', 7, WEB_LEADER],
  ['web/src/components/settings/plugin-mcp-model.ts', 1, WEB_LEADER],
  ['web/src/components/settings/sections/AddHostMenu.tsx', 1, WEB_LEADER],
  ['web/src/components/settings/sections/AudioCaptureSection.tsx', 1, WEB_MAC_ONLY],
  ['web/src/components/settings/sections/calendar-mail-accounts.ts', 1, WEB_MAC_ONLY],
  ['web/src/components/settings/sections/CalendarMailAccounts.tsx', 2, WEB_MAC_ONLY],
  ['web/src/components/settings/sections/CalendarSection.tsx', 1, WEB_MAC_ONLY],
  ['web/src/components/settings/sections/cloud/BackupLeaderGroup.tsx', 2, WEB_LEADER],
  ['web/src/components/settings/sections/cloud/CompanionKeepGroup.tsx', 2, WEB_LEADER],
  ['web/src/components/settings/sections/cloud/companion-updates-copy.ts', 9, WEB_LEADER],
  ['web/src/components/settings/sections/cloud/CompanionUpdatesRow.tsx', 1, WEB_LEADER],
  ['web/src/components/settings/sections/cloud/DeviceList.tsx', 13, WEB_LEADER],
  ['web/src/components/settings/sections/cloud/device-rows-copy.ts', 3, WEB_LEADER],
  ['web/src/components/settings/sections/cloud/device-scope.ts', 1, WEB_LEADER],
  ['web/src/components/settings/sections/cloud/PairPhoneGroup.tsx', 5, WEB_LEADER],
  ['web/src/components/settings/sections/CloudSection.tsx', 3, WEB_LEADER],
  ['web/src/components/settings/sections/cloud/ways-model.ts', 18, WEB_LEADER],
  ['web/src/components/settings/sections/companion-search-copy.ts', 3, WEB_LEADER],
  ['web/src/components/settings/sections/host-fleet-dashboard-model.ts', 1, WEB_LEADER],
  ['web/src/components/settings/sections/HostJoinLink.tsx', 4, WEB_LEADER],
  ['web/src/components/settings/sections/host-servers-status.ts', 5, WEB_LEADER],
  ['web/src/components/settings/sections/NetMachineRow.tsx', 1, WEB_LEADER],
  ['web/src/components/settings/sections/PageUseSection.tsx', 1, WEB_LEADER],
  ['web/src/components/settings/sections/PasswordSourcesGroup.tsx', 2, WEB_MAC_ONLY],
  ['web/src/components/settings/sections/PasswordsSection.tsx', 7, WEB_LEADER],
  ['web/src/components/settings/sections/ProvidersSection.tsx', 1, WEB_LEADER],
  ['web/src/components/settings/sections/ReplicaKeepRows.tsx', 2, WEB_LEADER],
  ['web/src/components/settings/sections/ReplicaRemovalGroup.tsx', 1, WEB_LEADER],
  ['web/src/components/settings/sections/replica-removal-status.ts', 4, WEB_LEADER],
  ['web/src/components/settings/sections/SearchSection.tsx', 1, WEB_LEADER],
  ['web/src/components/settings/sections/SttModelRows.tsx', 2, WEB_LEADER],
  ['web/src/components/settings/sections/SttSection.tsx', 1, WEB_LEADER],
  ['web/src/components/settings/sections/stt-setup-plan.ts', 4, WEB_LEADER],
]

/** The literal nodes of `text` that say "this Mac": a string, a template's piece, JSX text. */
function macLiterals(file: string, text: string): Array<{ line: number; text: string }> {
  if (!WORDS.test(text)) return []
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const out: Array<{ line: number; text: string }> = []
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node)
      || ts.isTemplateMiddle(node) || ts.isTemplateTail(node) || ts.isJsxText(node)) {
      if (WORDS.test(node.text)) out.push({ line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1, text: node.text.trim().slice(0, 120) })
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return out
}

function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...sourceFiles(p))
    else if (/\.(ts|tsx|mts)$/.test(entry.name) && !/\.d\.ts$|\.test\.tsx?$/.test(entry.name)) out.push(p)
  }
  return out
}

/** Every file with such a literal, and where. */
function scan(): Map<string, Array<{ line: number; text: string }>> {
  const found = new Map<string, Array<{ line: number; text: string }>>()
  for (const dir of SCANNED) {
    for (const file of sourceFiles(path.join(ROOT, dir))) {
      const rel = path.relative(ROOT, file).split(path.sep).join('/')
      if (rel === HELPER) continue
      const hits = macLiterals(rel, fs.readFileSync(file, 'utf8'))
      if (hits.length > 0) found.set(rel, hits)
    }
  }
  return found
}

describe('a literal "this Mac" names the server\'s machine only through core/own-machine.ts', () => {
  const found = scan()
  const rows = new Map(ROWS.map(([file, count, why]) => [file, { count, why }]))

  it('finds what it looks for: a string, a template piece and JSX text count; a comment does not', () => {
    const src = [
      "const a = 'stays on this Mac'",
      'const b = `moved to ${x}, then this Mac`',
      'const c = <p>This Mac is away</p>',
      '// this Mac in a comment',
      "const d = 'this machine'",
    ].join('\n')
    expect(macLiterals('probe.tsx', src).map((h) => h.line)).toEqual([1, 2, 3])
  })

  it('no file has more than its row allows (a new literal uses the helper, or is listed with why)', () => {
    const over = [...found].filter(([file, hits]) => hits.length > (rows.get(file)?.count ?? 0))
      .map(([file, hits]) => `${file}: ${hits.length} (row ${rows.get(file)?.count ?? 0}): ${hits.map((h) => `${h.line} "${h.text}"`).join('; ')}`)
    expect(over, 'use thisMachine() / localHostWords() (core/own-machine.ts), or list the file with why').toEqual([])
  })

  it('every row is still that high (a literal that goes lowers its row)', () => {
    const stale = ROWS.filter(([file, count]) => (found.get(file)?.length ?? 0) < count)
      .map(([file, count]) => `${file}: row ${count}, found ${found.get(file)?.length ?? 0}`)
    expect(stale, 'lower the row (or remove it)').toEqual([])
  })

  it('every row says why it stays', () => {
    expect(ROWS.filter(([, , why]) => why.trim().length < 40).map(([file]) => file)).toEqual([])
    expect(new Set(ROWS.map(([file]) => file)).size).toBe(ROWS.length)
  })
})
