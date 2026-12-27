/**
 * The `qwen` engine: Qwen3-ASR with whichever runtime this platform runs
 * (qwen-plan.ts). An Apple Silicon Mac uses the MLX daemon with the managed
 * Python env (or the one stt.mlx_python_path names); Linux uses llama-server.
 */

import type { Config } from '../types.js';
import { hostFacts, planQwen, QWEN_MLX_MODEL } from './qwen-plan.js';
import { createMlxEngine } from './engine-mlx.js';
import { createLlamaEngine } from './engine-llama.js';
import { usableCores } from '../../lib/usable-cores.js';
import { getMlxVenvPython } from './setup-mlx.js';
import type { SttEngine } from './types.js';

/**
 * The most threads llama-server gets. They wait for each other at every step of the model, so one
 * that has to share its core holds up all of them. Measured 2026-12-27 on a 48-core Linux server
 * busy with other work, 1.7B on a 13 s take, with no quota: 4 threads 5 s, 8 threads 3 to 6 s,
 * 12 threads 3 to 7 s, 16 threads 4 to 34 s, 24 and 48 threads past the 111 s timeout.
 */
const MAX_LLAMA_THREADS = 8;

type SttSection = NonNullable<Config['stt']>;

export function createQwenEngine(stt: SttSection): SttEngine | null {
  const plan = planQwen(hostFacts());
  if (plan.runtime === 'mlx') {
    const mlx = createMlxEngine({
      pythonPath: stt.mlx_python_path || getMlxVenvPython(),
      model: QWEN_MLX_MODEL,
      port: stt.mlx_port,
      idleTtlMs: stt.mlx_idle_ttl_minutes ? stt.mlx_idle_ttl_minutes * 60_000 : undefined,
    });
    return { ...mlx, name: 'qwen' };
  }
  if (plan.runtime === 'llama') {
    return createLlamaEngine({ size: stt.qwen_size ?? plan.size, target: plan.target, threads: Math.min(MAX_LLAMA_THREADS, usableCores()) });
  }
  return {
    name: 'qwen',
    async isAvailable() { return { available: false, error: plan.reason }; },
    async transcribe() { throw new Error(plan.reason); },
  };
}
