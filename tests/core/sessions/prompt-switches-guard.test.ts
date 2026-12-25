/**
 * Every experiment switch the prompt builder reads synchronously is read from the config before a
 * prompt is built (prompt-inputs.ts readSwitches).
 *
 * 2026-12-01: the Threads rules name what `answered` and `done` mean in one of two wordings, by
 * threads_close_settled (session-context.ts settleNow). Only the leader's status sync set that
 * switch, so in the seconds after each restart, and always on a replica, a prompt was built with
 * the other wording: sessions were told their Threads rules had changed, and back, 21 times in one
 * night, with nothing changed. The same class was reported on 2026-11-24 for the Threads switch.
 *
 * - the class, from the source: each `...Now()` switch read in session-context.ts has its setter
 *   called in readSwitches with that switch's own experiment id, so a NEW switch read there fails
 *   here until it is read with the others;
 * - the reported case: with the switch on in the config and nothing but a prompt build having run,
 *   the switch is read and the switch sync changes nothing. The rules for card lines, the ones a task
 *   gets, name both kinds of done in one wording since 2026-12-24 (thread-rules.ts LINE_FACTS), so
 *   turning this switch changes no word of them either.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { createMockConstants } from '../../helpers/mock-constants.js';
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js';
vi.mock('../../../src/constants.js', () => createMockConstants('walnut-prompt-switches-guard'));
import { WALNUT_HOME } from '../../../src/constants.js';
import { addTask } from '../../../src/core/task-manager.js';
import { updateConfig } from '../../../src/core/config-manager.js';
import { parseInstructions } from '../../../src/core/sessions/instruction-diff.js';
import { buildSessionContext } from '../../../src/core/sessions/session-context.js';
import { noteSettleSwitch } from '../../../src/core/org/thread-settle-run.js';
import { setSettle, settleNow } from '../../../src/core/org/thread-settle.js';
import { LINE_FACTS } from '../../../src/core/org/thread-rules.js';
import type { Config } from '../../../src/core/types.js';

const ROOT = path.resolve(__dirname, '../../..');
const read = (rel: string): string => fsSync.readFileSync(path.join(ROOT, rel), 'utf8');

/**
 * Each switch reader the prompt builder calls: the setter readSwitches must call, and the
 * experiment it reads. A reader missing here is a new member of the class: add it, and its read
 * to prompt-inputs.ts.
 */
const SWITCHES: Record<string, { setter: string; id: string }> = {
  // Threads as a whole: off, no prompt names them (tests/e2e/threads-off.test.ts).
  threadsOnNow: { setter: 'setThreadsOn', id: 'threads' },
  askThreadsNow: { setter: 'setAskThreadsSwitch', id: 'ask_threads' },
  threadsKeptNow: { setter: 'setThreadsKept', id: 'threads_kept_by_walnut' },
  replyTagNow: { setter: 'setReplyTag', id: 'threads_reply_tag' },
  replyIsCardNow: { setter: 'setReplyIsCard', id: 'threads_reply_is_card' },
  cardStreamNow: { setter: 'setCardStream', id: 'threads_card_stream' },
  oneMatterNow: { setter: 'setOneMatter', id: 'threads_one_matter' },
  settleNow: { setter: 'setSettle', id: 'threads_close_settled' },
  briefOffNow: { setter: 'setBriefOff', id: 'brief_off' },
  threadsLayersNow: { setter: 'setThreadsLayers', id: 'threads_layers' },
  followUpJoinsNow: { setter: 'setFollowUpJoins', id: 'threads_followup_joins' },
  // Stage 3d: the line's word on its reply is one sentence of the card rules (session-context.ts withSaid).
  replySaidNow: { setter: 'setReplySaid', id: 'threads_reply_said' },
  // His messages the agent says are one question: one sentence after the one above (thread-rules.ts REQUEST_RULE).
  requestResponseNow: { setter: 'setRequestResponse', id: 'threads_request_response' },
  threadsRequestsNow: { setter: 'setThreadsRequests', id: 'threads_requests' },
  // The card read: while on, the card rules leave out the sentences it catches (thread-rules.ts withCardRead).
  cardFullNow: { setter: 'setCardFull', id: 'threads_card_full' },
};

/** The `...Now` names session-context.ts imports from the org modules, with the module of each. */
function switchReaders(): Array<{ name: string; module: string }> {
  const src = read('src/core/sessions/session-context.ts');
  const out: Array<{ name: string; module: string }> = [];
  for (const m of src.matchAll(/^import \{([^}]+)\} from '\.\.\/org\/([\w-]+)\.js'/gm)) {
    for (const raw of m[1]!.split(',')) {
      const name = raw.trim().split(/\s+as\s+/)[0]!.replace(/^type\s+/, '');
      // Only the ones the builder calls: a name imported for another use is no switch read.
      if (/^[a-z]\w*Now$/.test(name) && new RegExp(`\\b${name}\\(\\)`).test(src)) out.push({ name, module: `src/core/org/${m[2]}.ts` });
    }
  }
  return out;
}

describe('every switch the prompt builder reads is read before a prompt is built', () => {
  const readers = switchReaders();
  const inputs = read('src/core/sessions/prompt-inputs.ts');

  it('finds the switch reads in session-context.ts', () => {
    // The enumeration works: the switches known on 2026-12-01 are all found.
    expect(readers.map((r) => r.name).sort()).toEqual(expect.arrayContaining(Object.keys(SWITCHES).sort()));
  });

  it.each(readers)('$name is set by readSwitches from its own experiment', ({ name, module }) => {
    const known = SWITCHES[name];
    // A new switch read in the prompt builder: name its setter and experiment in SWITCHES.
    expect(known, `${name} (${module}) is read by the prompt builder and is not in SWITCHES`).toBeTruthy();
    expect(inputs).toContain(`${known!.setter}(experimentalEnabled(flags, '${known!.id}'))`);
    // Where the module keeps the switch in an experiment cache, the reader and the setter are that cache's.
    const src = read(module);
    const cache = src.match(new RegExp(`export const ${name} = (\\w+)\\.now\\b`))?.[1];
    if (cache) {
      // Its cache is this experiment's (under its own name or an exported alias, as brief-off.ts keeps it).
      // A kept switch (config-memory.ts) names the same experiment with its option after it.
      expect(src).toMatch(new RegExp(`experimentCache\\('${known!.id}'(, \\{ kept: true \\})?\\)`));
      // The setter is the cache's own, or a function of another module that sets it (ask-threads.ts).
      const own = new RegExp(`export const ${known!.setter} = ${cache}\\.set\\b`).test(src);
      if (!own) expect(inputs).toMatch(new RegExp(`import \\{[^}]*\\b${known!.setter}\\b[^}]*\\} from`));
    }
  });
});

describe('the Threads rules are the same from the first prompt built, whatever the close switch says', () => {
  beforeEach(async () => {
    await fs.rm(WALNUT_HOME, { recursive: true, force: true });
    await fs.mkdir(WALNUT_HOME, { recursive: true });
    // As after a restart: nothing has read the switch yet.
    setSettle(false);
  });

  const threadsRules = async (taskId: string) => parseInstructions((await buildSessionContext(taskId)).systemPrompt).blocks.get('task-threads')!;

  it('with the switch on, before any switch sync ran, the switch is read and the sync changes nothing', async () => {
    await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS, threads_close_settled: true } } as Partial<Config>);
    const { task } = await addTask({ title: 'Stake the tomatoes' });
    const cold = await threadsRules(task.id);
    expect(settleNow()).toBe(true);
    expect(cold.words.join(' ')).toContain(LINE_FACTS.trim());
    // The status sync reads the switch later: the same words, the same version, nothing to tell a session.
    noteSettleSwitch(true);
    const warm = await threadsRules(task.id);
    expect(warm.version).toBe(cold.version);
    expect(warm.words).toEqual(cold.words);
  });

  it('with the switch off, it is read again whatever was read before, and the rules are the same words', async () => {
    await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS, threads_close_settled: true } } as Partial<Config>);
    const { task } = await addTask({ title: 'Stake the tomatoes' });
    const on = await threadsRules(task.id);
    await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS, threads_close_settled: false } } as Partial<Config>);
    // A value left from before (another process's sync, an earlier config).
    setSettle(true);
    const off = await threadsRules(task.id);
    expect(settleNow()).toBe(false);
    // A card line says both kinds of done itself (state= with needs=), so turning the switch tells no session anything.
    expect(off.version).toBe(on.version);
    expect(off.words).toEqual(on.words);
  });
});
