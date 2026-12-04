/**
 * Settings > Voice > Dictate in any app: the key that starts and stops the Mac app's dictation
 * from whatever app is in front (desktop/GlobalDictation.swift). Change, then press the new
 * keys. A key Walnut itself answers to is refused here, with who has it (the same table the
 * Keyboard shortcuts rows ask); a key that would break other apps, or one macOS uses, is
 * refused by the app, with why. Either way the old key keeps working. Reset puts
 * Control-Option-Command-D back. The row is the Keyboard shortcuts row (same key caps, same
 * Change and Reset: keyboard/ShortcutChangeControl.tsx), shown only where the Mac app can set the key.
 */
import { useEffect, useState } from 'react';
import { SettingsGroup, SettingsRow } from '../SettingsSection';
import { chordKeys, chordLabel } from '@/keyboard/chords';
import { ShortcutKeys } from '@/keyboard/ShortcutKeys';
import { ShortcutChangeControl } from '@/keyboard/ShortcutChangeControl';
import { chordHolder, overridesNow } from '@/keyboard/shortcut-overrides';
import { useChordRecorder } from '@/keyboard/useChordRecorder';
import { askDictationKey, dictationKeyNow, type DictationKey, type DictationKeyRequest } from '@/utils/dictation-shortcut';
import { log } from '@/utils/log';
import '@/styles/keyboard-shortcuts.css';

const NOT_REGISTERED = 'macOS did not give Walnut this shortcut, so it does not start dictation. Choose another.';
const NOT_SAVED = 'The shortcut could not be changed. Try again.';
const NOT_A_KEY = 'That key cannot be the shortcut. Try a letter, a number key or a function key.';

export function DictationShortcutGroup() {
  // The last answer the page holds draws the row at once; the app's own answer follows.
  const [key, setKey] = useState<DictationKey | null>(dictationKeyNow);
  const [listening, setListening] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!dictationKeyNow()) return;
    let live = true;
    askDictationKey({ op: 'get' })
      .then((k) => { if (live) setKey(k); })
      .catch((err: unknown) => log.warn('dictation-key', 'the Mac app did not say its dictation shortcut', { error: String(err) }));
    return () => { live = false; };
  }, []);

  const ask = (request: DictationKeyRequest) => {
    setListening(false);
    setError(null);
    askDictationKey(request)
      .then((k) => { setKey(k); setError(k.error ?? null); })
      .catch((err: unknown) => {
        log.warn('dictation-key', 'the dictation shortcut was not changed', { op: request.op, error: String(err) });
        setError(NOT_SAVED);
      });
  };

  useChordRecorder(listening, (chord, e) => {
    setListening(false);
    if (!chord) { setError(NOT_A_KEY); return; }
    // The key it already has: nothing to change.
    if (chord === key?.chord && key.registered) return;
    // A key Walnut's own page or menus answer to would stop working there: the app takes a
    // global key before any window sees it.
    const holder = chord === key?.chord ? null : chordHolder(chord, 'mac-app', overridesNow('mac-app'));
    if (holder) { setError(holder); return; }
    ask({ op: 'set', chord, code: e.code });
  }, () => setListening(false));

  if (!key) return null;
  const why = error ?? (key.registered ? null : NOT_REGISTERED);
  const help = listening ? 'Press the new keys. Esc keeps the old ones.'
    : key.isDefault ? 'Press it to start dictating, and again to stop.'
    : `Press it to start dictating, and again to stop. Default: ${chordLabel(key.defaultChord, true)}`;

  return (
    <SettingsGroup heading="Dictate in any app" data-testid="stt-dictation-key">
      <SettingsRow
        className="shortcuts-settings"
        label="Shortcut"
        help={help}
        error={why ?? undefined}
        data-listening={listening ? 'true' : undefined}
        control={
          <ShortcutChangeControl
            keys={<ShortcutKeys row={{ keys: [chordKeys(key.chord, true)] }} />}
            listening={listening}
            what="the dictation shortcut"
            onToggle={() => { setError(null); setListening(!listening); }}
            onReset={key.isDefault ? undefined : () => ask({ op: 'reset' })}
            changeTestId="dictation-key-change"
            resetTestId="dictation-key-reset"
          />
        }
      />
    </SettingsGroup>
  );
}
