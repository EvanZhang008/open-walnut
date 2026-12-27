/**
 * What the Usage & Costs page shows: dollars first. Two views of one period:
 *
 * - `walnut`: Walnut's own model calls (the Personal AI's chat from its
 *   transcripts, plus every helper call the live tracker records: titles,
 *   parsing, summaries, search, plugins...), by feature, model and day.
 * - `agents`: coding sessions (Claude Code from each host's transcripts, Codex
 *   and OpenCode from their own session records), by engine, model, host,
 *   project and task; optionally for one engine only.
 * - `all`: both added up, the page's default: by agent (each engine, and Walnut
 *   as one more), model, project (Walnut's own calls as "Walnut itself") and host.
 *
 * Every breakdown also carries its lines per day, so a chart can stack them.
 *
 * Every amount is tokens x public list prices, priced per request band with the
 * same price book and `priceBucket` as the model picker's cost line, so the two
 * never disagree. It is an estimate, not an invoice; a request whose model has
 * no price is counted and named, never priced as zero.
 */
import { projectOrInbox } from '../inbox-project.js';
import { ENGINE_FULL_NAMES } from '../agents/engine-names.js';
import { currentPriceSnapshot, ensurePriceBook, priceBookInfo, priceThresholds, resolvePrice, type UserPriceRates } from './price-book.js';
import { DEFAULT_PRICING } from './pricing.js';
import { priceBucket } from './session-cost-pricing.js';
import type { SessionCostBucket } from '../../providers/session-cost-core.js';
import { billedDaysOf, BILLED_DAYS_QUERY, hostBoundsOf, HOST_BOUNDS_QUERY, originKey, ORIGINS_QUERY, originsOf, rollupSumsQuery,
  type CostRollup, type RunOrigin } from './cost-rollup.js';
import { readOffThread, type ReadQuery, type ReadRows } from '../../lib/sqlite-read-worker.js';
import { codexAccount, uniqueDirectoryLabels } from './codex-account.js';
import { engineCaps } from '../agents/engine-registry.js';
import { addPriced, emptyLine, GroupAcc, makePacer, partsOf, REPORTED_KIND, sorted, TokenAcc, WORK_KINDS, workKindOf,
  type Priced, type Sums, type WorkKind } from './cost-report-parts.js';
import type { Database as DatabaseType } from '../../lib/sqlite.js';

export type CostView = 'walnut' | 'agents' | 'all';

export interface CostTokens { input: number; output: number; cacheRead: number; cacheWrite: number }
export interface CostLine { key: string; label: string; costUsd: number; requests: number; tokens: CostTokens; unpriced: number }
/** One account Codex usage went through, direct (billed to the signed-in account) ones first. */
export interface CostAccountLine { key: string; label: string; direct: boolean; costUsd: number; requests: number; outsideRequests: number; tokens: number }
/** Who started the work: Walnut (its sessions and own calls) or something else on a host (a bare `codex exec`, the Codex app). */
export type CostOrigin = 'all' | 'walnut' | 'outside';
export interface CostStartedLine { costUsd: number; requests: number; tokens: number }
/** One day of a task's cost, in the report's time zone. */
export interface CostTaskDay { date: string; costUsd: number; requests: number }
export interface CostTaskLine extends CostLine {
  taskId?: string; sessionId?: string; project: string; hosts: string[]; engines: string[];
  /** The listed tasks only: each day it cost something, oldest first, so the page can sum it by day, week or month. */
  daily?: CostTaskDay[];
}

/** Requests no price could be put on, by model and where they came from (a feature or an engine). */
export interface CostUnpriced { model: string; where: string; requests: number }
export interface CostFold { count: number; costUsd: number; requests: number; tokens: number }

/** A breakdown: its lines by cost, and per day the cost of each line that had any (keyed by line key). */
export interface CostGroup { id: string; heading: string; lines: CostLine[]; daily: { date: string; costs: Record<string, number> }[] }

export interface CostReport {
  view: CostView;
  range: { start: string | null; end: string | null };
  /** Agents only: the one engine counted, null for all of them. */
  engine: string | null;
  /** Agents only: the engines with sessions in the period, whatever `engine` is. */
  engines: { key: string; label: string }[];
  totals: CostLine;
  daily: { date: string; costUsd: number; requests: number }[];
  groups: CostGroup[];
  /** Agents and all: tasks by cost, short sessions folded into `shortSessions`. */
  tasks?: CostTaskLine[];
  moreTasks?: CostFold;
  shortSessions?: CostFold & { lines: CostTaskLine[] };
  /** Codex usage by the account it went through (agents and all), when the period has any with a known account. */
  accounts?: CostAccountLine[];
  /** The one origin counted ('all' counts both). */
  origin: CostOrigin;
  /** What each origin cost in the period, whatever `origin` picks, so the filter shows what it leaves out. */
  started: { walnut: CostStartedLine; outside: CostStartedLine; imported: CostStartedLine };
  unpricedModels: string[];
  unpriced: CostUnpriced[];
  prices: { source: string; asOf?: string };
  /** False while the per-day sums are still being built from past usage. */
  ready: boolean;
  /** Each host's first and last day Walnut holds usage for: what is stored, whatever the transcripts still have. */
  stored?: { host: string; from: string; to: string; imported?: true }[];
}

export interface CostReportDeps {
  rollup: CostRollup;
  db: DatabaseType;
  timeZone: string;
  overrides?: Record<string, UserPriceRates>;
  /** taskId -> title/project as they are now. */
  tasks: (ids: string[]) => Promise<Map<string, { title: string; project: string; routine?: boolean }>>;
  /** Coding session id -> its record, for engine and title when a session has no task. */
  sessions: () => Promise<Map<string, { title?: string; taskId?: string; project?: string; engine?: string; type?: string }>>;
  /** A row's host name as its machine's (another alias of one daemon reads as the machine: collection.ts usageMachines). */
  hostOf?: (host: string) => string;
}

const FEATURE: Record<string, string> = {
  chat: 'Personal AI chat', agent: 'Personal AI (older)', 'agent-cli': 'Personal AI (command line)', subagent: 'Subagents',
  compaction: 'Chat compaction', triage: 'Triage', cron: 'Routines', jev: 'Decision checks', 'task-hook': 'Task overview upkeep',
  'task-search-agent': 'AI task search', plugin: 'Plugins and apps', 'background-review': 'Self-review', heartbeat: 'Heartbeat',
  'image-tool': 'Image reading', perplexity: 'Web search', glm: 'GLM calls', title: 'Titles', 'quick-parse': 'Quick add',
  summary: 'Summaries', organize: 'Organizing sessions', 'commit-message': 'Commit messages', memory: 'Memory upkeep',
  transfer: 'Session transfer', 'routine-draft': 'Routine drafts', 'host-learning': 'Host learning',
  'privacy-check': 'Private task checks',
  'outbound-check': 'Personal-matter checks before a send',
  'ask-check': 'Readability checks of asks before the user sees them',
  'voice-ack': 'Voice mode\'s quick acknowledgement',
  'progress-translate': 'Progress lines translated into the user\'s language',
  'thread-join-check': 'Subject checks of messages joined to a thread by timing',
  // A past kind (removed 2026-12-27): old usage records still carry it.
  'same-ask-meaning': 'Checks that a new ask is not a decision already asked in other words',
  // A past kind (the answered check, removed 2026-12-19): old usage records still carry it.
  'thread-answered-check': 'Checks of whether a reply answers his question',
  'thread-seen-check': 'Checks that his words react to an answer an agent marks seen',
  'thread-readable': 'A readable title and summary of his long or other-language requests (retired)',
  'thread-audit': 'Small-model reads of thread cards (retired)',
  'thread-benchmark': 'Threads benchmark reads of a day\'s threads (retired)',
  'thread-done-check': 'Checks that a Done card holds something for him',
  'reply-language': 'Reply language rewrites',
  drawing: 'Drawing diagrams', reflection: 'Org reflection', avatar: 'Org avatars',
  'voice-accuracy': 'Voice Accuracy judge and clean-up',
};
/** An engine name as a query may carry it (the rollup's own values are lowercase words). */
export const ENGINE_KEY = /^[a-z][a-z0-9-]{0,31}$/;
/** A task this small in the period is a test or a one-off: it is folded into one line. */
const SHORT_REQUESTS = 5, SHORT_USD = 1;
const TOP_TASKS = 25;

export function featureLabel(source: string, agent?: string | null): string {
  if (source === 'plugin' && agent?.startsWith('plugin:')) return `Plugin: ${agent.slice(7)}`;
  return FEATURE[source] ?? source;
}

/** A known engine by its full name (agents/engine-names.ts); any other rollup key as it is. */
export function engineLabel(engine: string): string { return Object.hasOwn(ENGINE_FULL_NAMES, engine) ? (ENGINE_FULL_NAMES as Record<string, string>)[engine] : engine; }

/** Version of a `claude-<family>-<n>[-<n>...]` name, or null for anything else (a dated id included). */
function familyVersion(name: string, family: string): number[] | null {
  const prefix = `claude-${family}-`;
  if (!name.startsWith(prefix)) return null;
  const parts = name.slice(prefix.length).split('-');
  if (!parts.every(p => /^\d{1,3}$/.test(p))) return null;
  return parts.map(Number);
}

function newer(a: number[], b: number[]): boolean {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d) return d > 0;
  }
  return a.length > b.length;
}

/**
 * The model a bare Claude Code alias ("haiku", "sonnet", "opus") stands for: the
 * newest `claude-<alias>-*` the loaded price book knows (built-in table as the
 * fallback). Older tracker rows recorded the alias the call asked for, not the
 * model it ran. Undefined when the word is no family the price book has.
 */
export function aliasModel(raw: string): string | undefined {
  const word = raw.trim().toLowerCase().replace(/(?:\[[^\]]*\])+$/, '');
  if (!/^[a-z]+$/.test(word)) return undefined;
  const names = [...Object.keys(currentPriceSnapshot()?.models ?? {}), ...DEFAULT_PRICING.map(p => p.pattern)];
  let best: { name: string; version: number[] } | undefined;
  for (const name of names) {
    const version = familyVersion(name, word);
    if (version && (!best || newer(version, best.version))) best = { name, version };
  }
  return best?.name;
}

export class CostPricer {
  private cache = new Map<string, ReturnType<typeof resolvePrice> | null>();
  private aliases = new Map<string, string | undefined>();
  readonly unpricedModels = new Set<string>();
  constructor(private readonly thresholds: number[], private readonly overrides?: Record<string, UserPriceRates>) {}

  /** The model a row is priced as: itself, or the model a bare alias stands for. */
  resolve(rawModel: string): string {
    if (!this.aliases.has(rawModel)) {
      // A name the price book already has (a user rate keyed "sonnet") keeps its own price.
      this.aliases.set(rawModel, resolvePrice(rawModel, 'standard', this.overrides) ? undefined : aliasModel(rawModel));
    }
    return this.aliases.get(rawModel) ?? rawModel;
  }

  /** How a model reads on a row: an alias names the model it was priced as. */
  label(rawModel: string): string {
    const resolved = this.resolve(rawModel);
    return resolved === rawModel ? rawModel : `${rawModel} (${resolved})`;
  }

  /** `fallback`: the caller has a reported cost to use instead, so the model is not named as unpriced. */
  price(rawModel: string, band: number, s: Sums, fallback = false): Priced {
    // A request that used no tokens costs nothing whatever its model; there is nothing to price.
    if (!s.input && !s.output && !s.cacheRead && !s.cacheWrite5m && !s.cacheWrite1h) return { ...s, costUsd: 0, unpriced: 0, parts: {} };
    // A 1M-context variant id prices as its base model (its long rate comes from the band).
    const model = this.resolve(rawModel).replace(/-1m$/i, '');
    const speed = /-fast$/.test(model) ? 'fast' : 'standard';
    const key = `${model}\u0000${speed}`;
    if (!this.cache.has(key)) this.cache.set(key, resolvePrice(model, speed, this.overrides) ?? null);
    const resolved = this.cache.get(key);
    const bucket: SessionCostBucket = { model, speed, geo: '', tier: 'standard', band, responses: s.requests,
      input: s.input, output: s.output, cacheRead: s.cacheRead, cacheWrite5m: s.cacheWrite5m, cacheWrite1h: s.cacheWrite1h,
      cacheWrite: 0, webSearches: 0, incomplete: 0, firstAt: '', lastAt: '' };
    const priced = resolved ? priceBucket(bucket, resolved.entry, this.thresholds) : 'no price for this model';
    if (typeof priced === 'string') {
      if (!fallback) this.unpricedModels.add(rawModel);
      return { ...s, costUsd: 0, unpriced: s.requests };
    }
    return { ...s, costUsd: priced.costUsd, unpriced: 0, parts: partsOf(priced.lines) };
  }
}

/** The UTC instant a local calendar day starts, for timestamp-keyed tables. */
export function localDayStartIso(day: string, timeZone: string): string {
  const [y, m, d] = day.split('-').map(Number);
  let guess = Date.UTC(y, m - 1, d);
  // Two passes settle the zone offset, also across a DST change.
  for (let i = 0; i < 2; i++) {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit',
      day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date(guess)).map(p => [p.type, p.value]));
    const shown = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute));
    guess -= shown - Date.UTC(y, m - 1, d);
  }
  return new Date(guess).toISOString();
}

function nextDay(day: string): string {
  const t = Date.parse(`${day}T00:00:00Z`) + 86_400_000;
  return new Date(t).toISOString().slice(0, 10);
}

function bandSql(thresholds: number[]): string {
  const prompt = '(COALESCE(input_tokens,0)+COALESCE(cache_read_input_tokens,0)+COALESCE(cache_creation_input_tokens,0))';
  return thresholds.length ? thresholds.map(t => `(${prompt} > ${Math.floor(t)})`).join(' + ') : '0';
}

/** The statement that reads the live tracker's rows for Walnut's own calls (not coding sessions, not chat: chat comes from transcripts). */
function trackerQuery(thresholds: number[], start: string | undefined, end: string | undefined, timeZone: string): ReadQuery {
  const clauses = ["source NOT IN ('session','chat')"]; const args: string[] = [];
  if (start) { clauses.push('timestamp >= ?'); args.push(localDayStartIso(start, timeZone)); }
  if (end) { clauses.push('timestamp < ?'); args.push(localDayStartIso(nextDay(end), timeZone)); }
  // Grouped by UTC quarter hour, then dated in the local zone (exact for every zone offset in use).
  const quarter = "substr(timestamp,1,14) || printf('%02d', CAST(substr(timestamp,15,2) AS INTEGER) / 15 * 15)";
  return { ifTable: 'usage', args, sql: `SELECT ${quarter} hour, source, agent_id agent, model, ${bandSql(thresholds)} band,
    COUNT(*) requests, SUM(input_tokens) input, SUM(output_tokens) output, SUM(cache_read_input_tokens) cacheRead,
    SUM(cache_creation_input_tokens) cacheWrite5m,
    SUM(CASE WHEN COALESCE(input_tokens,0)+COALESCE(output_tokens,0)+COALESCE(cache_read_input_tokens,0)+COALESCE(cache_creation_input_tokens,0) = 0
      THEN COALESCE(external_cost_usd, cost_usd, 0) ELSE 0 END) costOnly,
    SUM(COALESCE(external_cost_usd, cost_usd, 0)) recorded
    FROM usage WHERE ${clauses.join(' AND ')} GROUP BY 1, source, agent_id, model, band` };
}

/** The tracker's quarter-hour rows, each dated in the report's zone. */
function trackerRowsOf(raw: ReadRows, timeZone: string) {
  const rows = raw as unknown as { hour: string; source: string; agent: string | null; model: string; band: number; requests: number; input: number; output: number;
    cacheRead: number; cacheWrite5m: number; costOnly: number; recorded: number }[];
  const fmt = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
  // A quarter hour repeats for every source and model in it: dated once.
  const dates = new Map<string, string>();
  const dateOf = (hour: string) => { let d = dates.get(hour); if (d === undefined) { d = fmt.format(new Date(`${hour}:00Z`)); dates.set(hour, d); } return d; };
  return rows.map(r => ({ ...r, date: dateOf(r.hour), cacheWrite1h: 0 }));
}

export async function buildCostReport(view: CostView, range: { start?: string; end?: string; engine?: string; origin?: CostOrigin }, deps: CostReportDeps): Promise<CostReport> {
  await ensurePriceBook();
  const thresholds = priceThresholds(deps.overrides);
  deps.rollup.setThresholds(thresholds);
  const ready = deps.rollup.isReady();
  // Every read of the sums and the live tracker's rows, on a worker thread, from one snapshot: they were 260 to 480 ms of
  // the loop thread on the Mac, so nothing below touches those tables, and a failed read throws instead of counting as zero.
  const wantWalnut = view === 'walnut' || view === 'all', wantAgents = view === 'agents' || view === 'all';
  const span = { start: range.start, end: range.end };
  const reads = {
    chat: wantWalnut ? rollupSumsQuery({ ...span, sources: ['chat'], by: ['date', 'host'] }) : null,
    tracker: wantWalnut ? trackerQuery(thresholds, range.start, range.end, deps.timeZone) : null,
    billed: wantWalnut ? BILLED_DAYS_QUERY : null,
    sessions: wantAgents ? rollupSumsQuery({ ...span, sources: ['session'], by: ['date', 'engine', 'host', 'session', 'task', 'agent'] }) : null,
    origins: wantAgents ? ORIGINS_QUERY : null,
    imports: view === 'all' ? rollupSumsQuery({ ...span, sources: ['import'], by: ['date', 'host'] }) : null,
    bounds: HOST_BOUNDS_QUERY,
  };
  const names = Object.keys(reads) as (keyof typeof reads)[];
  const wanted = names.filter(n => reads[n]);
  const answers = await readOffThread(deps.db, wanted.map(n => reads[n]!));
  // The rebuild starts only after this report's snapshot is read: started before, its batched
  // deletes could land inside the worker's snapshot and this report would read half a rollup.
  if (!ready) void deps.rollup.backfill().catch(() => {});
  const rowsOf = (name: keyof typeof reads): ReadRows => answers[wanted.indexOf(name)] ?? [];
  const pace = makePacer();
  const pricer = new CostPricer(thresholds, deps.overrides);
  // One machine, one row: every name of it counts as the machine's.
  const hostOf = deps.hostOf ?? ((host: string) => host);
  const totals = emptyLine('total', 'Total');
  const daily = new Map<string, { date: string; costUsd: number; requests: number }>();
  const groups = new Map<string, GroupAcc>();
  const group = (id: string, heading: string) => {
    const g = groups.get(id) ?? new GroupAcc(id, heading);
    groups.set(id, g); return g;
  };
  const all = view === 'all';
  const tokens = new TokenAcc();
  const unpriced = new Map<string, CostUnpriced>();
  /** Names what could not be priced and where it came from, so the page can say why. */
  const noteUnpriced = (model: string, where: string, p: Priced) => {
    if (!p.unpriced) return;
    const key = `${model}\u0000${where}`;
    const u = unpriced.get(key) ?? { model, where, requests: 0 };
    u.requests += p.unpriced; unpriced.set(key, u);
  };
  /** One priced row: into the total, its day, and each group it names. */
  const originFilter = range.origin === 'walnut' || range.origin === 'outside' ? range.origin : 'all';
  const started = { walnut: { costUsd: 0, requests: 0, tokens: 0 }, outside: { costUsd: 0, requests: 0, tokens: 0 }, imported: { costUsd: 0, requests: 0, tokens: 0 } };
  /** Counts a row unless the origin filter leaves it out; false when it did. */
  const count = (date: string, p: Priced, into: [GroupAcc, string, string][], by: 'walnut' | 'outside' | 'imported' = 'walnut', note?: [string, string]): boolean => {
    const t = started[by];
    t.costUsd += p.costUsd; t.requests += p.requests; t.tokens += p.input + p.output + p.cacheRead + p.cacheWrite5m + p.cacheWrite1h;
    // A bill brought in from outside covers everything on the account: it counts under All only.
    if (originFilter !== 'all' && originFilter !== by) return false;
    if (note) noteUnpriced(note[0], note[1], p);
    addPriced(totals, p);
    if (all) tokens.add(date, p);
    const d = daily.get(date) ?? { date, costUsd: 0, requests: 0 };
    d.costUsd += p.costUsd; d.requests += p.requests; daily.set(date, d);
    for (const [g, key, label] of into) g.add(key, label, date, p);
    return true;
  };
  const engine = view === 'agents' && range.engine && ENGINE_KEY.test(range.engine) ? range.engine : null;
  const report: CostReport = { view, range: { start: range.start ?? null, end: range.end ?? null }, engine, engines: [], totals, daily: [],
    groups: [], unpricedModels: [], unpriced: [], prices: priceBookInfo(), ready, origin: originFilter, started };
  // The whole picture names each model once, as it is priced: an alias row joins its model.
  const modelLine = (raw: string): [string, string] => {
    if (!all) return [raw, pricer.label(raw)];
    const m = shortModel(pricer.resolve(raw));
    return [m, m];
  };

  if (view === 'walnut' || all) {
    const byFeature = group('feature', 'By feature'), byModel = group('model', 'By model');
    const byAgent = group('agent', 'By agent'), byProject = group('project', 'By project'), byHost = group('host', 'By host');
    const byKind = group('kind', 'By kind of work');
    const walnutInto = (model: string, feature: string, featureName: string, host: string): [GroupAcc, string, string][] => {
      const [mk, ml] = modelLine(model);
      return all
        ? [[byAgent, WALNUT_KEY, 'Walnut'], [byModel, mk, ml], [byProject, WALNUT_PROJECT_KEY, WALNUT_PROJECT], [byHost, hostOf(host), hostOf(host)],
          [byKind, 'walnut', WORK_KINDS.walnut], [byFeature, feature, featureName]]
        : [[byFeature, feature, featureName], [byModel, mk, ml]];
    };
    for (const r of rowsOf('chat') as ReturnType<typeof deps.rollup.query>) {
      const p = pricer.price(r.model, r.band, { ...r, requests: r.calls });
      count(r.date, p, walnutInto(r.model, 'chat', featureLabel('chat'), r.host as string), 'walnut', [r.model, featureLabel('chat')]);
    }
    // A helper call on a day a bill covers is inside that bill (they go through the same cloud account; the rare one made on a direct
    // OpenAI account carries no provider in this table, so it is left out with them).
    const billed = billedDaysOf(rowsOf('billed'));
    for (const r of trackerRowsOf(rowsOf('tracker'), deps.timeZone).filter(r => !billed.has(r.date))) {
      await pace();
      let p = pricer.price(r.model, r.band, r, r.recorded > 0);
      // No list price (an internal model), or only an alias whose model then may be older than
      // today's: the cost the call itself reported, when it reported one.
      const aliased = pricer.resolve(r.model) !== r.model;
      if ((p.unpriced || aliased) && r.recorded > 0) p = { ...p, costUsd: r.recorded, unpriced: 0, parts: { [REPORTED_KIND]: r.recorded } };
      else if (r.costOnly > 0) p = { ...p, costUsd: p.costUsd + r.costOnly, unpriced: 0, parts: { ...p.parts, [REPORTED_KIND]: (p.parts?.[REPORTED_KIND] ?? 0) + r.costOnly } };
      const feature = r.source === 'plugin' && r.agent?.startsWith('plugin:') ? `plugin:${r.agent}` : r.source;
      // Walnut's own helper calls run in this server, on the machine it serves from.
      count(r.date, p, walnutInto(r.model, feature, featureLabel(r.source, r.agent), LOCAL_HOST), 'walnut', [r.model, featureLabel(r.source, r.agent)]);
    }
  }
  if (view === 'agents' || all) {
    const rows0 = rowsOf('sessions') as ReturnType<typeof deps.rollup.query>;
    // The engines offered are the period's, so picking one never hides the others from the choice.
    const seen = new Map<string, number>();
    for (const r of rows0) seen.set(r.engine, (seen.get(r.engine) ?? 0) + r.calls);
    report.engines = [...seen].sort((a, b) => b[1] - a[1]).map(([key]) => ({ key, label: engineLabel(key) }));
    const rows = engine ? rows0.filter(r => r.engine === engine) : rows0;
    const sessions = await deps.sessions();
    const origins = originsOf(rowsOf('origins'));
    // A session's origin may be kept under another name of its machine (its rows were stored under one, its look under the other).
    const originOfMachine = new Map<string, RunOrigin>();
    for (const o of origins.values()) originOfMachine.set(originKey(hostOf(o.host), o.sessionId), o);
    const accounts = new Map<string, CostAccountLine>();
    const perTask = new Map<string, { taskId?: string; sessionId: string; lineKey: string; hosts: Set<string>; engines: Set<string>;
      priced: CostLine; folder?: RunOrigin; outside: boolean; days: Map<string, { p: Priced; subagent: boolean; sessionId: string; outside: boolean }[]> }>();
    const byEngine = group(all ? 'agent' : 'engine', all ? 'By agent' : 'By engine'), byModel = group('model', 'By model');
    const byHost = group('host', 'By host'), byKind = group('kind', 'By kind of work');
    for (const r of rows) {
      await pace();
      const p = pricer.price(r.model, r.band, { ...r, requests: r.calls });
      const [mk, ml] = modelLine(r.model);
      const origin = origins.get(originKey(r.host, r.sessionId as string)) ?? originOfMachine.get(originKey(hostOf(r.host), r.sessionId as string));
      const session = sessions.get(r.sessionId as string);
      const taskId = (r.taskId as string | null) ?? session?.taskId ?? undefined;
      // Outside Walnut only when the host's own Codex rollout says no Walnut session ran it. A row with no
      // task or record is not taken for one: Walnut removes the records of deleted tasks, not their usage.
      const outside = !!origin?.outside;
      const into: [GroupAcc, string, string][] = [[byEngine, r.engine, engineLabel(r.engine)], [byModel, mk, ml], [byHost, hostOf(r.host), hostOf(r.host)]];
      if (engineCaps(r.engine).rolloutUsage) {
        const a = codexAccount(origin?.provider);
        into.push([group('account', 'Codex by account'), a.key, a.label]);
        if (originFilter === 'all' || originFilter === (outside ? 'outside' : 'walnut')) {
          const line = accounts.get(a.key) ?? { key: a.key, label: a.label, direct: a.direct, costUsd: 0, requests: 0, outsideRequests: 0, tokens: 0 };
          line.costUsd += p.costUsd; line.requests += p.requests; if (outside) line.outsideRequests += p.requests;
          line.tokens += p.input + p.output + p.cacheRead + p.cacheWrite5m + p.cacheWrite1h;
          accounts.set(a.key, line);
        }
      }
      if (!count(r.date, p, into, outside ? 'outside' : 'walnut', [r.model, engineLabel(r.engine)])) continue;
      // A run Walnut started no session for, with no task directory: one line per folder, not per run.
      const folder = outside && origin && !taskId ? origin : undefined;
      const lineKey = taskId ? `task:${taskId}` : folder ? `dir:${r.host}:${folder.cwd}` : `session:${r.sessionId}`;
      // The line opens the first session seen for it (a task may have several).
      const t = perTask.get(lineKey) ?? { taskId, sessionId: r.sessionId as string, lineKey,
        hosts: new Set<string>(), engines: new Set<string>(), priced: emptyLine(lineKey, ''), days: new Map(), outside, ...(folder ? { folder } : {}) };
      t.hosts.add(hostOf(r.host)); t.engines.add(r.engine); addPriced(t.priced, p);
      const day = t.days.get(r.date) ?? [];
      day.push({ p, subagent: r.agent === 'subagent', sessionId: r.sessionId as string, outside }); t.days.set(r.date, day);
      perTask.set(lineKey, t);
    }
    const tasks = await deps.tasks([...perTask.values()].flatMap(t => t.taskId ? [t.taskId] : []));
    const byProject = group('project', 'By project');
    const dirLabel = uniqueDirectoryLabels([...perTask.values()].flatMap(t => t.folder ? [t.folder.cwd] : []));
    const lines: CostTaskLine[] = [];
    for (const t of perTask.values()) {
      await pace(t.days.size);
      const task = t.taskId ? tasks.get(t.taskId) : undefined;
      const session = !task && t.sessionId ? sessions.get(t.sessionId) : undefined;
      const project = task?.project ?? session?.project ?? '';
      const title = oneLine(task?.title || session?.title || (t.folder ? `${originatorLabel(t.folder.originator)} in ${dirLabel(t.folder.cwd)}`
        : t.taskId ? 'Removed task' : t.outside ? 'Session started outside Walnut' : 'Session without a task'));
      // A project and a routine are known only once the task is read, so their days come from the task's.
      for (const [date, rows] of t.days) {
        for (const { p, subagent, sessionId, outside } of rows) {
          // No project to put an outside run under: its folder stands in.
          if (t.folder && !project) byProject.add(`dir:${t.folder.cwd}`, dirLabel(t.folder.cwd), date, p);
          // One Inbox row, whether a task says `Inbox` or an older one (or no task) says ''.
          else byProject.add(projectOrInbox(project), projectOrInbox(project), date, p);
          const kind: WorkKind = workKindOf({ subagent, routineTask: task?.routine, sessionType: sessions.get(sessionId)?.type, outside });
          byKind.add(kind, WORK_KINDS[kind], date, p);
        }
      }
      lines.push({ ...t.priced, key: t.lineKey, label: title, project, hosts: [...t.hosts], engines: [...t.engines].map(engineLabel),
        ...(t.taskId ? { taskId: t.taskId } : {}), ...(t.sessionId ? { sessionId: t.sessionId } : {}) });
    }
    const ordered = lines.sort((a, b) => b.costUsd - a.costUsd || b.requests - a.requests);
    const short = ordered.filter(l => l.requests <= SHORT_REQUESTS && l.costUsd < SHORT_USD);
    const kept = ordered.filter(l => !(l.requests <= SHORT_REQUESTS && l.costUsd < SHORT_USD));
    report.tasks = kept.slice(0, TOP_TASKS).map(l => ({ ...l, daily: taskDaily(perTask.get(l.key)!.days) }));
    const rest = kept.slice(TOP_TASKS);
    if (rest.length) report.moreTasks = fold(rest);
    if (short.length) report.shortSessions = { ...fold(short), lines: short.slice(0, 50) };
    if (accounts.size) report.accounts = [...accounts.values()].sort((a, b) => Number(b.direct) - Number(a.direct) || b.costUsd - a.costUsd || b.requests - a.requests);
  }
  if (all) {
    // Days before Walnut kept usage, brought in from outside (a provider's usage bill): no
    // sessions, projects or kinds of work behind them, so they are one agent, one project, one kind.
    const byAgent = group('agent', 'By agent'), byModel = group('model', 'By model'), byHost = group('host', 'By host');
    const byProject = group('project', 'By project'), byKind = group('kind', 'By kind of work');
    for (const r of rowsOf('imports') as ReturnType<typeof deps.rollup.query>) {
      const p = pricer.price(r.model, r.band, { ...r, requests: r.calls });
      const [mk, ml] = modelLine(r.model);
      count(r.date, p, [[byAgent, IMPORTED_KEY, IMPORTED_LABEL], [byModel, mk, ml], [byProject, IMPORTED_KEY, IMPORTED_LABEL],
        [byHost, hostOf(r.host as string), hostOf(r.host as string)], [byKind, 'imported', WORK_KINDS.imported]], 'imported', [r.model, IMPORTED_LABEL]);
    }
  }
  const order = all ? ['agent', 'model', 'project', 'host', 'account', 'kind', 'feature']
    : view === 'walnut' ? ['feature', 'model']
    // One engine picked: its "By engine" would be one row saying the total again.
    : [...(engine ? [] : ['engine']), 'model', 'host', 'project', 'account'];
  report.groups = order.flatMap(id => groups.get(id) ? [groups.get(id)!.result()] : []);
  if (all) report.groups.splice(report.groups.findIndex(g => g.id === 'feature'), 0, tokens.result());
  // One line per machine: its names' stored days together.
  const stored = new Map<string, NonNullable<CostReport['stored']>[number]>();
  for (const b of hostBoundsOf(rowsOf('bounds'))) {
    const host = hostOf(b.host), key = `${host}\u0000${b.imported ? 1 : 0}`, had = stored.get(key);
    stored.set(key, had ? { ...had, from: had.from < b.from ? had.from : b.from, to: had.to > b.to ? had.to : b.to } : { ...b, host });
  }
  report.stored = [...stored.values()];
  report.daily = [...daily.values()].sort((a, b) => a.date.localeCompare(b.date));
  // Named from what this period's counted rows could not be priced, so a filter leaves out the others' models.
  report.unpricedModels = [...new Set([...unpriced.values()].map(u => u.model))].sort();
  report.unpriced = [...unpriced.values()].sort((a, b) => b.requests - a.requests);
  return report;
}

const WALNUT_KEY = 'walnut';
const IMPORTED_KEY = 'imported';
const IMPORTED_LABEL = 'Imported';
const WALNUT_PROJECT = 'Walnut itself';
/** Not a name a project can have, so a project called "walnut" never joins Walnut's own calls. */
const WALNUT_PROJECT_KEY = '__walnut__';
const LOCAL_HOST = '__local__';

/** A provider's routing prefix ("global.anthropic.") is not part of the model's name. */
export function shortModel(model: string): string {
  return model.replace(/^(?:[a-z]{2,6}\.)?(?:anthropic|openai|meta|amazon|mistral|deepseek|qwen|google)\./i, '');
}

/** How the person reads who started a Codex run. */
export function originatorLabel(originator: string): string {
  if (originator === 'codex_exec') return 'Codex exec';
  if (originator === 'codex-tui' || originator === 'codex_cli_rs') return 'Codex terminal';
  if (originator === 'codex_vscode') return 'Codex VS Code';
  if (originator === 'walnut-utility') return 'Walnut helper';
  if (originator === 'unknown') return 'Claude Code (older)';
  if (originator === 'imported') return 'Claude Code (imported)';
  // Claude Code sessions: the entrypoint the transcript names.
  if (originator === 'cli') return 'Claude Code terminal';
  if (originator === 'sdk-cli') return 'Claude Code (claude -p)';
  if (originator === 'sdk-ts' || originator === 'sdk-py') return 'Claude SDK';
  if (originator === 'claude-desktop') return 'Claude desktop';
  if (originator === 'mcp') return 'Claude Code (MCP)';
  if (originator === 'local-agent') return 'Claude Code (agent)';
  if (originator === 'remote') return 'Claude Code (remote)';
  if (originator === 'github-action') return 'Claude Code (GitHub action)';
  if (originator.startsWith('claude-')) return `Claude Code (${originator.slice('claude-'.length)})`;
  return originator || 'Codex';
}

/** A task's days as the page reads them: each day's rows summed, cents to four places, oldest first. */
function taskDaily(days: Map<string, { p: Priced }[]>): CostTaskDay[] {
  return [...days].map(([date, rows]) => ({ date,
    costUsd: Math.round(rows.reduce((n, r) => n + r.p.costUsd, 0) * 10_000) / 10_000,
    requests: rows.reduce((n, r) => n + r.p.requests, 0) }))
    .sort((a, b) => a.date.localeCompare(b.date));
}

function fold(rows: CostLine[]): CostFold {
  return { count: rows.length, costUsd: rows.reduce((n, r) => n + r.costUsd, 0), requests: rows.reduce((n, r) => n + r.requests, 0),
    tokens: rows.reduce((n, r) => n + r.tokens.input + r.tokens.output + r.tokens.cacheRead + r.tokens.cacheWrite, 0) };
}

/** A title on one line, short enough for a row (a first prompt can be pages long). */
export function oneLine(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > 120 ? `${flat.slice(0, 119)}…` : flat;
}
