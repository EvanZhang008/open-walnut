//! A peer that goes dark (its whole walnut-net frozen: nothing it sends, nothing it answers, as on
//! a Wi-Fi whose upstream went dark), and a network change, over loopback in relayMode none.
//!
//! 2026-12-11, a shuttle's Wi-Fi: when the link to a dev host died, the Mac's walnut-net kept
//! reporting it as linked for about 30 s (QUIC's idle timeout), and a Walnut dial put on it hung
//! its full 30 s. And a network change the Walnut server saw never reached walnut-net.

use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::time::timeout;

use crate::join_tests::{cfg, host};
use crate::node::Node;

/// A walnut-net on a runtime of its own, with one worker: `freeze` blocks that worker, so the
/// endpoint neither reads nor sends anything until it ends (the packets wait in its socket).
struct DarkPeer {
    node: Arc<Node>,
    dir: PathBuf,
    freeze: tokio::sync::mpsc::UnboundedSender<Option<Duration>>,
    thread: Option<std::thread::JoinHandle<()>>,
}

impl DarkPeer {
    async fn start(members: Value) -> Self {
        Self::start_on(members, tokio::runtime::Builder::new_multi_thread().worker_threads(1).enable_all().build().unwrap()).await
    }

    /// On `rt`: `freeze` blocks one of its workers.
    async fn start_on(members: Value, rt: tokio::runtime::Runtime) -> Self {
        let dir = std::env::temp_dir().join(format!("walnut-net-dark-{}-{}", std::process::id(), rand::random::<u32>()));
        std::fs::create_dir_all(&dir).unwrap();
        let c = cfg(&dir, members);
        let (node_tx, node_rx) = tokio::sync::oneshot::channel();
        let (freeze, mut asks) = tokio::sync::mpsc::unbounded_channel::<Option<Duration>>();
        let thread = std::thread::spawn(move || {
            rt.block_on(async move {
                let node = Node::bind(&c).await.unwrap();
                tokio::spawn(node.clone().serve());
                let _ = node_tx.send(node.clone());
                // None: done. Some(d): the one worker sleeps d, so every task here stops. Spawned:
                // block_on's own future runs on this thread, not on the worker.
                let _ = tokio::spawn(async move {
                    while let Some(Some(d)) = asks.recv().await {
                        // Woken by a timer, as iroh's interface scan is (its debounce).
                        tokio::time::sleep(Duration::from_millis(50)).await;
                        std::thread::sleep(d);
                    }
                })
                .await;
                node.ep.close().await;
            });
        });
        let node = node_rx.await.unwrap();
        DarkPeer { node, dir, freeze, thread: Some(thread) }
    }

    fn id(&self) -> String {
        self.node.ep.id().to_string()
    }

    fn addr(&self) -> std::net::SocketAddr {
        let port = self.node.ep.bound_sockets().iter().find(|a| a.is_ipv4()).unwrap().port();
        std::net::SocketAddr::from(([127, 0, 0, 1], port))
    }

    fn go_dark_for(&self, d: Duration) {
        self.freeze.send(Some(d)).unwrap();
    }

    fn done(mut self) {
        let _ = self.freeze.send(None);
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

/// What `status` says of the link to `peer`.
async fn link_of(node: &Arc<Node>, peer: &str) -> Value {
    let s = node.status().await;
    s["peers"].as_array().unwrap().iter().find(|p| p["id"] == peer).map(|p| p["link"].clone()).unwrap_or(Value::Null)
}

/// The rule the Walnut server reads (src/core/net/net-link-up.ts): a link with a path, not quiet.
fn linked(link: &Value) -> bool {
    link.is_object() && link["path"].as_str().is_some_and(|p| p != "none") && link["live"] != json!(false)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_peer_gone_dark_is_not_linked_within_its_quiet_bound_and_a_new_stream_goes_on_a_fresh_connection() {
    let b = host().await;
    let a = DarkPeer::start(json!([{"id": b.id(), "name": "mac", "accept": true}])).await;
    let daemon = TcpListener::bind("127.0.0.1:0").await.unwrap();
    std::fs::write(a.dir.join("daemon.port"), daemon.local_addr().unwrap().port().to_string()).unwrap();
    b.node.set_members(&cfg(&b.dir, json!([{"id": a.id(), "name": "box", "addrs": [a.addr().to_string()]}]))).await.unwrap();
    let peer = a.node.ep.id();
    let port = b.node.forward(peer).await.unwrap();
    let mut first = tokio::net::TcpStream::connect(("127.0.0.1", port)).await.unwrap();
    first.write_all(b"one").await.unwrap();
    let (mut first_there, _) = timeout(Duration::from_secs(10), daemon.accept()).await.unwrap().unwrap();
    let mut got = [0u8; 3];
    first_there.read_exact(&mut got).await.unwrap();
    assert_eq!(&got, b"one");
    let old = b.node.cached(peer).await.expect("the connection forward dialled");
    let link = link_of(&b.node, &a.id()).await;
    assert!(linked(&link) && link["live"] == json!(true) && link["quietMs"].is_u64(), "a fresh link is live: {link}");

    // A slow path that stalls 1.5 s at a time (the shuttle's round trip) is never judged quiet.
    for _ in 0..3 {
        a.go_dark_for(Duration::from_millis(1500));
        let end = Instant::now() + Duration::from_millis(2500);
        while Instant::now() < end {
            let link = link_of(&b.node, &a.id()).await;
            assert!(linked(&link), "a stall shorter than the bound must not unlink: {link}");
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    }

    // Dark: linked turns false within the quiet bound (the floor on loopback), not QUIC's 30 s.
    let dark = Duration::from_secs(10);
    let dark_at = Instant::now();
    a.go_dark_for(dark);
    let unlinked = loop {
        let link = link_of(&b.node, &a.id()).await;
        if !linked(&link) {
            break dark_at.elapsed();
        }
        assert!(dark_at.elapsed() < Duration::from_secs(8), "a dark peer still reads as linked after {:?}: {link}", dark_at.elapsed());
        tokio::time::sleep(Duration::from_millis(100)).await;
    };
    let bound = crate::liveness::QUIET_FLOOR;
    assert!(unlinked >= bound - Duration::from_millis(1500), "unlinked too soon: {unlinked:?}");
    assert!(unlinked <= bound + Duration::from_millis(1500), "unlinked too late: {unlinked:?}");
    assert!(old.close_reason().is_none(), "a quiet connection is not closed for it: its stream may still finish");

    // A stream asked for now is not put on the quiet connection: it waits for a fresh one, which
    // answers once the peer is back, and the quiet one keeps its stream.
    let mut second = tokio::net::TcpStream::connect(("127.0.0.1", port)).await.unwrap();
    second.write_all(b"two").await.unwrap();
    let (mut second_there, _) = timeout(Duration::from_secs(30), daemon.accept()).await.expect("the stream reaches the daemon once the peer is back").unwrap();
    second_there.read_exact(&mut got).await.unwrap();
    assert_eq!(&got, b"two");
    assert!(dark_at.elapsed() >= dark, "it got through only once the peer was back");
    let fresh = b.node.cached(peer).await.expect("a connection is cached");
    assert_ne!(fresh.stable_id(), old.stable_id(), "the new stream went on a fresh connection, not the quiet one");
    // The quiet one is heard again (its stream lives on), and the link reads as linked again.
    timeout(Duration::from_secs(10), async {
        while !crate::liveness::look(&old).is_some_and(|q| q.live()) {
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    })
    .await
    .expect("the old connection is heard again");
    first.write_all(b"two").await.unwrap();
    first_there.read_exact(&mut got).await.unwrap();
    assert_eq!(&got, b"two");
    // Linked again (polled: a path being added by hole punching can leave none selected for a moment).
    let back = Instant::now() + Duration::from_secs(5);
    loop {
        let link = link_of(&b.node, &a.id()).await;
        if linked(&link) {
            break;
        }
        assert!(Instant::now() < back, "linked again once the peer is back: {link}");
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    drop((first, first_there, second, second_there));
    b.done().await;
    a.done();
}

/// 2026-12-19, a busy dev host: iroh's interface scan was held 1.5 to 1.9 s in the kernel on one
/// of walnut-net's workers, the other slept, and every link of the host stood still that long
/// (runtime.rs). On the runtime walnut-net runs on, a worker held 4 s costs the link nothing.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_worker_held_in_a_blocking_call_does_not_stop_the_link() {
    let b = host().await;
    let (rt, kept) = crate::runtime::build().unwrap();
    let a = DarkPeer::start_on(json!([{"id": b.id(), "name": "mac", "accept": true}]), rt).await;
    let daemon = TcpListener::bind("127.0.0.1:0").await.unwrap();
    std::fs::write(a.dir.join("daemon.port"), daemon.local_addr().unwrap().port().to_string()).unwrap();
    b.node.set_members(&cfg(&b.dir, json!([{"id": a.id(), "name": "box", "addrs": [a.addr().to_string()]}]))).await.unwrap();
    let port = b.node.forward(a.node.ep.id()).await.unwrap();
    let mut here = tokio::net::TcpStream::connect(("127.0.0.1", port)).await.unwrap();
    here.write_all(b"one").await.unwrap();
    let (mut there, _) = timeout(Duration::from_secs(10), daemon.accept()).await.unwrap().unwrap();
    let mut got = [0u8; 3];
    there.read_exact(&mut got).await.unwrap();

    let hold = Duration::from_secs(4);
    a.go_dark_for(hold);
    // The hold begins on a runtime with nothing else to run, as on the dev host: the worker its
    // timer woke is the one that was reading the sockets.
    tokio::time::sleep(Duration::from_millis(500)).await;
    let (end, mut worst) = (Instant::now() + hold - Duration::from_secs(1), Duration::ZERO);
    while Instant::now() < end {
        let at = Instant::now();
        here.write_all(b"two").await.unwrap();
        timeout(Duration::from_secs(10), there.read_exact(&mut got)).await.expect("bytes cross the link while a worker is held").unwrap();
        worst = worst.max(at.elapsed());
        let link = link_of(&b.node, &a.id()).await;
        assert!(linked(&link) && link["quietMs"].as_u64().is_some_and(|q| q < 1500), "the peer is heard while one of its workers is held: {link}");
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    assert!(worst < Duration::from_secs(1), "bytes waited {worst:?} on a link whose peer had one worker held {hold:?}");
    assert_eq!(kept.stalls(), 0, "three workers were free");
    drop((here, there));
    b.done().await;
    a.done();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_network_change_dials_every_member_fresh_once_per_burst() {
    let (a, b) = (host().await, host().await);
    let daemon = TcpListener::bind("127.0.0.1:0").await.unwrap();
    std::fs::write(a.dir.join("daemon.port"), daemon.local_addr().unwrap().port().to_string()).unwrap();
    a.node.set_members(&cfg(&a.dir, json!([{"id": b.id(), "name": "mac", "accept": true}]))).await.unwrap();
    b.node.set_members(&cfg(&b.dir, json!([{"id": a.id(), "name": "box", "addrs": [a.addr().to_string()]}]))).await.unwrap();
    let peer = a.node.ep.id();
    let port = b.node.forward(peer).await.unwrap();
    let mut first = tokio::net::TcpStream::connect(("127.0.0.1", port)).await.unwrap();
    first.write_all(b"one").await.unwrap();
    let (mut first_there, _) = timeout(Duration::from_secs(10), daemon.accept()).await.unwrap().unwrap();
    let mut got = [0u8; 3];
    first_there.read_exact(&mut got).await.unwrap();
    let old = b.node.cached(peer).await.expect("the connection forward dialled");

    // The cue the Walnut server sends (net-core.ts networkChange): every member dialled fresh,
    // and a second cue in the same burst (right after it) dials nothing more.
    assert_eq!(b.op(json!({"op": "network-change"})).await, json!({"ok": true, "refreshed": 1}));
    assert_eq!(b.op(json!({"op": "network-change"})).await, json!({"ok": true, "refreshed": 0}));
    timeout(Duration::from_secs(10), async {
        while b.node.cached(peer).await.is_none_or(|c| c.stable_id() == old.stable_id()) {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .expect("a fresh connection is cached after the network change");
    // The stream open on the old connection still carries bytes.
    first.write_all(b"two").await.unwrap();
    first_there.read_exact(&mut got).await.unwrap();
    assert_eq!(&got, b"two");
    drop((first, first_there));
    a.done().await;
    b.done().await;
}
