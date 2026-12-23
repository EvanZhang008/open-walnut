/**
 * bun scripts/voice/record-voice.ts --daemon          the voice daemon's script as this checkout has it, on stdout
 * bun scripts/voice/record-voice.ts <report.json>     keeps a measurement as scripts/voice/measured.json
 *
 * It refuses numbers made by another version of the daemon or outside the limits. Steps: scripts/voice/README.md.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { STDIN_MAIN_PROLOGUE } from '../../src/core/stt/daemon-source.js';
import { QWEN_TTS_PY, QWEN_TTS_REV } from '../../src/core/tts/qwen-daemon-script.js';
import { outOfLimits, soundSettings, type VoiceReport } from './sound-settings.js';

const arg = process.argv[2];
if (arg === '--daemon') {
  process.stdout.write(STDIN_MAIN_PROLOGUE + QWEN_TTS_PY);
  // The revision is the file's own hash, so an older file left there never passes for this one.
  console.error(`run it as: <the voice's python> daemon.py ${soundSettings().model} 7896 600 $(shasum -a 256 daemon.py | cut -c1-12)`);
} else if (arg) {
  const report = JSON.parse(readFileSync(arg, 'utf8')) as VoiceReport;
  const sound = soundSettings();
  const wrong = outOfLimits(report);
  if (report.rev !== QWEN_TTS_REV) wrong.unshift(`made by daemon ${report.rev}; this checkout's is ${QWEN_TTS_REV}: measure this one`);
  if (report.model !== sound.model) wrong.unshift(`made by ${report.model}, not by the default model ${sound.model}`);
  if (!report.mlxAudio || report.mlxAudio.localeCompare(sound.mlxAudio, 'en', { numeric: true }) < 0) {
    wrong.unshift(`made with mlx-audio ${report.mlxAudio ?? "(unknown: ask with the voice's own Python)"}, not ${sound.mlxAudio} or newer`);
  }
  if (report.cached > 0) wrong.unshift(`${report.cached} sentences are the server's kept audio of an earlier run: ask the daemon itself`);
  if (wrong.length > 0) {
    console.error(`not kept:\n  ${wrong.join('\n  ')}`);
    process.exit(1);
  }
  const file = new URL('./measured.json', import.meta.url);
  writeFileSync(file, `${JSON.stringify({ sound, report }, null, 2)}\n`);
  console.log(`kept in ${file.pathname}`);
} else {
  console.error('usage: record-voice.ts --daemon | <report.json>');
  process.exit(2);
}
