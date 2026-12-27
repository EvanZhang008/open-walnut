/**
 * A local model starts no more threads than the cores this process may use. In a container
 * `os.cpus()` counts the whole machine: on a 48-core box with a 2-core quota the Qwen recognizer ran
 * 48 threads and timed out on a 13 s take (2026-12-27).
 *
 * First the reading of the kernel's files, then every engine that runs a model on the CPU, started
 * for real (stand-in binaries that write down how they were started) on a server with one core.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createMockConstants } from '../helpers/mock-constants.js';
import { optInToVoice } from '../helpers/voice-opt-in.js';
import { toneSpeech } from '../helpers/speech-pcm.js';

vi.mock('../../src/constants.js', () => createMockConstants('walnut-test-model-threads'));

const seen = vi.hoisted(() => ({ cores: 1, sherpa: [] as unknown[] }));
vi.mock('../../src/lib/usable-cores.js', async (original) => ({
  ...await original<typeof import('../../src/lib/usable-cores.js')>(),
  usableCores: () => seen.cores,
}));
vi.mock('sherpa-onnx-node', () => ({
  OfflineRecognizer: class {
    constructor(config: unknown) { seen.sherpa.push(config); }
    createStream() { return { acceptWaveform() {} }; }
    decode() {}
    getResult() { return { text: 'heard' }; }
  },
}));

import { createEngineByName } from '../../src/core/stt/index.js';
import { llamaModelPaths, llamaServerPath } from '../../src/core/stt/llama-runtime.js';
import { pcmToWav } from '../../src/core/stt/wav-segment.js';
import { createEmbedder } from '../../src/lib/hybrid-search/embedder.js';
import type { Config } from '../../src/core/types.js';
import { quotedStrings } from '../helpers/source-literals.js';

const { usableCores } = await vi.importActual<typeof import('../../src/lib/usable-cores.js')>('../../src/lib/usable-cores.js');

const V1_MOUNT = (root: string) => `740 736 0:30 ${root} /sys/fs/cgroup/cpu,cpuacct ro,nosuid master:12 - cgroup cgroup rw,cpu,cpuacct\n`;
const V2_MOUNT = (root: string) => `31 24 0:27 ${root} /sys/fs/cgroup ro,nosuid shared:9 - cgroup2 cgroup rw,nsdelegate\n`;

/** The answer on a 48-core machine whose kernel files are these. */
function coresWith(files: Record<string, string>, opts: { pinned?: number; platform?: NodeJS.Platform } = {}): number {
  return usableCores({
    platform: opts.platform ?? 'linux',
    parallelism: () => opts.pinned ?? 48,
    read: (file) => files[file] ?? null,
  });
}

describe('usableCores', () => {
  const v1 = (quota: string, period = '100000') => ({
    '/proc/self/cgroup': '10:cpuset:/docker/ab\n4:cpu,cpuacct:/docker/ab\n1:name=systemd:/docker/ab\n',
    '/proc/self/mountinfo': V1_MOUNT('/docker/ab'),
    '/sys/fs/cgroup/cpu,cpuacct/cpu.cfs_quota_us': `${quota}\n`,
    '/sys/fs/cgroup/cpu,cpuacct/cpu.cfs_period_us': `${period}\n`,
  });
  const v2 = (max: string) => ({
    '/proc/self/cgroup': '0::/\n',
    '/proc/self/mountinfo': V2_MOUNT('/'),
    '/sys/fs/cgroup/cpu.max': `${max}\n`,
  });

  it.each([
    ['docker --cpus 2, cgroup v1', v1('200000'), 2],
    ['docker --cpus 2, cgroup v2', v2('200000 100000'), 2],
    ['a part of a core is not a thread', v2('250000 100000'), 2],
    ['less than one core is one thread', v2('50000 100000'), 1],
    ['a quota over the machine', v2('9600000 100000'), 48],
    ['no limit, cgroup v1', v1('-1'), 48],
    ['no limit, cgroup v2', v2('max 100000'), 48],
    ['no cgroup files', {}, 48],
  ])('%s', (_name, files, cores) => {
    expect(coresWith(files)).toBe(cores);
  });

  it('takes the tightest quota of the groups above it (a systemd slice over its service)', () => {
    const at = '/sys/fs/cgroup/system.slice';
    expect(coresWith({
      '/proc/self/cgroup': '0::/system.slice/walnut.service\n',
      '/proc/self/mountinfo': V2_MOUNT('/'),
      [`${at}/walnut.service/cpu.max`]: '800000 100000\n',
      [`${at}/cpu.max`]: '300000 100000\n',
    })).toBe(3);
  });

  it('reads the mount itself when the group path is the host\'s, not the container\'s', () => {
    expect(coresWith({ ...v2('200000 100000'), '/proc/self/cgroup': '0::/../../kubepods/pod1/c1\n', '/proc/self/mountinfo': V2_MOUNT('/kubepods/pod1/c1') })).toBe(2);
  });

  it('counts the pinned cores, with a quota or without', () => {
    expect(coresWith(v2('800000 100000'), { pinned: 3 })).toBe(3);
    expect(coresWith(v2('max 100000'), { pinned: 3 })).toBe(3);
  });

  it('is the machine\'s own count off Linux', () => {
    expect(coresWith(v2('200000 100000'), { platform: 'darwin' })).toBe(48);
  });
});

/** Writes its arguments (and the search worker's settings) down, then answers whatever it is asked. */
const STAND_IN = `#!${process.execPath}
const args = process.argv.slice(2);
require('node:fs').appendFileSync(__dirname + '/started.jsonl', JSON.stringify({ args, embed: process.env.HYBRID_SEARCH_EMBED_WORKER_CONFIG }) + '\\n');
const at = args.indexOf('--port');
if (at < 0) console.log('heard');
else require('node:http').createServer((req, res) => {
  if (req.url === '/props') return res.end(JSON.stringify({ model_path: args[args.indexOf('-m') + 1] }));
  req.resume().on('end', () => res.end(JSON.stringify({ text: 'heard', choices: [{ message: { content: 'heard' } }] })));
}).listen(Number(args[at + 1]), '127.0.0.1');
`;

describe('every local model on a server with one core', () => {
  optInToVoice();
  let dir = '';
  let stop: (() => unknown) | undefined;
  const saved = { home: process.env.WALNUT_STT_LLAMA_HOME, port: process.env.WALNUT_STT_LLAMA_PORT };

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'model-threads-'));
    seen.cores = 1;
    seen.sherpa.length = 0;
  });
  afterEach(async () => {
    await stop?.();
    stop = undefined;
    for (const [key, value] of [['WALNUT_STT_LLAMA_HOME', saved.home], ['WALNUT_STT_LLAMA_PORT', saved.port]] as const) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function standIn(file = path.join(dir, 'model-program')): string {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, STAND_IN, { mode: 0o755 });
    return file;
  }
  const started = (file: string) => JSON.parse(fs.readFileSync(path.join(path.dirname(file), 'started.jsonl'), 'utf8').trim().split('\n').at(-1)!) as { args: string[]; embed?: string };
  const threadsArg = (args: string[]) => (args.includes('-t') ? Number(args[args.indexOf('-t') + 1]) : null);

  async function hear(stt: NonNullable<Config['stt']>): Promise<void> {
    const engine = createEngineByName(stt.engine!, stt)!;
    stop = () => engine.shutdown?.();
    await engine.transcribe({ audio: pcmToWav(toneSpeech(1, [], { level: 8000, hz: 220 })).toString('base64'), format: 'wav' });
  }

  /** How each engine that runs a model on the CPU says its threads; null: it leaves the program its own default. */
  const LOCAL: Partial<Record<NonNullable<NonNullable<Config['stt']>['engine']>, () => Promise<number | null>>> = {
    async qwen() {
      process.env.WALNUT_STT_LLAMA_HOME = dir;
      process.env.WALNUT_STT_LLAMA_PORT = String(20_000 + (process.pid % 20_000));
      const bin = standIn(llamaServerPath(dir));
      fs.mkdirSync(path.dirname(llamaModelPaths('0.6B', dir).model), { recursive: true });
      await hear({ engine: 'qwen', qwen_size: '0.6B' });
      return threadsArg(started(bin).args);
    },
    async 'whisper-cpp'() {
      const bin = standIn();
      await hear({ engine: 'whisper-cpp', whisper_cpp_path: bin, whisper_cpp_model: '/model.bin' });
      return threadsArg(started(bin).args);
    },
    async 'whisper-server'() {
      const bin = standIn();
      await hear({ engine: 'whisper-server', whisper_server_path: bin, whisper_server_model: '/model.bin' });
      return threadsArg(started(bin).args);
    },
    async 'sherpa-onnx'() {
      await hear({ engine: 'sherpa-onnx', sherpa_model_dir: dir });
      return (seen.sherpa.at(-1) as { modelConfig: { numThreads: number } }).modelConfig.numThreads;
    },
  };
  /** Run no model on this machine's CPU: a cloud API, and the Mac's GPU. */
  const NOT_ON_THE_CPU = ['openai', 'mlx'];

  it.skipIf(process.platform !== 'linux').each(Object.keys(LOCAL))('%s starts one thread', async (engine) => {
    expect(await LOCAL[engine as keyof typeof LOCAL]!()).toBe(1);
  }, 30_000);

  it.skipIf(process.platform !== 'linux')('with cores to spare, none grows with the machine', async () => {
    seen.cores = 48;
    const counts: Record<string, number | null> = {};
    for (const [engine, run] of Object.entries(LOCAL)) { counts[engine] = await run!(); await stop?.(); }
    expect(counts).toEqual({ qwen: 8, 'whisper-cpp': null, 'whisper-server': null, 'sherpa-onnx': 4 });
  }, 30_000);

  it.each([[1, 1], [16, 2]])('the search model\'s worker on %i cores is given %i threads', async (cores, threads) => {
    seen.cores = cores;
    const worker = standIn(path.join(dir, 'worker.cjs'));
    const embedder = createEmbedder({ modelId: 'none', dims: 4, workerPath: worker }, () => {});
    stop = () => embedder.dispose();
    await embedder.embedQuery('a', 5_000);
    expect(JSON.parse(started(worker).embed!).threads).toBe(threads);
  }, 30_000);

  it('knows every engine the settings offer', () => {
    // A new engine joins LOCAL (its threads follow usableCores) or NOT_ON_THE_CPU.
    const types = fs.readFileSync(new URL('../../src/core/types.ts', import.meta.url), 'utf8');
    const offered = quotedStrings(/^ {4}engine\?: ('qwen'.*);$/m.exec(types)![1]);
    expect([...Object.keys(LOCAL), ...NOT_ON_THE_CPU].sort()).toEqual(offered.sort());
  });

  it('no model code sizes itself by the machine\'s cores', () => {
    const root = new URL('../../src/', import.meta.url).pathname;
    const files = ['core/stt', 'core/tts', 'lib/hybrid-search'].flatMap((d) => (fs.readdirSync(path.join(root, d), { recursive: true }) as string[])
      .filter((f) => f.endsWith('.ts')).map((f) => path.join(d, f)));
    expect(files.length).toBeGreaterThan(50);
    const counting = files.filter((f) => /\bcpus\(\)|availableParallelism|cpu_count|hardwareConcurrency/.test(fs.readFileSync(path.join(root, f), 'utf8')));
    const fixed = files.filter((f) => /intraOpNumThreads: \d/.test(fs.readFileSync(path.join(root, f), 'utf8')));
    expect(fixed).toEqual([]);
    // The machine's size picks which Qwen model fits, not how many threads it runs.
    expect(counting).toEqual(['core/stt/qwen-plan.ts']);
  });
});
