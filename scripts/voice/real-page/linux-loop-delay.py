# Measures the loop linux-loop.sh started: how much later a sound the page plays (sink `spk`) is at the
# microphone (source `mic`), and at what level. Short tone bursts are played into `spk`; one recorder
# listens to `spk` itself, one to `mic`. Each recorder's clock is set by its least delayed chunk, so a
# busy machine adds no delay of its own. Called by `linux-loop.sh measure <folder>` (it sets PULSE_SERVER).
# usage: python3 linux-loop-delay.py [bursts, default 12]      prints one JSON line
import array, json, math, os, subprocess, sys, threading, time

RATE = 48000
BURSTS = int(sys.argv[1]) if len(sys.argv) > 1 else 12
GAP_S, BURST_S, LEVEL = 0.5, 0.01, 0.5
FORMAT = ['--format=s16le', f'--rate={RATE}', '--channels=1', '--raw']


class Recorder:
    """One `parec` on a source: its samples, and when each chunk came (this process's clock)."""

    def __init__(self, source):
        self.proc = subprocess.Popen(['parec', f'--device={source}', '--latency-msec=5', *FORMAT], stdout=subprocess.PIPE, bufsize=0)
        self.data = bytearray()
        self.chunks = []  # (time the chunk was read, samples read so far)
        threading.Thread(target=self.read, daemon=True).start()

    def read(self):
        fd = self.proc.stdout.fileno()
        while True:
            got = os.read(fd, 1 << 16)
            if not got: return
            self.data += got
            self.chunks.append((time.monotonic(), len(self.data) // 2))

    def end(self):
        self.proc.terminate(); self.proc.wait()
        samples = array.array('h'); samples.frombytes(bytes(self.data[: len(self.data) // 2 * 2]))
        # A chunk can only come late, never early: the earliest one says when sample 0 was.
        origin = min(t - n / RATE for t, n in self.chunks) if self.chunks else None
        onsets, quiet_until = [], 0
        for i, x in enumerate(samples):
            if i >= quiet_until and abs(x) > 0.1 * LEVEL * 32767:
                onsets.append(origin + i / RATE); quiet_until = i + int(0.6 * GAP_S * RATE)
        return onsets, (max(abs(x) for x in samples) / 32767 if samples else 0)


speaker, mic = Recorder('spk.monitor'), Recorder('mic')
time.sleep(2)
burst = [int(LEVEL * 32767 * math.sin(2 * math.pi * 1000 * i / RATE)) for i in range(int(BURST_S * RATE))]
quiet = [0] * int((GAP_S - BURST_S) * RATE)
signal = array.array('h', [0] * (RATE // 2) + (burst + quiet) * BURSTS + [0] * (RATE // 2))
subprocess.run(['pacat', '--playback', '--device=spk', '--latency-msec=20', *FORMAT], input=signal.tobytes(), check=True)
time.sleep(1.5)
played, speaker_peak = speaker.end()
heard, mic_peak = mic.end()
delays = []
for t in played:
    after = [h - t for h in heard if -0.02 <= h - t < 0.6 * GAP_S]
    if after: delays.append(round(min(after) * 1000, 1))
delays.sort()
out = {
    'bursts': BURSTS, 'atSpeaker': len(played), 'atMic': len(heard),
    'delayMs': delays[len(delays) // 2] if delays else None, 'minMs': delays[0] if delays else None, 'maxMs': delays[-1] if delays else None,
    'speakerPeak': round(speaker_peak, 3), 'micPeak': round(mic_peak, 3), 'delays': delays,
}
print(json.dumps(out))
sys.exit(0 if delays and mic_peak > 0.5 * speaker_peak else 1)
