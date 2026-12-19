//! The runtime walnut-net runs on, and the keeper that keeps it reading its sockets while a
//! worker is held in a call that blocks.
//!
//! 2026-12-19, a busy Linux dev host: history reads of its sessions took 2 to 11 s on the link,
//! with 24 ms spent reading the file. iroh's network monitor lists the machine's interfaces over
//! rtnetlink on a worker of this runtime each time an address or a route changes (containers
//! starting and stopping there), and the kernel held that worker for 1.5 to 1.9 s at a time while
//! another process had its routing lock. A tokio worker that leaves its park with one task does
//! not wake another worker, so the other one stayed asleep and nobody read the sockets or ran a
//! timer: every link of this machine stood still as long as the scan was held (kernel stacks of
//! both workers, and a control socket that answered nothing for 2.0 and 2.6 s). More workers alone
//! change nothing: the one that could take over is never woken.
//!
//! The keeper is a plain thread that hands the runtime an empty task every KEEP_EVERY. The task
//! goes through the runtime's shared queue, which wakes a sleeping worker; done with it, that
//! worker parks on the sockets and timers the held one left, and takes the tasks queued behind
//! it. So a held worker costs the others about KEEP_EVERY, and only all WORKERS held at once
//! stop the runtime (a `stall`, counted below). Both are in `status` under `runtime`.
//!
//! Not covered: a task the held worker itself woke just before it was held sits in that worker's
//! own slot, which no other worker takes from, until the hold ends (tokio has no stable switch
//! for the slot). The monitor's scan wakes nothing before it blocks.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering::Relaxed};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use tokio::runtime::{Handle, Runtime};

/// Workers of the runtime: the monitor's scan and the relay actor's can each hold one at the same
/// moment, and the links need one more that is free.
pub(crate) const WORKERS: usize = 4;
/// How often the keeper wakes the runtime: the longest a held worker keeps the others from their sockets.
pub(crate) const KEEP_EVERY: Duration = Duration::from_millis(50);
/// A worker that ran this long without a look at the sockets was held; a runtime that ran
/// nothing this long stalled.
pub(crate) const HELD_AFTER: Duration = Duration::from_millis(250);
/// One log line per kind this often, with the count since.
const LOG_EVERY: Duration = Duration::from_secs(30);
/// A runtime that has run nothing this long says so while it lasts (a stall is counted only once it ends).
const STUCK_AFTER: Duration = Duration::from_secs(5);

/// What the keeper saw: workers held (HELD_AFTER or more between two looks at the sockets: one
/// call that blocks, or tasks back to back), and stalls (its task waited that long for a worker:
/// every worker held, or the process got no CPU).
#[derive(Default)]
pub(crate) struct Kept {
    held: Tally,
    stalls: Tally,
    /// The runtime is gone: the keeper ends.
    gone: AtomicBool,
}

#[derive(Default)]
struct Tally {
    count: AtomicU64,
    worst_ms: AtomicU64,
    last_ms: AtomicU64,
    /// Unix ms of the last one, 0 for none.
    last_at: AtomicU64,
    logged: std::sync::Mutex<Option<(Instant, u64)>>,
}

impl Tally {
    /// Count one of `d`, and say it in the log at most once per LOG_EVERY.
    fn note(&self, d: Duration, msg: &str) {
        let ms = d.as_millis() as u64;
        let count = self.count.fetch_add(1, Relaxed) + 1;
        self.worst_ms.fetch_max(ms, Relaxed);
        self.last_ms.store(ms, Relaxed);
        self.last_at.store(crate::invites::now_ms(), Relaxed);
        let mut logged = self.logged.lock().unwrap_or_else(|e| e.into_inner());
        if logged.is_none_or(|(at, _)| at.elapsed() >= LOG_EVERY) {
            let since = count - logged.map(|(_, n)| n).unwrap_or(0);
            *logged = Some((Instant::now(), count));
            crate::log::warn(msg, json!({"ms": ms, "count": since, "total": count, "worstMs": self.worst_ms.load(Relaxed)}));
        }
    }

    fn json(&self) -> Value {
        let at = self.last_at.load(Relaxed);
        json!({"count": self.count.load(Relaxed), "worstMs": self.worst_ms.load(Relaxed), "lastMs": self.last_ms.load(Relaxed), "lastAt": if at == 0 { Value::Null } else { json!(at) }})
    }
}

impl Kept {
    #[cfg(test)]
    pub(crate) fn held(&self) -> u64 {
        self.held.count.load(Relaxed)
    }

    #[cfg(test)]
    pub(crate) fn stalls(&self) -> u64 {
        self.stalls.count.load(Relaxed)
    }

    fn json(&self) -> Value {
        json!({"workers": WORKERS, "keepEveryMs": KEEP_EVERY.as_millis() as u64, "held": self.held.json(), "stalls": self.stalls.json()})
    }
}

/// The process's runtime, for `status`: the first one kept (a walnut-net has one).
static KEPT: OnceLock<Arc<Kept>> = OnceLock::new();

/// `runtime` in `status`: null on a runtime with no keeper (a test's own).
pub(crate) fn status() -> Value {
    KEPT.get().map(|k| k.json()).unwrap_or(Value::Null)
}

/// The runtime walnut-net runs on: WORKERS workers and its keeper. Every entry point builds its
/// runtime here (tests/providers/net-runtime-keeper.test.ts reads every module for another builder).
pub(crate) fn build() -> std::io::Result<(Runtime, Arc<Kept>)> {
    let rt = tokio::runtime::Builder::new_multi_thread().worker_threads(WORKERS).enable_all().build()?;
    let kept = keep(rt.handle().clone());
    Ok((rt, kept))
}

/// The task the keeper hands the runtime. Dropped without having run, the runtime is gone.
struct Beat {
    kept: Arc<Kept>,
    ran: Arc<AtomicU64>,
    seq: u64,
    asked: Instant,
    done: bool,
}

impl Beat {
    fn run(mut self) {
        self.done = true;
        let waited = self.asked.elapsed();
        // Asked through the shared queue, which wakes a sleeping worker: this long with none to
        // take it means every worker was held (or the whole process waited for a CPU).
        if waited >= HELD_AFTER {
            self.kept.stalls.note(waited, "the runtime ran nothing: no worker was free");
        }
        self.ran.store(self.seq, Relaxed);
    }
}

impl Drop for Beat {
    fn drop(&mut self) {
        if !self.done {
            self.kept.gone.store(true, Relaxed);
        }
    }
}

/// Start the keeper of `handle`'s runtime. It ends with the runtime. A machine that cannot start
/// the thread runs without it, as 0.4.0 did, and says so.
pub(crate) fn keep(handle: Handle) -> Arc<Kept> {
    let kept = Arc::new(Kept::default());
    let _ = KEPT.set(kept.clone());
    let k = kept.clone();
    let started = std::thread::Builder::new().name("walnut-net-keeper".into()).spawn(move || {
        let ran = Arc::new(AtomicU64::new(0));
        let mut seq = 0u64;
        let metrics = handle.metrics();
        let mut busy: Vec<Duration> = (0..metrics.num_workers()).map(|w| metrics.worker_total_busy_duration(w)).collect();
        let mut looked = Instant::now();
        let mut asked = Instant::now();
        let mut said_stuck = false;
        while !k.gone.load(Relaxed) {
            std::thread::sleep(KEEP_EVERY);
            // One beat at a time: a stalled runtime is not handed a pile of them.
            if ran.load(Relaxed) == seq {
                seq += 1;
                asked = Instant::now();
                said_stuck = false;
                let beat = Beat { kept: k.clone(), ran: ran.clone(), seq, asked, done: false };
                handle.spawn(async move { beat.run() });
            } else if !said_stuck && asked.elapsed() >= STUCK_AFTER {
                // A stall is counted when it ends: one that does not end is said here, once.
                said_stuck = true;
                crate::log::warn("the runtime is running nothing: no worker is free", json!({"ms": asked.elapsed().as_millis() as u64}));
            }
            // A worker's busy time is written when it looks at the sockets (its park, and every
            // 61 tasks). One that grew by HELD_AFTER or more, and by more than twice the time
            // since the last look here, ran that long between two of its looks: held.
            let since = looked.elapsed();
            looked = Instant::now();
            for (w, was) in busy.iter_mut().enumerate() {
                let now = metrics.worker_total_busy_duration(w);
                let grew = now.saturating_sub(*was);
                *was = now;
                if grew >= HELD_AFTER && grew >= since * 2 {
                    k.held.note(grew, "a worker ran this long without a look at the sockets");
                }
            }
        }
    });
    if let Err(e) = started {
        crate::log::warn("the runtime keeper did not start: a worker held in a blocking call can stop the links", json!({"error": e.to_string()}));
    }
    kept
}

#[cfg(test)]
mod tests {
    use std::io::{Read, Write};

    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    use super::*;

    /// An echo server on `rt`, and the worst round trip a plain thread measured over `over`.
    fn worst_echo(rt: &Runtime, over: Duration, during: impl FnOnce()) -> Duration {
        let listener = rt.block_on(async { tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap() });
        let addr = listener.local_addr().unwrap();
        rt.spawn(async move {
            while let Ok((mut s, _)) = listener.accept().await {
                tokio::spawn(async move {
                    let mut b = [0u8; 1];
                    while s.read_exact(&mut b).await.is_ok() && s.write_all(&b).await.is_ok() {}
                });
            }
        });
        let mut c = std::net::TcpStream::connect(addr).unwrap();
        c.set_nodelay(true).unwrap();
        let mut one = move || {
            let at = Instant::now();
            c.write_all(b"x").unwrap();
            c.read_exact(&mut [0u8; 1]).unwrap();
            at.elapsed()
        };
        one();
        during();
        let (end, mut worst) = (Instant::now() + over, Duration::ZERO);
        while Instant::now() < end {
            worst = worst.max(one());
            std::thread::sleep(Duration::from_millis(20));
        }
        worst
    }

    /// Hold a worker `d`, woken by a timer `after` on an idle runtime as the monitor's scan is (its debounce).
    fn hold(rt: &Runtime, after: Duration, d: Duration) {
        rt.spawn(async move {
            tokio::time::sleep(after).await;
            std::thread::sleep(d);
        });
    }

    /// The class: whatever call holds workers, while one is free the runtime reads its sockets.
    /// Each hold begins 200 ms after the last, on the worker that reads the sockets by then (timers
    /// that fire together would wake the other workers by themselves). Without the keeper the echo
    /// waits out the hold in every round.
    #[test]
    fn the_sockets_are_read_while_all_but_one_worker_are_held() {
        for held in 1..WORKERS {
            let (rt, kept) = build().unwrap();
            let d = Duration::from_secs(3);
            let worst = worst_echo(&rt, d + Duration::from_millis(500), || (0..held).for_each(|n| hold(&rt, Duration::from_millis(100 + 200 * n as u64), d)));
            assert!(worst < Duration::from_secs(1), "{held} of {WORKERS} workers held {d:?}: an echo waited {worst:?}");
            assert_eq!(kept.stalls(), 0, "a worker was free: no stall");
            // The held workers are seen once they are back (their busy time is written at their park).
            let end = Instant::now() + Duration::from_secs(5);
            while kept.held() == 0 && Instant::now() < end {
                std::thread::sleep(Duration::from_millis(50));
            }
            assert!(kept.held() >= 1, "the hold is counted");
            rt.shutdown_timeout(Duration::from_secs(1));
        }
    }

    #[test]
    fn every_worker_held_is_counted_as_a_stall_and_the_keeper_ends_with_its_runtime() {
        let (rt, kept) = build().unwrap();
        // Each task waits for all the others: every worker is in one at once.
        let all = Arc::new(std::sync::Barrier::new(WORKERS));
        for _ in 0..WORKERS {
            let all = all.clone();
            rt.spawn(async move {
                all.wait();
                std::thread::sleep(Duration::from_millis(800));
            });
        }
        let end = Instant::now() + Duration::from_secs(10);
        while kept.stalls() == 0 && Instant::now() < end {
            std::thread::sleep(Duration::from_millis(50));
        }
        assert_eq!(kept.stalls(), 1, "one stall: {}", kept.json());
        let s = kept.json();
        assert!(s["stalls"]["worstMs"].as_u64().unwrap() >= HELD_AFTER.as_millis() as u64 && s["stalls"]["lastAt"].is_u64(), "{s}");
        assert_eq!(s["workers"], json!(WORKERS));
        rt.shutdown_timeout(Duration::from_secs(1));
        let end = Instant::now() + Duration::from_secs(5);
        while !kept.gone.load(Relaxed) && Instant::now() < end {
            std::thread::sleep(Duration::from_millis(20));
        }
        assert!(kept.gone.load(Relaxed), "the keeper ends once its runtime is gone");
    }
}
