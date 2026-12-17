import { EXPERIMENTAL_FEATURES, EVERY_EXPERIMENT, everyExperimentOn, experimentalEnabled, experimentSummary, needsThreads, THREADS_EXPERIMENT, threadsExperimentOn, type Config } from '@open-walnut/core';
import { SettingsGroup, SettingsRow, SettingsSection } from '../SettingsSection';
import { ToggleSwitch } from '../inputs/ToggleSwitch';
import { useOptimisticSetting } from '../inputs/useOptimisticSetting';
import { useSerialSave, type OnSave } from './GeneralSection';
import { setHiddenPartsEngine, useHiddenPartsEngine } from '@/hooks/useHiddenPartsEngine';

/**
 * One switch: `key` is an experiment's id, or EVERY_EXPERIMENT for the switch over all of them.
 * Its help is one short line; an experiment's full description, when longer, is the row's hover
 * (2026-11-22 audit: forty rows of three-line paragraphs made the page a wall of text).
 */
function ExperimentalRow({ label, help, more, flagKey, value, save }: {
  label: string; help: string; more?: string; flagKey: string; value: boolean;
  save: (key: string, enabled: boolean) => Promise<unknown>;
}) {
  const rowKey = `experimental.${flagKey}`;
  const setting = useOptimisticSetting(value, (enabled) => save(flagKey, enabled), { rowKey });
  const id = `experimental-${flagKey}`;
  return <SettingsRow label={label} help={help} title={more} htmlFor={id} error={setting.error}
    control={<ToggleSwitch id={id} checked={setting.value} busy={setting.busy} onChange={setting.set} />} />;
}

/**
 * Under "Hidden parts shown in session chats", while it is on: everything, or only what Walnut
 * hides (2026-12-05, the user: a setting that picks, everything by default). Its own write
 * (`ui.hidden_parts_engine`), read by every chat row.
 */
function HiddenPartsEngineRow() {
  const on = useHiddenPartsEngine();
  return <SettingsRow indent label="The engine's own lines too" htmlFor="hidden-parts-engine" data-testid="experimental-hidden-parts-engine"
    help="On: the engine's own lines show too (a turn's duration, hook summaries). Off: only what Walnut hides."
    control={<ToggleSwitch id="hidden-parts-engine" checked={on} onChange={(v) => setHiddenPartsEngine(v)} />} />;
}

export function ExperimentalSection({ config, onSave }: { config: Config; onSave: OnSave }) {
  const save = useSerialSave(config, onSave);
  const write = (key: string, enabled: boolean) =>
    save((c) => {
      const next = { ...c.experimental, [key]: enabled };
      // Threads read on only through another switch (Every experiment on, or one of their experiments)
      // stay his choice when that switch goes off: written down, so they never leave without his word.
      const pin = key !== THREADS_EXPERIMENT && threadsExperimentOn(c.experimental) && !threadsExperimentOn(next);
      return { experimental: pin ? { ...next, [THREADS_EXPERIMENT]: true } : next };
    }, { rowKey: `experimental.${key}` });
  const threadsOn = threadsExperimentOn(config.experimental);
  return <SettingsSection id="experimental" title="Experimental">
    {/* A builder's switch in a small group of its own, so the experiments stay the page (2026-11-22 audit). */}
    <SettingsGroup heading="For people who build or test Walnut" data-testid="experimental-builders">
      <ExperimentalRow label="Every experiment on" flagKey={EVERY_EXPERIMENT}
        help="Turns on every experiment, new ones too, except ones you switch off below and ones that copy your data or move sessions."
        value={everyExperimentOn(config.experimental)} save={write} />
    </SettingsGroup>
    <SettingsGroup>
      {EXPERIMENTAL_FEATURES.flatMap((feature) => {
        // An experiment of Threads does nothing while Threads are off (the switch named Threads): its row waits with them.
        if (needsThreads(feature.id) && !threadsOn) return [];
        const on = experimentalEnabled(config.experimental, feature.id);
        const row = <ExperimentalRow key={feature.id} label={feature.name}
          help={experimentSummary(feature)} more={experimentSummary(feature) === feature.description ? undefined : feature.description}
          flagKey={feature.id} value={on} save={write} />;
        return feature.id === 'chat_hidden_parts' && on ? [row, <HiddenPartsEngineRow key="hidden-parts-engine" />] : [row];
      })}
    </SettingsGroup>
  </SettingsSection>;
}
