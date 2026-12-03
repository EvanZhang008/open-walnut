/**
 * Where a task's first session runs, by load (2026-10-31, the user: "it is overloaded
 * why u keep put it in mac?", "they can load balance we should be able to"). The Mac
 * ran 14 task sessions at load 400 to 800 while clouddev sat idle, because every start
 * took its project's default host (or its lead's) whatever that host was doing.
 *
 * The rule, decided on the leader (one answer for every surface, never a different one
 * per client):
 *   - a start that names a host, a task that already has a session, and Mac-only work
 *     (iOS, the Mac app, the user's screen) are never placed;
 *   - otherwise the host the start would use keeps it while it is under every cap;
 *   - over a cap, the eligible host with the most room takes it, when one is under
 *     every cap; when none is, the start stays where it was (no worse place to go).
 * Caps, weights and slots: hosts/host-loads.ts (hostLoads, the reading every decision here uses).
 *
 * Files first (2026-11-05, hosts/named-paths.ts): a move for load never goes to a host
 * with fewer of the files the task names than the host it leaves, and a file written in
 * a task's own directory (a brief) takes the work to the host that has it, from a host
 * with room too.
 *
 * Work that needs a Mac's tools: hosts/mac-tools-place.ts (it stays on a Mac leader; elsewhere it
 * goes to a Mac host). An automatic start that finds its host full waits in the start queue; a
 * person's own start never does.
 */
import { thisMachine } from '../own-machine.js';
import { log } from '../../logging/index.js';
import { isWorkFile, pathsOnHost, type PathsOnHost } from './named-paths.js';
import { DEFAULT_WEIGHT, hostLoads, LOCAL, placementWeight, type HostLoadView } from './host-loads.js';
import { HERE_TAG_WORDS, macLackSentence, macOnlyReason, macToolsDecision, macToolsMustLeave, macToolsNeed, needsMacTools, NoMacHostError } from './mac-tools-place.js';

export interface PlacementDecision {
  /** The host the start goes to ('' = this Mac, as task-launch-plan spells it). */
  host: string;
  /** Moved off the host the start would have used. */
  moved: boolean;
  from: string;
  reason: string;
  hosts: HostLoadView[];
  /** Moved because the files the task names are there, not on the host it would have used. */
  forFiles?: boolean;
  /**
   * Work whose words alone say it needs a Mac's tools, which no Mac could take now
   * (mac-tools-place.ts): placed as any work, and why it is not on a Mac (macLackSentence).
   */
  noMac?: NoMacHostError;
}

interface FileView {
  /** The named paths some host asked has (the rest name nothing anywhere). */
  needed: string[];
  /** Of those, the files the work reads (named-paths.ts isWorkFile): a task directory's, a document. */
  strong: string[];
  /** How many of `list` a host has. */
  count: (host: string, list: string[]) => number;
  lacks: (host: string, list: string[]) => string[];
}

/**
 * Which hosts have the files a task names (hosts/named-paths.ts). The host the start
 * would use is asked first: when it has them all and room, nothing moves and no other
 * host is asked. Null when no path names a file on any host asked.
 */
async function fileHosts(
  hosts: HostLoadView[], here: HostLoadView, paths: readonly string[],
  check: (host: string, paths: string[]) => Promise<PathsOnHost | null>,
): Promise<FileView | null> {
  if (paths.length === 0) return null;
  const ask = (host: string) => check(host, [...paths]).catch(() => null);
  const own = await ask(here.host);
  // With room, only a work file it lacks (a task directory's, a document) can move the work: no
  // other host is asked otherwise (one it could not be asked about counts as having them all).
  if (here.known && !here.busy && (!own || !own.missing.some(isWorkFile))) return null;
  // A host whose load is unknown is never chosen, so it is not asked either.
  const others = hosts.filter((h) => h.known && h.host !== here.host);
  const answers = new Map<string, PathsOnHost | null>([[here.host, own], ...await Promise.all(others.map(async (h) => [h.host, await ask(h.host)] as const))]);
  // Unasked, the host the start would use may have any of them: all must then be kept.
  const needed = own ? paths.filter((p) => [...answers.values()].some((a) => a?.present.includes(p))) : [...paths];
  if (needed.length === 0) return null;
  // The host the start would use counts as having what it could not be asked about (it
  // keeps the work then); any other host has only what it said it has.
  const has = (host: string, p: string) => {
    const a = answers.get(host);
    return a ? a.present.includes(p) : host === here.host;
  };
  return {
    needed, strong: needed.filter(isWorkFile),
    count: (host, list) => list.filter((p) => has(host, p)).length,
    lacks: (host, list) => list.filter((p) => !has(host, p)),
  };
}

function pathList(paths: string[]): string {
  const shown = paths.slice(0, 3).join(', ');
  return paths.length > 3 ? `${shown} and ${paths.length - 3} more` : shown;
}

/**
 * Where a first start goes. `defaultHost` is what the start would use without
 * placement ('' = this Mac). `eligible` says whether the work can run on a host
 * (the repository can be had there, the engine is installed); `forFiles` is set when
 * the host is asked because it has the task's files (the repository may then be
 * cloned there by the session). `paths` are the files the task names: a move for load
 * never goes to a host with fewer of them, and one in a task's directory that the host
 * the start would use lacks takes the work to a host that has it.
 */
export async function choosePlacement(input: {
  defaultHost: string; text: string; cwd?: string; tags?: readonly string[];
  /** Briefs mentioning a later Mac deploy are not Mac-only work; actual tools still pin them. */
  toolsOnly?: boolean;
  /** `forMac`: asked of a Mac that work needing a Mac's tools goes to (mac-tools-place.ts). */
  eligible?: (host: string, why: { forFiles: boolean; forMac?: boolean }) => Promise<string | null>;
  paths?: readonly string[];
  checkPaths?: (host: string, paths: string[]) => Promise<PathsOnHost | null>;
  /** Why the default host cannot take the work now (asleep, unreachable): it is never kept there. */
  unavailable?: string;
  /** What its launch names (its title and start message): a Mac-only command there is strong (macToolsNeed). */
  launch?: string;
  /** A Mac was looked for already and none could take it (its words alone asked for one): placed by load only. */
  macTried?: boolean;
}): Promise<PlacementDecision | null> {
  const from = input.defaultHost || LOCAL;
  if (input.macTried) return placeByLoad(input, from, true);
  // Work that needs a Mac's tools on a server that is no Mac goes to a Mac that can take it, whatever
  // placement by load says (mac-tools-place.ts). Strong evidence: a Mac or a NoMacHostError (its
  // caller waits or refuses). Words alone: with no Mac, placed as any work, saying why (noMac).
  const need = macToolsMustLeave(from) ? macToolsNeed(input.text, input.cwd, input.tags, input.launch) : null;
  if (!need) return placeByLoad(input, from, false);
  // A `host:local` tag keeps it on the server's own machine, saying what it lacks there.
  if (need.stays) return { host: '', moved: false, from, reason: macLackSentence(need.why, thisMachine(), HERE_TAG_WORDS), hosts: [] };
  try {
    return await macToolsDecision(from, need.why, input.eligible ? (h) => input.eligible!(h, { forFiles: true, forMac: true }) : undefined);
  } catch (err) {
    if (need.strong || !(err instanceof NoMacHostError)) throw err;
    const placed = await placeByLoad(input, from, true);
    return { ...(placed ?? { host: input.defaultHost, moved: false, from, reason: err.message, hosts: [] }), noMac: err };
  }
}

/** choosePlacement by load and files; `macTried`: a Mac was looked for already, so nothing pins the work here as Mac work. */
async function placeByLoad(input: Parameters<typeof choosePlacement>[0], from: string, macTried: boolean): Promise<PlacementDecision | null> {
  if (process.env.WALNUT_PLACE_BY_LOAD === '0') return null;
  const pinned = macTried ? null : input.toolsOnly
    ? (needsMacTools(input.text, input.cwd, input.tags) ? 'it needs this Mac\'s tools' : null)
    : macOnlyReason(input.text, input.cwd, input.tags);
  const { getConfig } = await import('../config-manager.js');
  const config = await getConfig();
  const { pickableHosts } = await import('./joined-twins.js');
  const candidates = [LOCAL, ...pickableHosts(config.hosts ?? {}, config.net, config)
    .filter(([k, h]) => !h.cloud_box && placementWeight(k, config) > 0).map(([k]) => k)];
  if (!candidates.includes(from)) candidates.push(from);
  if (candidates.length < 2) return null;
  const hosts = await hostLoads({ hosts: candidates });
  const here = hosts.find((h) => h.host === from)!;
  // A host that cannot take it reads as busy, whatever its last load reading said.
  if (input.unavailable) {
    here.busy = true;
    here.reasons.push(input.unavailable);
  }
  const name = (h: HostLoadView) => h.label;
  if (pinned) {
    return from === LOCAL ? { host: '', moved: false, from, reason: `stays on ${thisMachine()}: ${pinned}`, hosts } : null;
  }
  const files = await fileHosts(hosts, here, input.paths ?? [], input.checkPaths ?? pathsOnHost);
  const eligible = (h: HostLoadView, forFiles: boolean) => (input.eligible
    ? input.eligible(h.host, { forFiles }).catch((e: unknown) => String(e)) : Promise.resolve(null));
  // A host keeps every named file the host the start would use has (another file there
  // never makes up for one it lacks); the work never goes to a host that does not.
  const fromHas = files ? files.needed.filter((p) => !files.lacks(from, [p]).length) : [];
  const keeps = (h: HostLoadView) => !files || files.lacks(h.host, fromHas).length === 0;
  const canTake = (h: HostLoadView) => h.host !== from && h.known && (h.weight ?? DEFAULT_WEIGHT) > 0;
  const strongLacks = files ? files.lacks(from, files.strong) : [];
  if (files && strongLacks.length) {
    // The host the start would use lacks files the work reads that another host has (a
    // task directory's brief or plan, a document, data): the work goes where they are, even from a host
    // with room, to a host that has every one of them and keeps every file this one has,
    // room first. A busy host with them still beats one without (the work cannot run
    // there); weight 0 never. The host it goes to has every named file this one lacks, not only
    // those (review round 5, Sol: a brief on B and data only on C never goes to B). No such
    // host: it stays (review round 4: a host with only some of them, or none, is never chosen,
    // for its files or for load).
    const lacks = strongLacks;
    const required = files.lacks(from, files.needed);
    const withFiles = hosts.filter((h) => canTake(h) && keeps(h) && files.lacks(h.host, required).length === 0)
      .sort((a, b) => files.count(b.host, lacks) - files.count(a.host, lacks) || files.count(b.host, files.needed) - files.count(a.host, files.needed)
        || Number(a.busy) - Number(b.busy) || b.score - a.score || (a.ownLoadPerCpu ?? a.loadPerCpu ?? 0) - (b.ownLoadPerCpu ?? b.loadPerCpu ?? 0));
    for (const h of hosts) {
      const missing = h === here ? [] : [...files.lacks(h.host, required), ...files.lacks(h.host, fromHas)];
      if (missing.length) h.reasons.push(`it does not have ${pathList(missing)}, which the task names`);
    }
    for (const best of withFiles) {
      const why = await eligible(best, true);
      if (why) { best.reasons.push(`not eligible: ${why}`); continue; }
      const got = lacks.filter((p) => !files.lacks(best.host, [p]).length);
      const reason = `${name(here)} does not have ${pathList(lacks)}, which the task names; ${name(best)} has ${got.length === lacks.length ? (lacks.length > 1 ? 'them' : 'it') : pathList(got)}`
        + ` (load ${best.load1} on ${best.cpus} CPUs, ${best.running} of ${best.runningLimit} sessions in a turn${best.busy ? `; busy: ${best.reasons.join('; ')}` : ''})`;
      log.session.info('placement: a start goes to the host with its files', { from, to: best.host, reason });
      return { host: best.host === LOCAL ? '' : best.host, moved: true, from, reason, hosts, forFiles: true };
    }
    return { host: input.defaultHost, moved: false, from, reason: `${name(here)} does not have ${pathList(lacks)}, which the task names, and no host that has ${required.length > 1 ? 'every file it lacks' : 'it'} and every file it has can take the work; it stays`, hosts };
  }
  const enoughFiles = keeps;
  if (files && here.busy) {
    for (const h of hosts) {
      if (h !== here && !keeps(h)) h.reasons.push(`it does not have ${pathList(files.lacks(h.host, fromHas))}, which the task names`);
    }
  }
  if (!input.unavailable && (!here.busy || !here.known)) {
    return { host: input.defaultHost, moved: false, from, reason: here.known ? `${name(here)} has room` : `${name(here)}'s load is unknown; it stays there`, hosts };
  }
  // Weight 0 ("never") is no place to go; the Mac stays a candidate only above it.
  // A host without the files the task names (that the start's own host has) never is.
  const others = hosts.filter((h) => h.host !== from && !h.busy && (h.weight ?? DEFAULT_WEIGHT) > 0 && h.score > 0 && enoughFiles(h)).sort((a, b) => b.score - a.score);
  // Hosts with room that cannot take it, said in the reason (review round 6: "no other host has
  // room" read as every host full when one had room but no checkout).
  const cannot: string[] = [];
  for (const best of others) {
    const why = await eligible(best, false);
    if (why) { best.reasons.push(`not eligible: ${why}`); cannot.push(`${name(best)} has room but ${why}`); continue; }
    const reason = `${name(here)} is overloaded (${here.reasons.join('; ')}); ${name(best)} has room `
      + `(load ${best.load1} on ${best.cpus} CPUs, ${best.running} of ${best.runningLimit} sessions in a turn`
      + `${best.diskFreeBytes != null ? `, ${(best.diskFreeBytes / 1024 ** 3).toFixed(0)} GB free` : ''})`;
    log.session.info('placement: a start goes to another host', { from, to: best.host, reason });
    return { host: best.host === LOCAL ? '' : best.host, moved: true, from, reason, hosts };
  }
  const rest = cannot.length ? `; ${cannot.join('; ')}` : ', and no other host has room';
  return { host: input.defaultHost, moved: false, from, reason: `${name(here)} is overloaded (${here.reasons.join('; ')})${rest}`, hosts };
}
