/**
 * What the machine this Walnut server runs on recorded of itself around a check's run: its sleeps and
 * wakes (lib/sleep-ledger.ts, through providers/machine-record.ts) and the spans its event loop starved
 * (machine-starved-ledger.ts). The server reads it for a failed check that waited on this machine
 * (trigger-apply.ts): one that ran here, or whose call to this server failed while the server slept or
 * could not run (2026-12-21: four clouddev checks that read the Mac failed in the minutes after it woke).
 */
import { ownMachineRecord } from '../../providers/machine-record.js';
import { strainWindowStart, type MachineRecord, type StrainSpan } from '../../providers/trigger-check-core.js';
import { starvedEpisodes } from '../machine-starved-ledger.js';

/**
 * Set by the test setup only (tests/setup/sleep-ledger-date-clock.ts): a test machine's own starving says
 * nothing of the check a test runs. Nothing under src/ sets it.
 */
const NO_STARVED_KEY = Symbol.for('open-walnut.test.noMachineStarvedForChecks');
const machineStarved = (): StarvedSpanList => (globalThis as { [k: symbol]: unknown })[NO_STARVED_KEY] === true ? [] : starvedEpisodes();
type StarvedSpanList = readonly StrainSpan[];

/** This machine's record around a run from `fromMs` to `toMs`; `starved` is where its starved episodes come from. */
export function serverMachineRecord(fromMs: number, toMs: number, starved: () => StarvedSpanList = machineStarved): MachineRecord {
  return {
    ...ownMachineRecord(strainWindowStart(fromMs, toMs), toMs),
    // Whole episodes, so a notice names when the starving began and ended.
    starved: starved().filter((e) => e.end >= fromMs && e.start <= toMs),
  };
}
