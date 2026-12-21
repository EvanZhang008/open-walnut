//! The built walnut-net as a Walnut server runs it, one process per case, in relayMode none with no
//! members (nothing leaves the machine): a lease that runs out ends it, a hold keeps it, a second
//! one refuses to run beside it, `hello` says what it is, and started the way today's servers start
//! it (`--exit-on-stdin-eof`, no lease) nothing new is on.
//!
//! 2026-12-11: each production restart stopped walnut-net (15 that day) and dropped every host
//! link for about 8 s; the lease is what lets a later server keep it running across a restart.

use std::io::{BufRead, BufReader, Write};
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdout, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use sha2::{Digest, Sha256};

const BIN: &str = env!("CARGO_BIN_EXE_walnut-net");

struct Dir(PathBuf);

impl Dir {
    fn new() -> Self {
        // Short: a unix socket path must fit sockaddr_un.
        let d = std::env::temp_dir().join(format!("wnl-{}-{}", std::process::id(), rand::random::<u32>()));
        std::fs::create_dir_all(&d).unwrap();
        let cfg = json!({
            "version": 1, "relayMode": "none", "bindPort": 0, "members": [],
            "key": d.join("net.key"), "daemonPortFile": d.join("daemon.port"), "control": d.join("ctl.sock"),
        });
        std::fs::write(d.join("config.json"), format!("{cfg}\n")).unwrap();
        Dir(d)
    }
    fn config(&self) -> PathBuf {
        self.0.join("config.json")
    }
    fn control(&self) -> PathBuf {
        self.0.join("ctl.sock")
    }
    fn running(&self) -> PathBuf {
        self.0.join("running.json")
    }
}

impl Drop for Dir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// A walnut-net child; its stderr (the log) is kept line by line, and it is killed if a test ends early.
struct Net {
    child: Child,
    stdout: Option<BufReader<ChildStdout>>,
    log: Arc<Mutex<String>>,
    reader: Option<std::thread::JoinHandle<()>>,
}

impl Net {
    fn start(dir: &Dir, extra: &[&str]) -> Net {
        let mut child = Command::new(BIN)
            .arg("run")
            .arg("--config")
            .arg(dir.config())
            .args(extra)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        let log = Arc::new(Mutex::new(String::new()));
        let err = BufReader::new(child.stderr.take().unwrap());
        let sink = log.clone();
        let reader = Some(std::thread::spawn(move || {
            for line in err.lines().map_while(Result::ok) {
                let mut l = sink.lock().unwrap();
                l.push_str(&line);
                l.push('\n');
            }
        }));
        let stdout = Some(BufReader::new(child.stdout.take().unwrap()));
        Net { child, stdout, log, reader }
    }

    /// Its ready line.
    fn ready(&mut self) -> Value {
        let mut line = String::new();
        self.stdout.as_mut().unwrap().read_line(&mut line).unwrap();
        serde_json::from_str(&line).unwrap_or_else(|e| panic!("not a ready line ({e}): {line:?} log: {}", self.log()))
    }

    fn log(&self) -> String {
        self.log.lock().unwrap().clone()
    }

    /// Its whole log, once it ended (the reader has seen stderr close).
    fn final_log(&mut self) -> String {
        if let Some(r) = self.reader.take() {
            let _ = r.join();
        }
        self.log()
    }

    fn pid(&self) -> u32 {
        self.child.id()
    }

    /// Its exit code once it ended within `within`; None while it still runs.
    fn exited_within(&mut self, within: Duration) -> Option<i32> {
        let end = Instant::now() + within;
        loop {
            if let Some(st) = self.child.try_wait().unwrap() {
                return Some(st.code().unwrap_or(-1));
            }
            if Instant::now() >= end {
                return None;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
    }
}

impl Drop for Net {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn op(control: &Path, req: Value) -> Value {
    let mut s = UnixStream::connect(control).unwrap();
    s.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
    s.write_all(format!("{req}\n").as_bytes()).unwrap();
    let mut line = String::new();
    BufReader::new(s).read_line(&mut line).unwrap();
    serde_json::from_str(&line).unwrap()
}

/// The `ts` (ms, walnut-net's own clock) of its first log line with this `msg`.
fn logged_at(log: &str, msg: &str) -> Option<u64> {
    log.lines().filter_map(|l| serde_json::from_str::<Value>(l).ok()).find(|v| v["msg"] == json!(msg)).and_then(|v| v["ts"].as_u64())
}

fn sha256_of(path: &str) -> String {
    Sha256::digest(std::fs::read(path).unwrap()).iter().map(|b| format!("{b:02x}")).collect()
}

#[test]
fn a_leased_walnut_net_that_no_server_holds_ends_by_itself_and_takes_its_running_file_with_it() {
    let dir = Dir::new();
    let mut net = Net::start(&dir, &["--lease-secs", "3"]);
    let ready = net.ready();
    assert_eq!(ready["protocol"], json!(5));
    // What a later server reads to know it: this process, this binary.
    let running: Value = serde_json::from_str(&std::fs::read_to_string(dir.running()).unwrap()).unwrap();
    assert_eq!(running["pid"], json!(net.pid()));
    assert_eq!(running["binary"]["sha256"], json!(sha256_of(BIN)));
    assert_eq!(running["leaseSecs"], json!(3));
    assert_eq!(running["control"], json!(dir.control().display().to_string()));
    // No hold: it ends at its lease, not before, with exit 0, and leaves nothing behind. When is
    // read from its own log (its clock), so a test thread late on a loaded host proves nothing either way.
    let code = net.exited_within(Duration::from_secs(30)).unwrap_or_else(|| panic!("still running 30 s into a 3 s lease: {}", net.log()));
    let log = net.final_log();
    assert_eq!(code, 0, "{log}");
    assert!(log.contains("its lease ran out"), "{log}");
    // The ready line is logged just after the lease starts, so a little under 3 s is still on time.
    let (up, down) = (logged_at(&log, "walnut-net ready").unwrap(), logged_at(&log, "stopping").unwrap());
    assert!(down - up >= 2500, "ended {} ms after ready on a 3 s lease: {log}", down - up);
    assert!(!dir.running().exists(), "running.json stays after it ended");
    assert!(!dir.control().exists(), "the control socket stays after it ended");
}

#[test]
fn holds_keep_a_leased_walnut_net_running_past_its_lease() {
    let dir = Dir::new();
    let mut net = Net::start(&dir, &["--lease-secs", "5"]);
    net.ready();
    // Held every half second for three leases' worth of time.
    let end = Instant::now() + Duration::from_secs(15);
    while Instant::now() < end {
        let held = op(&dir.control(), json!({"op": "hold"}));
        assert_eq!(held["ok"], json!(true));
        assert_eq!(held["lease"]["secs"], json!(5));
        assert!(held["lease"]["leftMs"].as_u64().unwrap() > 4000, "{held}");
        std::thread::sleep(Duration::from_millis(500));
        assert_eq!(net.exited_within(Duration::ZERO), None, "a held walnut-net ended: {}", net.log());
    }
    // The holds stop: it ends one lease later.
    assert_eq!(net.exited_within(Duration::from_secs(30)), Some(0), "{}", net.log());
    let log = net.final_log();
    assert!(log.contains("its lease ran out"), "{log}");
}

/// Sends a signal to a process by pid (SIGSTOP and SIGCONT here).
fn signal(pid: u32, sig: i32) {
    // SAFETY: kill(2) with a pid this test started and still holds as a child.
    assert_eq!(unsafe { libc::kill(pid as i32, sig) }, 0, "kill {sig} {pid}");
}

/// Waits up to `within` for a log line with one of these `msg`s; the first one seen.
fn first_logged(net: &Net, msgs: &[&str], within: Duration) -> Option<String> {
    let end = Instant::now() + within;
    loop {
        let log = net.log();
        let seen = log.lines().filter_map(|l| serde_json::from_str::<Value>(l).ok()).find_map(|v| msgs.iter().find(|m| v["msg"] == json!(m)).map(|m| m.to_string()));
        if seen.is_some() || Instant::now() >= end {
            return seen;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
}

const GRACE: &str = "the lease ran out while this process could not watch it (a sleep, or it was stopped): it waits one more lease for a hold";

#[test]
fn a_lease_that_ran_out_while_the_process_could_not_run_waits_one_more_lease_for_a_hold() {
    // 2026-12-21: a hibernation counted 98 s on tokio's clock, the 45 s lease ran out at the wake
    // while its server was alive, and every host link waited about 50 s. A stopped process is the
    // same to the lease: its time ran, nobody could hold it, and the timer fires late.
    // A 5 s lease stopped for 10 s: the test thread has 5 s to stop it after its hold, and the
    // timer is at least 5 s late at the resume, both wide margins on a loaded host.
    let dir = Dir::new();
    let mut net = Net::start(&dir, &["--lease-secs", "5"]);
    net.ready();
    assert_eq!(op(&dir.control(), json!({"op": "hold"}))["ok"], json!(true));
    signal(net.pid(), libc::SIGSTOP);
    std::thread::sleep(Duration::from_secs(10));
    signal(net.pid(), libc::SIGCONT);
    // At the resume it does not stop: it waits one more lease.
    let seen = first_logged(&net, &[GRACE, "stopping"], Duration::from_secs(20));
    assert_eq!(seen.as_deref(), Some(GRACE), "{}", net.log());
    // A server that is still there holds again, and it keeps running.
    assert_eq!(net.log().matches(GRACE).count(), 1, "one grace for one stop: {}", net.log());
    let held = op(&dir.control(), json!({"op": "hold"}));
    assert_eq!(held["ok"], json!(true), "{held}");
    assert!(held["lease"]["leftMs"].as_u64().unwrap() > 4000, "{held}");
    assert_eq!(net.exited_within(Duration::ZERO), None, "{}", net.log());
    // No server holds after that: it ends one lease later, as before.
    assert_eq!(net.exited_within(Duration::from_secs(30)), Some(0), "{}", net.log());
    let log = net.final_log();
    assert!(log.contains("its lease ran out"), "{log}");
}

#[test]
fn a_lease_that_ran_out_while_stopped_and_is_never_held_again_still_ends() {
    let dir = Dir::new();
    let mut net = Net::start(&dir, &["--lease-secs", "5"]);
    net.ready();
    signal(net.pid(), libc::SIGSTOP);
    std::thread::sleep(Duration::from_secs(10));
    signal(net.pid(), libc::SIGCONT);
    assert_eq!(first_logged(&net, &[GRACE, "stopping"], Duration::from_secs(20)).as_deref(), Some(GRACE), "{}", net.log());
    // Nobody holds: it ends one lease after the grace began, never sooner.
    assert_eq!(net.exited_within(Duration::from_secs(30)), Some(0), "{}", net.log());
    let log = net.final_log();
    let (grace, down) = (logged_at(&log, GRACE).unwrap(), logged_at(&log, "stopping").unwrap());
    assert!(down - grace >= 4500, "ended {} ms after the grace on a 5 s lease: {log}", down - grace);
}

#[test]
fn hello_says_its_version_protocol_binary_config_and_lease() {
    let dir = Dir::new();
    let mut net = Net::start(&dir, &["--lease-secs", "30"]);
    net.ready();
    let hello = op(&dir.control(), json!({"op": "hello"}));
    assert_eq!(hello["ok"], json!(true));
    assert_eq!(hello["version"], json!(env!("CARGO_PKG_VERSION")));
    assert_eq!(hello["protocol"], json!(5));
    assert_eq!(hello["pid"], json!(net.pid()));
    assert_eq!(hello["binary"]["sha256"], json!(sha256_of(BIN)), "the binary it runs");
    let cfg_hash: String = Sha256::digest(std::fs::read(dir.config()).unwrap()).iter().map(|b| format!("{b:02x}")).collect();
    assert_eq!(hello["configSha256"], json!(cfg_hash), "the config it runs");
    assert_eq!(hello["lease"]["secs"], json!(30));
    let left = hello["lease"]["leftMs"].as_u64().unwrap();
    assert!(left > 25_000 && left <= 30_000, "{hello}");
}

#[test]
fn a_second_walnut_net_refuses_to_run_beside_a_live_one() {
    let dir = Dir::new();
    let mut first = Net::start(&dir, &["--lease-secs", "30"]);
    first.ready();
    let mut second = Net::start(&dir, &["--lease-secs", "30"]);
    let code = second.exited_within(Duration::from_secs(15)).unwrap_or_else(|| panic!("a second walnut-net runs beside the first: {}", second.log()));
    let log = second.final_log();
    assert_ne!(code, 0);
    assert!(log.contains("another walnut-net already runs"), "{log}");
    // The first is untouched: it answers, and running.json still names it.
    assert_eq!(op(&dir.control(), json!({"op": "hello"}))["pid"], json!(first.pid()));
    let running: Value = serde_json::from_str(&std::fs::read_to_string(dir.running()).unwrap()).unwrap();
    assert_eq!(running["pid"], json!(first.pid()));
    assert_eq!(first.exited_within(Duration::ZERO), None);
}

/// Today's Walnut servers (net-core.ts) start it with `--exit-on-stdin-eof` and no lease, and end
/// it by closing its stdin (a server that went away) or with SIGTERM: they must see no change.
#[test]
fn started_the_way_todays_servers_start_it_nothing_new_is_on() {
    let dir = Dir::new();
    let mut net = Net::start(&dir, &["--exit-on-stdin-eof"]);
    net.ready();
    // No lease: no running.json, hello says none, a hold is only answered, and it does not end by itself.
    assert!(!dir.running().exists());
    let hello = op(&dir.control(), json!({"op": "hello"}));
    assert_eq!(hello["lease"], Value::Null);
    assert_eq!(op(&dir.control(), json!({"op": "hold"})), json!({"ok": true, "lease": null}));
    assert_eq!(net.exited_within(Duration::from_secs(4)), None, "ended with no lease: {}", net.log());
    // The server goes away: its stdin closes and it ends, as before.
    drop(net.child.stdin.take());
    assert_eq!(net.exited_within(Duration::from_secs(10)), Some(0), "{}", net.log());
    let log = net.final_log();
    assert!(log.contains("stdin closed"), "{log}");
    assert!(!dir.control().exists());

    // And a SIGTERM (a server's stop) ends it as before.
    let mut net = Net::start(&dir, &["--exit-on-stdin-eof"]);
    net.ready();
    assert!(!dir.running().exists());
    // SAFETY: kill(2) on our own child's pid.
    assert_eq!(unsafe { libc::kill(net.pid() as i32, libc::SIGTERM) }, 0);
    assert_eq!(net.exited_within(Duration::from_secs(10)), Some(0), "{}", net.log());
    let log = net.final_log();
    assert!(log.contains("SIGTERM"), "{log}");
}

#[test]
fn a_bad_lease_is_refused_before_anything_starts() {
    let dir = Dir::new();
    for bad in [&["--lease-secs", "0"][..], &["--lease-secs", "soon"], &["--lease-secs", "3601"], &["--lease-secs"]] {
        let mut net = Net::start(&dir, bad);
        assert_eq!(net.exited_within(Duration::from_secs(10)), Some(2), "{bad:?}: {}", net.log());
        assert!(!dir.control().exists() && !dir.running().exists(), "{bad:?}");
    }
}

/// A server that took one over stops it through its socket, never by a pid that may be someone
/// else's by then.
#[test]
fn the_stop_op_ends_it_as_a_sigterm_would_and_it_takes_its_running_file_with_it() {
    let dir = Dir::new();
    let mut net = Net::start(&dir, &["--lease-secs", "60"]);
    net.ready();
    assert!(dir.running().exists());
    assert_eq!(op(&dir.control(), json!({"op": "stop"})), json!({"ok": true}));
    assert_eq!(net.exited_within(Duration::from_secs(15)), Some(0), "{}", net.log());
    let log = net.final_log();
    assert!(log.contains("asked over the control socket"), "{log}");
    assert!(!dir.running().exists() && !dir.control().exists());
}
