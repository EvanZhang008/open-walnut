import { apiGet, apiPut, apiPost } from './client';
import { CONFIG_MERGE_HEADER } from '../../../src/core/config-section-write';
import type { Config } from '@open-walnut/core';
import { invalidateSharedGet, sharedGet } from './shared-get';
import { noteReplicaConfig } from './leader-presence';
import { noteServerPlatform } from '@/utils/host-display-label';

const CONFIG_URL = '/api/config';
// After a reconnect the answer may predate a change whose event this socket missed.
const CONFIG_CHANGE_EVENTS = ['config:changed', '_ws:reconnected'] as const;

/** Each config request in the order it was sent, and the newest one whose answer named the server's machine. */
let configAsked = 0;
let platformNotedFor = 0;

/** fetchConfig and the page-lifetime helpers below read ONE shared request. */
function fetchConfigResponse<T>(): Promise<T> {
  return sharedGet(CONFIG_URL, () => {
    const asked = ++configAsked;
    return apiGet<T>(CONFIG_URL).then((res) => {
      // A host replica names this host (`replica.hostKey`), so its own sessions keep
      // their composer while the Mac is away; absent on the Mac and the companion.
      noteReplicaConfig(res);
      // The platform the server runs on names its own machine ("This Mac", "This computer"),
      // and after a leader switch its name (`serverMachine`): an answer to an older request
      // that arrives after a newer one (a change event re-asked meanwhile) says nothing.
      if (asked > platformNotedFor) {
        platformNotedFor = asked;
        noteServerPlatform(res);
      }
      return res;
    });
  }, { invalidateOn: CONFIG_CHANGE_EVENTS });
}

export async function fetchConfig(): Promise<Config & { _envTokenHint?: string }> {
  const res = await fetchConfigResponse<{ config: Config; envTokenHint?: string }>();
  // Attach env hint as a transient field
  if (res.envTokenHint) (res.config as Config & { _envTokenHint?: string })._envTokenHint = res.envTokenHint;
  return res.config;
}

/**
 * The server's config as of now, never a shared answer from the last few seconds: what a
 * Settings save lays its change over (useSettingsConfig). A change no event announced (an
 * edit of config.yaml, a write an event has not reached this page for yet) is in it.
 */
export async function fetchFreshConfig(): Promise<Config & { _envTokenHint?: string }> {
  invalidateSharedGet(CONFIG_URL);
  return fetchConfig();
}

/**
 * Whether an error notification's "Ask AI to fix" can start a repair session
 * here, and in which source tree. `source: null` with `available: true` means
 * the first click has to CLONE upstream first (minutes, once), and the button says
 * so instead of looking hung. `available: false` carries a `reason` and the
 * affordance simply isn't rendered (same posture as the Fix Walnut pill).
 */
export interface SelfRepairInfo {
  available: boolean;
  source: { dir: string; kind: 'running' | 'configured' | 'clone' } | null;
  cloneDir: string;
  repoUrl: string;
  reason?: string;
}

/** Which build the server runs (server: src/lib/build-info.ts). Nulls = running from source. */
export interface BuildInfo {
  version: string;
  commit: string | null;
  branch: string | null;
  builtAt: string | null;
  dirty: boolean;
}

/** The page-lifetime facts GET /api/config carries next to the config itself. */
interface ServerFacts {
  installDir?: string | null;
  selfRepair?: SelfRepairInfo | null;
  notesDir?: string | null;
  canRevealLocalFiles?: boolean;
  /** The platform the server runs on (`darwin`, `linux`, ...); absent on an older server, which is a Mac. */
  platform?: string;
  /** /api/permissions has a report here (a Mac console); absent on an older server. */
  macAccess?: boolean;
  /** Kept for older clients: true on the cloud companion. Read role and capabilities instead. */
  cloud?: boolean;
  /** Which server answered: the Mac (leader, mac), the companion (replica, cloud) or a host replica (replica, host). */
  role?: 'leader' | 'replica';
  placement?: 'mac' | 'host' | 'cloud';
  /**
   * The doors and jobs this server offers (src/core/capabilities.ts, sent as `serverCapabilities`
   * by src/web/server-facts.ts); absent on an older server.
   */
  serverCapabilities?: string[];
  build?: BuildInfo | null;
  /** `merge`: a marked config write merges a section one level deep; absent on an older server. */
  configWrites?: 'merge';
}

/**
 * ONE shared GET /api/config for every page-lifetime helper below. The route is
 * not cheap (self-repair probe, memory stats, asset report), and these helpers
 * all fire in the same cold-load fan-out, so each owning its own fetch cost one
 * full request apiece. None of these facts can change without a server restart
 * (which reloads the page); the one exception, selfRepair after a first clone,
 * drops the shared answer via invalidateSelfRepair(). A failed fetch is dropped
 * too, so the next caller retries, and every selector resolves its fallback.
 */
let _factsPromise: Promise<ServerFacts> | null = null;
let _facts: ServerFacts | null = null;
function serverFacts(): Promise<ServerFacts> {
  if (!_factsPromise) {
    const p: Promise<ServerFacts> = fetchConfigResponse<ServerFacts>()
      .then(res => { if (_factsPromise === p) _facts = res; return res; })
      .catch(err => { if (_factsPromise === p) _factsPromise = null; throw err; });
    _factsPromise = p;
  }
  return _factsPromise;
}
function selectFact<T>(pick: (facts: ServerFacts) => T, fallback: T): Promise<T> {
  return serverFacts().then(pick, () => fallback);
}

/** Test hook: forget the shared answer. */
export function _resetServerFactsForTest(): void {
  _factsPromise = null;
  _facts = null;
  invalidateSharedGet(CONFIG_URL);
}

/**
 * Walnut's own source checkout (drives the "Fix Walnut" button). null on npm
 * installs / cloud replicas → the button hides.
 */
export function fetchInstallDir(): Promise<string | null> {
  return selectFact(f => f.installDir ?? null, null);
}

/** The first repair on an npm install CLONES a source tree, which flips `source`
 *  from null to a path. `startNotificationFix` calls invalidateSelfRepair() when
 *  its result says `cloned`, so the next card stops promising a clone that
 *  already happened. */
export function fetchSelfRepair(): Promise<SelfRepairInfo | null> {
  return selectFact(f => f.selfRepair ?? null, null);
}
export function invalidateSelfRepair(): void {
  _factsPromise = null;
  invalidateSharedGet(CONFIG_URL);
}

/** Notes vault root (cwd for Claude Code sessions started from /notes). null in cloud mode. */
export function fetchNotesDir(): Promise<string | null> {
  return selectFact(f => f.notesDir ?? null, null);
}

/**
 * Whether the server can hand a local path to the desktop (`open`): macOS
 * console only, false on cloud replicas. Drives whether the file-explorer's
 * right-click menu offers Reveal in Finder / Open in default app.
 */
export function fetchCanRevealLocalFiles(): Promise<boolean> {
  return selectFact(f => f.canRevealLocalFiles === true, false);
}

/**
 * Whether this server has macOS permissions to show (a Mac console, never a
 * replica). null when the server is older than the fact or did not answer:
 * callers keep what they show rather than guess.
 */
export function fetchMacAccess(): Promise<boolean | null> {
  return selectFact(f => typeof f.macAccess === 'boolean' ? f.macAccess : null, null);
}
/** The same fact if already fetched, so a remounting view starts from it. */
export function peekMacAccess(): boolean | null {
  return typeof _facts?.macAccess === 'boolean' ? _facts.macAccess : null;
}

/** A capability a server may offer (src/core/capabilities.ts). */
export type ServerCapability = 'public-door' | 'bridge-door' | 'cloud-exec' | 'backup-leader' | 'host-local-calls' | 'witness-door' | 'plugin-backends' | 'lead-approvals';

/** What an older companion offered before it named its capabilities: all of them. */
const COMPANION_CAPABILITIES: readonly ServerCapability[] = ['public-door', 'bridge-door', 'cloud-exec', 'backup-leader'];

/**
 * Who answered GET /api/config: a replica (its leader is elsewhere) or the leader, and
 * what it offers. A host replica forwards this route to the Mac while the Mac answers,
 * so `replica` is true there only while the replica answers alone; the companion
 * answers it itself, so it reads replica always, as it did when the web asked `cloud`.
 */
export interface ServerRoleFacts {
  replica: boolean;
  capabilities: readonly string[];
}

const LEADER_ROLE_FACTS: ServerRoleFacts = Object.freeze({ replica: false, capabilities: Object.freeze([]) as readonly string[] });

/** Read the facts; a server older than `role` or `serverCapabilities` is read from `cloud`. */
export function roleFactsOf(f: Pick<ServerFacts, 'cloud' | 'role' | 'serverCapabilities'> | null | undefined): ServerRoleFacts {
  if (!f) return LEADER_ROLE_FACTS;
  const replica = f.role === 'replica' || f.role === 'leader' ? f.role === 'replica' : f.cloud === true;
  const capabilities = Array.isArray(f.serverCapabilities)
    ? f.serverCapabilities.filter((c): c is string => typeof c === 'string')
    : f.cloud === true ? COMPANION_CAPABILITIES : [];
  return { replica, capabilities };
}

/**
 * The server's role as of now: the shared GET (dropped on every reconnect), never the
 * page-lifetime facts above, because a host replica's answer changes when it hands the
 * page over (4001/4002) without a reload. `fresh` drops a shared answer first.
 * Errors resolve the leader's facts so the Mac never loses an affordance to a flaky
 * fetch; `strict: true` rejects instead, for a caller that keeps the answer
 * (api/server-role.ts) and must not keep a failure as "the leader".
 */
export function fetchServerRole(opts?: { strict?: boolean; fresh?: boolean }): Promise<ServerRoleFacts> {
  if (opts?.fresh) invalidateSharedGet(CONFIG_URL);
  const p = fetchConfigResponse<ServerFacts>().then(roleFactsOf);
  return opts?.strict ? p : p.catch(() => LEADER_ROLE_FACTS);
}

/** Build identity for the Settings footer line. */
export function fetchBuildInfo(): Promise<BuildInfo | null> {
  return selectFact(f => f.build ?? null, null);
}
/** The build identity if already fetched, so a remounting view never flashes empty. */
export function peekBuildInfo(): BuildInfo | null {
  return _facts?.build ?? null;
}

/**
 * What a save answers: `notices`, words the person must read about it (a credential saved here for
 * a plugin that runs on another machine does not reach it, src/web/routes/config.ts).
 */
export interface ConfigSaveAnswer { ok: boolean; notices?: string[] }

/** A read started before or during the write may predate it: drop it both times. */
export async function updateConfig(config: Partial<Config>): Promise<ConfigSaveAnswer> {
  invalidateSharedGet(CONFIG_URL);
  try {
    return await apiPut<ConfigSaveAnswer>(CONFIG_URL, config);
  } finally {
    invalidateSharedGet(CONFIG_URL);
  }
}

/**
 * The body that writes only `keys` of one section on a server that merges
 * (core/config-section-write.ts). JSON drops `undefined`, so a key set to
 * `undefined` goes as `null`, which removes it.
 */
export function configMergeBody(section: string, keys: Record<string, unknown>): Record<string, unknown> {
  return { [section]: Object.fromEntries(Object.entries(keys).map(([k, v]) => [k, v === undefined ? null : v])) };
}

/**
 * Write some keys of one config section and leave the rest of it alone.
 *
 * A server that says it merges (`configWrites: 'merge'`) gets only these keys,
 * marked, so a sibling another window changed a moment ago is never written back.
 * A replica forwards config writes to a Mac whose version this page does not know,
 * and an older server replaces the whole section: both get the section read fresh
 * with these keys over it (a key set to `undefined` is left out, which removes it).
 */
export async function updateConfigKeys<K extends keyof Config>(
  section: K, keys: Partial<NonNullable<Config[K]>>,
): Promise<{ ok: boolean }> {
  const facts = await serverFacts().catch((): ServerFacts => ({}));
  if (facts.configWrites === 'merge' && facts.role !== 'replica') {
    invalidateSharedGet(CONFIG_URL);
    try {
      return await apiPut<{ ok: boolean }>(CONFIG_URL, configMergeBody(section, keys as Record<string, unknown>), {
        headers: { [CONFIG_MERGE_HEADER]: 'merge' },
      });
    } finally {
      invalidateSharedGet(CONFIG_URL);
    }
  }
  const c = await fetchFreshConfig();
  return updateConfig({ [section]: { ...(c[section] as object | undefined), ...keys } } as Partial<Config>);
}

export interface TestConnectionResult {
  ok: boolean;
  error?: string;
  latencyMs?: number;
  authMethod?: string;
  /** test-provider: the model the call went to. */
  model?: string;
}

export async function testConnection(
  params: {
    bedrock_region?: string;
    bedrock_bearer_token?: string;
    bedrock_access_key?: string;
    bedrock_secret_key?: string;
    bedrock_profile?: string;
    bedrock_credential_export?: string;
  },
): Promise<TestConnectionResult> {
  return apiPost<TestConnectionResult>('/api/config/test-connection', params);
}

export async function fetchAwsProfiles(): Promise<string[]> {
  const res = await apiGet<{ profiles: string[] }>('/api/config/aws-profiles');
  return res.profiles;
}

// ── Multi-provider API ──

export interface ModelEntry {
  id: string;
  provider: string;
  label?: string;
  max_tokens?: number;
  context_window?: number;
}

export interface ProviderStatus {
  api: string;
  base_url?: string;
  status: 'ready' | 'no_key' | 'not_implemented';
  key_hint?: string;
  auto_detected: boolean;
  models: ModelEntry[];
  // bedrock: 'bearer_token' | 'access_keys' | 'profile' | 'credential_process' | 'aws_env' | 'aws_credentials_file' | 'aws_config_file'
  // claude-cli: 'cli_bedrock' | 'cli_vertex' | 'cli_api-key' | 'cli_subscription' | 'cli_unknown' | 'cli_not_installed'
  credential_source?: string;
  // claude-cli: how the CLI signs in, e.g. "Bedrock (us-west-2)" or "your Claude subscription"
  credential_detail?: string;
}

export async function fetchProviders(): Promise<Record<string, ProviderStatus>> {
  const res = await apiGet<{ providers: Record<string, ProviderStatus> }>('/api/config/providers');
  return res.providers;
}

// ── Credential resolution trace (Bedrock transparency panel) ──

export interface CredentialTraceStep {
  step: number;
  owner: 'walnut' | 'claude-code' | 'shell-env' | 'aws-cli';
  source: string;
  location: string;
  checkedFor: string[];
  outcome: 'won' | 'empty' | 'not-reached';
  found?: { method: string; detail?: string; keyHint?: string; value?: string };
}

export interface CredentialTrace {
  steps: CredentialTraceStep[];
  winner: {
    source: string;
    method: string | null;
    detail?: string;
    keyHint?: string;
    profile?: string;
    credentialExportCmd?: string;
    region?: string;
  };
  region: { value: string; source: string };
}

export interface CredentialVerify {
  status: 'valid' | 'invalid' | 'unverifiable' | 'skipped';
  arn?: string;
  account?: string;
  expiration?: string;
  error?: string;
  latencyMs: number;
}

export async function fetchCredentialTrace(verify = false): Promise<{ trace: CredentialTrace; verify?: CredentialVerify }> {
  return apiGet<{ trace: CredentialTrace; verify?: CredentialVerify }>(
    `/api/config/credential-trace${verify ? '?verify=1' : ''}`,
  );
}

export async function testProvider(
  providerName: string,
  providerConfig?: { api: string; api_key?: string; base_url?: string; region?: string; bearer_token?: string },
): Promise<TestConnectionResult> {
  // A local model server may load the model from disk first (tens of seconds for a
  // 30B model): wait past the server's own 180 s deadline, never the 15 s default.
  return apiPost<TestConnectionResult>('/api/config/test-provider', {
    provider_name: providerName,
    provider_config: providerConfig,
  }, { timeoutMs: 190_000 });
}
