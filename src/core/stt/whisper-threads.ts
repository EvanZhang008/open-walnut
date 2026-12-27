import { usableCores } from '../../lib/usable-cores.js';

/** whisper.cpp's own default: at most 4 threads. */
const WHISPER_DEFAULT_THREADS = 4;

/**
 * `-t` for whisper-cli and whisper-server, only where their own default is more than this server's
 * cores: whisper.cpp does not see a container's CPU quota either (lib/usable-cores.ts).
 */
export function whisperThreadArgs(cores = usableCores()): string[] {
  return cores < WHISPER_DEFAULT_THREADS ? ['-t', String(cores)] : [];
}
