/** What a move's new host lacks of the old one (setup-diff.ts), and how its room is judged (move-check.ts roomFindings). */
import { describe, expect, it } from 'vitest';
import { setupGaps } from '../../../src/core/transfer/setup-diff.js';
import { roomFindings } from '../../../src/core/transfer/move-check.js';
import { judgeHost } from '../../../src/core/hosts/host-loads.js';
import type { HostSetup } from '../../../src/providers/host-facts-types.js';
import type { HostLoad } from '../../../src/providers/host-facts-core.js';

const full = (): HostSetup => ({
  claude: {
    memory: { sha: 'a', bytes: 10 }, rules: ['tone'], hooks: [{ event: 'Stop', name: 'x.sh' }], plugins: ['p@m'], skills: ['deploy'],
    agents: ['reviewer'], commands: ['ship'], env: ['MY_VAR'], mcp: [{ name: 'chat' }, { name: 'walnut' }], folderMcp: ['local'],
  },
  codex: { memory: { sha: 'c', bytes: 5 }, mcp: ['jira'] },
  logins: { gh: true, aws: false }, tools: ['gh', 'git'],
});

describe('setupGaps', () => {
  it('two hosts set up alike lack nothing', () => {
    expect(setupGaps('claude', full(), full())).toEqual([]);
    expect(setupGaps('codex', full(), full())).toEqual([]);
  });

  // The class, not one member: a part added to HostSetup.claude and never compared fails here.
  it('every part of a Claude Code setup that is gone on the new host is named', () => {
    for (const part of Object.keys(full().claude!) as Array<keyof NonNullable<HostSetup['claude']>>) {
      const to = full();
      (to.claude as Record<string, unknown>)[part] = Array.isArray(to.claude![part]) ? [] : null;
      expect(setupGaps('claude', full(), to), part).toHaveLength(1);
    }
  });

  it('names a missing server and leaves out Walnut\'s own, which every start brings', () => {
    const to = full();
    to.claude!.mcp = [];
    expect(setupGaps('claude', full(), to)).toEqual([{ kind: 'mcp', names: ['chat'], words: 'MCP servers: chat' }]);
  });

  it('other instructions there are said as different, none as missing; more there is no gap', () => {
    const other = full(); other.claude!.memory = { sha: 'b', bytes: 10 };
    expect(setupGaps('claude', full(), other)).toMatchObject([{ kind: 'instructions', state: 'differs' }]);
    const none = full(); none.claude!.memory = null;
    expect(setupGaps('claude', full(), none)).toMatchObject([{ kind: 'instructions', state: 'missing' }]);
    expect(setupGaps('claude', none, full())).toEqual([]);
  });

  it('a part a host did not give is not known, never "nothing missing"', () => {
    const { claude: _c, ...rest } = full();
    expect(setupGaps('claude', full(), rest as HostSetup)).toBeNull();
    expect(setupGaps('claude', rest as HostSetup, full())).toBeNull();
  });
});

describe('roomFindings', () => {
  const GB = 1024 ** 3;
  const load = (over: Partial<HostLoad>): HostLoad => ({
    cpus: 8, load: [1, 1, 1], cpuBusy: 0.1, memTotalBytes: 32 * GB, memAvailBytes: 16 * GB, diskPath: '/', diskFreeBytes: 100 * GB, diskTotalBytes: 200 * GB, at: '', ...over,
  });
  const judge = (over: Partial<HostLoad>, running = 0) => roomFindings(judgeHost('box', 'box', load(over), running, 4), 'box', 3 * GB);
  const codes = (f: ReturnType<typeof roomFindings>) => [f.blockers, f.warnings, f.unknown].map((l) => l.map((x) => x.code));

  it('a host with room has nothing to say', () => { expect(codes(judge({}))).toEqual([[], [], []]); });
  it('no disk left blocks; little disk is said', () => {
    expect(codes(judge({ diskFreeBytes: 100 * 1024 ** 2 }))).toEqual([['disk_full'], [], []]);
    expect(codes(judge({ diskFreeBytes: 2 * GB }))).toEqual([[], ['disk_low'], []]);
    expect(codes(judge({ inodesFree: 10, inodesTotal: 500_000_000 }))).toEqual([['disk_full'], [], []]);
    expect(codes(judge({ inodesFree: 900_000, inodesTotal: 500_000_000 }))).toEqual([[], ['disk_low'], []]);
  });
  it('a busy or full host is said, never a refusal: it was picked by name', () => {
    expect(codes(judge({}, 4))).toEqual([[], ['host_busy'], []]);
    expect(codes(judge({ load: [100, 1, 1] }))).toEqual([[], ['host_busy'], []]);
  });
  it('a load that was not read is unknown', () => {
    expect(codes(roomFindings(judgeHost('box', 'box', undefined, 0, 4, undefined, 'not connected'), 'box', 3 * GB))).toEqual([[], [], ['load_unknown']]);
  });
});
