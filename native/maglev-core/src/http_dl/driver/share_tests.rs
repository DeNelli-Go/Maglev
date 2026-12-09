//! Share links in the transfer: a file address that runs out is read again from the share link, a second refusal
//! straight after a read ends on an error, a long download outlives several expiries, a restored download reads the
//! share link before its first byte, and the password typed for the link never reaches the file's server.
//!
//! The Drive id of each test is served from 127.0.0.1 (`share_link::test_first`): every read of the share link gets
//! a new address `/file?gen=N`, as a host's signed address would.
use super::*;
use crate::http_dl::share_link::test_first;
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering::SeqCst};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

const LEN: usize = 3000;

/// How the file addresses answer a request for bytes (the read and the `bytes=0-0` probe always succeed).
#[derive(Clone, Copy)]
enum Kind {
    /// The first address refuses (403); every later one serves the file.
    RefuseFirst,
    /// Every address refuses (403).
    RefuseAll,
    /// Each address sends this many bytes once and then answers 404, like a signature that ran out.
    OneUseEach(usize),
    /// No ETag or date (a bare record, as Drive's large files are). The first address serves the whole file once and
    /// then refuses (403): its signature ran out just before the final look. Every later address serves any range.
    BareExpiresAtEnd,
}

struct Host {
    kind: Kind,
    /// One line per request: `<gen> <range or ->`.
    log: std::sync::Mutex<Vec<String>>,
    gens: std::sync::Mutex<HashSet<u32>>,
    uses: std::sync::Mutex<HashMap<u32, u32>>,
    auth_seen: AtomicBool,
}

fn body() -> Vec<u8> {
    (0..LEN).map(|i| (i % 251) as u8).collect()
}

async fn answer(mut sock: TcpStream, host: Arc<Host>) -> std::io::Result<()> {
    let mut buf = Vec::new();
    let mut tmp = [0u8; 2048];
    while !buf.windows(4).any(|w| w == b"\r\n\r\n") {
        let n = sock.read(&mut tmp).await?;
        if n == 0 {
            return Ok(());
        }
        buf.extend_from_slice(&tmp[..n]);
    }
    let text = String::from_utf8_lossy(&buf).into_owned();
    let header = |name: &str| {
        text.lines().find_map(|l| {
            let (k, v) = l.split_once(':')?;
            k.trim().eq_ignore_ascii_case(name).then(|| v.trim().to_string())
        })
    };
    if header("authorization").is_some() {
        host.auth_seen.store(true, SeqCst);
    }
    let path = text.split_whitespace().nth(1).unwrap_or("").to_string();
    let gen: u32 = path.split("gen=").nth(1).and_then(|g| g.parse().ok()).unwrap_or(0);
    let range = header("range");
    host.log.lock().unwrap().push(format!("{gen} {}", range.as_deref().unwrap_or("-")));
    let first = host.gens.lock().unwrap().insert(gen);
    let bare = matches!(host.kind, Kind::BareExpiresAtEnd);
    let common = if bare {
        "Content-Type: application/octet-stream\r\nContent-Disposition: attachment; filename=\"a.bin\"\r\nAccept-Ranges: bytes\r\nConnection: close"
    } else {
        "Content-Type: application/octet-stream\r\nContent-Disposition: attachment; filename=\"a.bin\"\r\nAccept-Ranges: bytes\r\nETag: \"v1\"\r\nConnection: close"
    };
    let data = body();
    if range.as_deref() == Some("bytes=0-0") {
        let head = format!("HTTP/1.1 206 Partial Content\r\nContent-Length: 1\r\nContent-Range: bytes 0-0/{LEN}\r\n{common}\r\n\r\n");
        sock.write_all(head.as_bytes()).await?;
        sock.write_all(&data[..1]).await?;
        return sock.shutdown().await;
    }
    if first {
        // The read of the share link: the host answers with the file, which the read drops unread.
        let head = format!("HTTP/1.1 200 OK\r\nContent-Length: {LEN}\r\n{common}\r\n\r\n");
        sock.write_all(head.as_bytes()).await?;
        let _ = sock.write_all(&data).await;
        return sock.shutdown().await;
    }
    let n = {
        let mut u = host.uses.lock().unwrap();
        let n = u.entry(gen).or_insert(0);
        *n += 1;
        *n
    };
    let (refuse, cut) = match host.kind {
        Kind::RefuseFirst => (gen == 1, LEN),
        Kind::RefuseAll => (true, LEN),
        Kind::OneUseEach(chunk) => (n > 1, chunk),
        Kind::BareExpiresAtEnd => (gen == 1 && n > 1, LEN),
    };
    if refuse {
        let status = if matches!(host.kind, Kind::OneUseEach(_)) { "404 Not Found" } else { "403 Forbidden" };
        sock.write_all(format!("HTTP/1.1 {status}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").as_bytes()).await?;
        return sock.shutdown().await;
    }
    let start = range
        .as_deref()
        .and_then(|r| r.strip_prefix("bytes="))
        .and_then(|r| r.split('-').next())
        .and_then(|n| n.parse::<usize>().ok())
        .unwrap_or(0);
    // A bare host answers a closed range exactly (the final look asks for slices).
    let end = range.as_deref().and_then(|r| r.rsplit('-').next()).and_then(|n| n.parse::<usize>().ok());
    if let (true, Some(end)) = (bare, end) {
        let end = end.min(LEN - 1);
        let head = format!(
            "HTTP/1.1 206 Partial Content\r\nContent-Length: {}\r\nContent-Range: bytes {start}-{end}/{LEN}\r\n{common}\r\n\r\n",
            end + 1 - start
        );
        sock.write_all(head.as_bytes()).await?;
        sock.write_all(&data[start..=end]).await?;
        sock.flush().await?;
        return sock.shutdown().await;
    }
    let head = if start == 0 {
        format!("HTTP/1.1 200 OK\r\nContent-Length: {LEN}\r\n{common}\r\n\r\n")
    } else {
        format!(
            "HTTP/1.1 206 Partial Content\r\nContent-Length: {}\r\nContent-Range: bytes {start}-{}/{LEN}\r\n{common}\r\n\r\n",
            LEN - start,
            LEN - 1
        )
    };
    sock.write_all(head.as_bytes()).await?;
    sock.write_all(&data[start..(start + cut).min(LEN)]).await?;
    sock.flush().await?;
    sock.shutdown().await
}

/// Serves Drive id `id` from 127.0.0.1.
async fn serve(id: &str, kind: Kind) -> Arc<Host> {
    let host = Arc::new(Host {
        kind,
        log: std::sync::Mutex::new(Vec::new()),
        gens: std::sync::Mutex::new(HashSet::new()),
        uses: std::sync::Mutex::new(HashMap::new()),
        auth_seen: AtomicBool::new(false),
    });
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let port = listener.local_addr().unwrap().port();
    test_first::serve(id, &format!("http://127.0.0.1:{port}/file"));
    let h = host.clone();
    tokio::spawn(async move {
        loop {
            let Ok((sock, _)) = listener.accept().await else { return };
            let h = h.clone();
            tokio::spawn(async move {
                let _ = answer(sock, h).await;
            });
        }
    });
    host
}

fn tmpdir(tag: &str) -> PathBuf {
    let d = std::env::temp_dir().join(format!("maglev-dl-share-{}-{tag}", std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    d
}

fn build(dir: &Path) -> Arc<Downloads> {
    Downloads::build(tokio::runtime::Handle::current(), None, dir, dir, None, Vec::new())
}

async fn wait_until(d: &Arc<Downloads>, states: &[&str]) -> Value {
    let t0 = Instant::now();
    loop {
        let cur = d.snapshots().first().cloned().unwrap_or(Value::Null);
        if states.iter().any(|s| cur["state"] == *s) {
            return cur;
        }
        assert!(t0.elapsed() < Duration::from_secs(40), "timed out in {}: {cur}", cur["state"]);
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
}

fn link(id: &str) -> String {
    format!("https://drive.google.com/file/d/{id}/view?usp=sharing")
}

/// The reads of the share link so far (each read is the first request on its address).
fn reads(h: &Host) -> usize {
    h.gens.lock().unwrap().len()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_refused_file_address_is_read_again_and_the_download_finishes() {
    let id = "shareRefuseFirst01";
    let (dir, host) = (tmpdir("refuse-first"), serve(id, Kind::RefuseFirst).await);
    let d = build(&dir);
    d.add(&link(id), r#"{"segments":1}"#).unwrap();
    wait_until(&d, &["finished"]).await;
    assert_eq!(std::fs::read(dir.join("a.bin")).unwrap(), body());
    // The probe's read, then one more after the 403.
    assert_eq!(reads(&host), 2, "{:?}", host.log.lock().unwrap());
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_refusal_right_after_a_fresh_read_ends_on_an_error() {
    let id = "shareRefuseAll0001";
    let (dir, host) = (tmpdir("refuse-all"), serve(id, Kind::RefuseAll).await);
    let d = build(&dir);
    d.add(&link(id), r#"{"segments":1}"#).unwrap();
    let snap = wait_until(&d, &["error", "needs_link"]).await;
    assert!(snap["error"]["code"].is_string(), "{snap}");
    assert!(!dir.join("a.bin").exists());
    // Every request for bytes went to an address read just before it: none was asked twice.
    let uses = host.uses.lock().unwrap();
    assert!(uses.values().all(|n| *n == 1), "{uses:?}");
    assert!(uses.len() >= 2, "{uses:?}");
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_long_download_outlives_an_address_that_runs_out_again_and_again() {
    let id = "shareOneUseEach001";
    // Each address gives 700 bytes and then answers 404: five addresses for the whole file.
    let (dir, host) = (tmpdir("one-use"), serve(id, Kind::OneUseEach(700)).await);
    let d = build(&dir);
    d.add(&link(id), r#"{"segments":1}"#).unwrap();
    wait_until(&d, &["finished"]).await;
    assert_eq!(std::fs::read(dir.join("a.bin")).unwrap(), body());
    assert!(reads(&host) >= 5, "{:?}", host.log.lock().unwrap());
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_restored_share_download_reads_the_share_link_before_its_first_byte() {
    let id = "shareRestored00001";
    let (dir, host) = (tmpdir("restored"), serve(id, Kind::RefuseFirst).await);
    let d = build(&dir);
    // As after Android closed Maglev: the record holds the share link, and no address is in memory.
    let rec = DlRecord {
        id: "dl_s".into(),
        url: link(id),
        name: "a.bin".into(),
        folder: dir.to_string_lossy().into_owned(),
        state: State::Paused(PauseReason::User),
        paused_tag: Some("user".into()),
        size: Some(LEN as u64),
        validator: Some("\"v1\"".into()),
        resumable: true,
        ..DlRecord::default()
    };
    {
        let mut inner = d.inner.lock();
        inner.live.insert("dl_s".into(), Live::default());
        inner.records.insert("dl_s".into(), rec);
    }
    d.resume("dl_s").unwrap();
    wait_until(&d, &["finished"]).await;
    assert_eq!(std::fs::read(dir.join("a.bin")).unwrap(), body());
    let log = host.log.lock().unwrap();
    // The very first request is a read of the share link (the first on address 1), not a request for bytes.
    assert_eq!(log.first().map(String::as_str), Some("1 -"), "{log:?}");
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_password_typed_for_a_share_link_never_reaches_the_file_server() {
    let id = "sharePassword00001";
    let (dir, host) = (tmpdir("password"), serve(id, Kind::RefuseFirst).await);
    let d = build(&dir);
    d.add(&format!("https://me:secret@drive.google.com/file/d/{id}/view"), r#"{"segments":1}"#).unwrap();
    wait_until(&d, &["finished"]).await;
    assert_eq!(std::fs::read(dir.join("a.bin")).unwrap(), body());
    assert!(!host.auth_seen.load(SeqCst), "{:?}", host.log.lock().unwrap());
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_bare_share_download_whose_address_ran_out_at_the_end_reads_the_link_again_and_finishes() {
    let id = "shareBareAtEnd0001";
    let (dir, host) = (tmpdir("bare-end"), serve(id, Kind::BareExpiresAtEnd).await);
    let d = build(&dir);
    // A record with no ETag or date that may resume on trust of equal bytes (accepted once by slices, "Resume anyway").
    let rec = DlRecord {
        id: "dl_b".into(),
        url: link(id),
        name: "a.bin".into(),
        folder: dir.to_string_lossy().into_owned(),
        state: State::Paused(PauseReason::User),
        paused_tag: Some("user".into()),
        size: Some(LEN as u64),
        validator: None,
        resumable: true,
        ..DlRecord::default()
    };
    {
        let mut inner = d.inner.lock();
        inner.live.insert("dl_b".into(), Live::default());
        inner.records.insert("dl_b".into(), rec);
    }
    d.resume("dl_b").unwrap();
    // Every byte came from address 1, which then refuses the final look: never "changed while downloading".
    let snap = wait_until(&d, &["finished", "error"]).await;
    assert_eq!(snap["state"], "finished", "{snap} {:?}", host.log.lock().unwrap());
    assert_eq!(std::fs::read(dir.join("a.bin")).unwrap(), body());
    // The transfer's read, then one more after the refused final look, which asked address 1 for a slice.
    assert_eq!(reads(&host), 2, "{:?}", host.log.lock().unwrap());
    let log = host.log.lock().unwrap();
    assert!(log.iter().any(|l| l.starts_with("1 bytes=")) && log.iter().any(|l| l.starts_with("2 bytes=")), "{log:?}");
    let _ = std::fs::remove_dir_all(&dir);
}
