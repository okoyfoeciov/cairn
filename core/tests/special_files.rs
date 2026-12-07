//! F15 — a vault entry that is not a regular file (a FIFO, a socket, a device
//! node, a symlink) is not a note.  Opening a FIFO for reading blocks until a
//! writer appears, so one that reaches the tree parks a blocking worker (and
//! the `secrets_cache` mutex with it) for good; enough tree refreshes then
//! starve the six-thread pool that `write_note` runs on.  A symlink swapped in
//! after the walk is still in the arena until the next repair, and a read that
//! follows it returns a file outside the vault.
//!
//! Every call that could hang runs on its own thread behind a timeout, so a
//! regression FAILS here instead of hanging the suite.
#![cfg(unix)]
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::indexing_slicing)]

use std::ffi::CString;
use std::os::unix::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::time::Duration;

use cairn_lib::fsops;
use cairn_lib::tree::SortMode;
use cairn_lib::vault;

const SECRET: &[u8] = b"---\ncairn-type: secrets\n---\n";

fn mkfifo(p: &Path) {
    let c = CString::new(p.as_os_str().as_bytes()).unwrap();
    // SAFETY: a valid NUL-terminated path; mkfifo does not retain it.
    let rc = unsafe { libc::mkfifo(c.as_ptr(), 0o644) };
    assert_eq!(
        rc,
        0,
        "mkfifo {}: {}",
        p.display(),
        std::io::Error::last_os_error()
    );
}

/// Releases a reader parked in `open()` on `fifo`, so a failing run does not
/// leave a thread blocked for the rest of the test binary.
fn unblock(fifo: &Path) {
    use std::os::unix::fs::OpenOptionsExt;
    let _ = std::fs::OpenOptions::new()
        .write(true)
        .custom_flags(libc::O_NONBLOCK)
        .open(fifo);
}

/// Runs `f` on its own thread and gives it `secs` to answer.
fn within<T: Send + 'static>(secs: u64, f: impl FnOnce() -> T + Send + 'static) -> Option<T> {
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let _ = tx.send(f());
    });
    rx.recv_timeout(Duration::from_secs(secs)).ok()
}

fn vault_dir() -> (tempfile::TempDir, PathBuf) {
    let dir = tempfile::tempdir().unwrap();
    let root = fsops::canonical_root(dir.path()).unwrap();
    (dir, root)
}

fn rels(v: &cairn_lib::tree::Vault) -> Vec<String> {
    let mut r: Vec<String> = v
        .snapshot()
        .files
        .iter()
        .map(|f| f.rel.to_string())
        .collect();
    r.sort();
    r
}

#[test]
fn a_fifo_or_socket_named_md_is_not_a_note() {
    let (_d, root) = vault_dir();
    std::fs::write(root.join("a.md"), SECRET).unwrap();
    mkfifo(&root.join("pipe.md"));
    let _sock = std::os::unix::net::UnixListener::bind(root.join("sock.md")).unwrap();

    let (v, _) = vault::open_at(&root, SortMode::default(), 1).unwrap();
    assert_eq!(
        rels(&v),
        vec!["a.md".to_string()],
        "a special file was admitted as a note"
    );

    let secrets = within(3, move || v.secret_notes());
    if secrets.is_none() {
        unblock(&root.join("pipe.md"));
    }
    assert_eq!(
        secrets,
        Some(vec!["a.md".to_string()]),
        "secret_notes blocked on a FIFO"
    );
}

/// The tree can be one refresh behind the disk: a note replaced by a FIFO
/// after the walk is still in the snapshot.  Classifying it must not block.
#[test]
fn secret_notes_does_not_block_on_a_note_replaced_by_a_fifo() {
    let (_d, root) = vault_dir();
    std::fs::write(root.join("a.md"), SECRET).unwrap();
    std::fs::write(root.join("pipe.md"), b"plain\n").unwrap();
    let (v, _) = vault::open_at(&root, SortMode::default(), 1).unwrap();
    assert_eq!(rels(&v), vec!["a.md".to_string(), "pipe.md".to_string()]);

    std::fs::remove_file(root.join("pipe.md")).unwrap();
    mkfifo(&root.join("pipe.md"));

    let secrets = within(3, move || v.secret_notes());
    if secrets.is_none() {
        unblock(&root.join("pipe.md"));
    }
    assert_eq!(
        secrets,
        Some(vec!["a.md".to_string()]),
        "secret_notes blocked on a FIFO"
    );
}

/// F15, the read half: the open note replaced by a FIFO (synced in from
/// elsewhere, or a prank) must not park the worker that reloads it. The read
/// is refused as not-a-note instead of blocking for a writer that never comes.
#[test]
fn read_note_does_not_block_on_a_note_replaced_by_a_fifo() {
    let (_d, root) = vault_dir();
    let abs = root.join("a.md");
    std::fs::write(&abs, b"plain\n").unwrap();
    std::fs::remove_file(&abs).unwrap();
    mkfifo(&abs);

    let r = within(3, {
        let abs = abs.clone();
        move || fsops::read_note(&abs, "a.md")
    });
    if r.is_none() {
        unblock(&abs);
    }
    let err = r.expect("read_note blocked on a FIFO").unwrap_err();
    assert_eq!(err.kind(), "notFound", "a FIFO reads as {err:?}");
}

/// E112 admits every REGULAR file, whatever its name — which makes the name no
/// longer a filter at all.  A FIFO or socket named like an attachment, and a
/// symlink to a real file, must still stay out of the TREE (not just the search
/// snapshot): a FIFO in the tree is one preview click from a parked worker.
#[test]
fn a_fifo_socket_or_symlink_named_like_an_attachment_is_not_a_tree_entry() {
    let (_d, root) = vault_dir();
    std::fs::write(root.join("real.png"), b"\x89PNG").unwrap();
    mkfifo(&root.join("pipe.png"));
    let _sock = std::os::unix::net::UnixListener::bind(root.join("sock.png")).unwrap();
    std::os::unix::fs::symlink(root.join("real.png"), root.join("img.png")).unwrap();

    let (v, _) = vault::open_at(&root, SortMode::default(), 1).unwrap();
    let t = v.read();
    let names: Vec<String> = t
        .children(cairn_lib::tree::ROOT)
        .iter()
        .map(|&c| t.name(c).to_string())
        .collect();
    assert_eq!(
        names,
        vec!["real.png".to_string()],
        "only the regular file is an attachment"
    );
    assert_eq!(t.n_attachments, 1);
}

/// Command 30 opens O_NONBLOCK and checks the OPEN handle, so an attachment
/// replaced by a FIFO after the walk is refused instead of parking the worker.
#[test]
fn read_file_does_not_block_on_an_attachment_replaced_by_a_fifo() {
    let (_d, root) = vault_dir();
    let abs = root.join("pipe.png");
    mkfifo(&abs);

    let r = within(3, {
        let abs = abs.clone();
        move || fsops::read_file(&abs, "pipe.png", 1 << 20)
    });
    if r.is_none() {
        unblock(&abs);
    }
    let err = r.expect("read_file blocked on a FIFO").unwrap_err();
    assert_eq!(err.kind(), "notFound", "a FIFO reads as {err:?}");
}

/// Command 15 (§0.60 E113) opens O_NONBLOCK and checks the OPEN handle, so a
/// note replaced by a FIFO after the walk expands to nothing instead of
/// parking the worker.
#[test]
fn search_expand_does_not_block_on_a_note_replaced_by_a_fifo() {
    let (_d, root) = vault_dir();
    mkfifo(&root.join("pipe.md"));

    let r = within(3, {
        let root = root.clone();
        move || cairn_lib::search::expand(&root, "x", "pipe.md")
    });
    if r.is_none() {
        unblock(&root.join("pipe.md"));
    }
    let got = r.expect("search_expand blocked on a FIFO").unwrap();
    assert!(got.is_empty(), "a FIFO expanded into {got:?}");
}

/* ── an entry swapped after the walk: commands 8, 14 and 28 ───────────────── */

#[derive(Clone)]
struct Ctx(std::sync::Arc<cairn_lib::AppState>);

impl cairn_lib::app::AppCtx for Ctx {
    fn emit_event<S: serde::Serialize + Clone>(&self, _event: &str, _payload: S) {}
    fn app_state(&self) -> &cairn_lib::AppState {
        &self.0
    }
    fn quit(&self, _code: i32) {}
}

/// A vault at `<tmp>/vault` beside `<tmp>/outside`, which holds the files a
/// swapped-in symlink points at.
struct Swap {
    _dir: tempfile::TempDir,
    root: PathBuf,
    outside: PathBuf,
}

fn swap_fixture() -> Swap {
    let dir = tempfile::tempdir().unwrap();
    let base = fsops::canonical_root(dir.path()).unwrap();
    let (root, outside) = (base.join("vault"), base.join("outside"));
    std::fs::create_dir(&root).unwrap();
    std::fs::create_dir(&outside).unwrap();
    std::fs::write(root.join("Top.md"), "CONFINE top\n").unwrap();
    std::fs::write(root.join("Other.md"), "CONFINE other\n").unwrap();
    std::fs::write(root.join("Book.epub"), b"PK\x03\x04 vault book").unwrap();
    std::fs::write(root.join("photo.png"), b"\x89PNG vault photo").unwrap();
    std::fs::write(outside.join("secret.md"), "CONFINE secret\n").unwrap();
    std::fs::write(outside.join("secret.epub"), b"PK\x03\x04 CONFINE secret").unwrap();
    std::fs::write(outside.join("secret.png"), b"\x89PNG CONFINE secret").unwrap();
    Swap {
        _dir: dir,
        root,
        outside,
    }
}

/// Opens the vault the way command 2 does, then stops the watcher: running, it
/// would repair the swap out of the arena, and the race under test is the
/// window before that repair.
fn open_unwatched(root: &Path) -> Ctx {
    let ctx = Ctx(std::sync::Arc::new(cairn_lib::AppState::new()));
    cairn_lib::app::open_vault_blocking(&ctx, &ctx.0, root.to_str().unwrap()).unwrap();
    let watcher = ctx.0.watcher.lock().unwrap().take();
    drop(watcher);
    ctx
}

fn swap_for_symlink(entry: &Path, target: &Path) {
    std::fs::remove_file(entry).unwrap();
    std::os::unix::fs::symlink(target, entry).unwrap();
}

fn swap_for_fifo(entry: &Path) {
    std::fs::remove_file(entry).unwrap();
    mkfifo(entry);
}

fn open_note_of(ctx: &Ctx) -> Option<String> {
    ctx.0.open_note.lock().unwrap().clone()
}

/// Command 30's answer to an attachment swapped for a symlink: the kind the
/// other read commands must give for the same swap.
fn command_30_kind(s: &Swap, ctx: &Ctx) -> &'static str {
    swap_for_symlink(&s.root.join("photo.png"), &s.outside.join("secret.png"));
    let err = cairn_lib::app::read_file(&ctx.0, "photo.png", 1 << 20)
        .expect_err("command 30 followed a symlink swapped in after the walk");
    // The shared open maps ELOOP to notFound; comparing kinds alone would let a
    // wrong mapping through every command at once.
    assert_eq!(err.kind(), "notFound", "command 30 refused as {err:?}");
    err.kind()
}

/// Command 8: a note swapped for a symlink after the walk is refused with
/// command 30's kind, its target's bytes never come back, and the refused read
/// does not take the `open_note` claim.
#[test]
fn command_8_refuses_a_note_swapped_for_a_symlink_out_of_the_vault() {
    let s = swap_fixture();
    let ctx = open_unwatched(&s.root);
    let want = command_30_kind(&s, &ctx);
    cairn_lib::app::read_note(&ctx.0, "Other.md").expect("a regular note opens");

    swap_for_symlink(&s.root.join("Top.md"), &s.outside.join("secret.md"));
    match cairn_lib::app::read_note(&ctx.0, "Top.md") {
        Err(e) => assert_eq!(e.kind(), want, "command 8 refused as {e:?}"),
        Ok(framed) => panic!(
            "command 8 followed the symlink out of the vault: {:?}",
            String::from_utf8_lossy(&framed)
        ),
    }
    assert_eq!(
        open_note_of(&ctx).as_deref(),
        Some("Other.md"),
        "a refused read moved the open_note claim"
    );
}

/// Command 28: the same swap, for a book.
#[test]
fn command_28_refuses_a_book_swapped_for_a_symlink_out_of_the_vault() {
    let s = swap_fixture();
    let ctx = open_unwatched(&s.root);
    let want = command_30_kind(&s, &ctx);
    cairn_lib::app::read_note(&ctx.0, "Other.md").expect("a regular note opens");

    swap_for_symlink(&s.root.join("Book.epub"), &s.outside.join("secret.epub"));
    match cairn_lib::app::read_book(&ctx.0, "Book.epub") {
        Err(e) => assert_eq!(e.kind(), want, "command 28 refused as {e:?}"),
        Ok(bytes) => panic!(
            "command 28 followed the symlink out of the vault: {:?}",
            String::from_utf8_lossy(&bytes)
        ),
    }
    assert_eq!(
        open_note_of(&ctx).as_deref(),
        Some("Other.md"),
        "a refused read moved the open_note claim"
    );
}

#[derive(Default)]
struct Msgs(std::sync::Mutex<Vec<cairn_lib::search::SearchMsg>>);

impl cairn_lib::search::MsgSink for Msgs {
    fn send(&self, msg: cairn_lib::search::SearchMsg) {
        self.0.lock().unwrap().push(msg);
    }
}

/// Command 14 over `snapshot`: every content hit as `rel: line`, and the
/// `Complete`'s `(scanned, skipped)`.
fn search_lines(
    snapshot: std::sync::Arc<cairn_lib::tree::VaultSnapshot>,
    query: &str,
) -> (Vec<String>, (u32, u32)) {
    use cairn_lib::search::{self, SearchMsg, SearchState};
    let st = SearchState::default();
    st.observe_generation(1);
    let sink = Msgs::default();
    search::run_search(&st, snapshot, query, 1, &sink);
    let mut lines = Vec::new();
    let mut counts = None;
    for m in sink.0.into_inner().unwrap() {
        match m {
            SearchMsg::Batch { groups, .. } => {
                for g in groups {
                    for sn in g.snippets {
                        lines.push(format!("{}: {}", g.rel, sn.text));
                    }
                }
            }
            SearchMsg::Complete {
                scanned, skipped, ..
            } => counts = Some((scanned, skipped)),
            _ => {}
        }
    }
    lines.sort();
    (lines, counts.expect("exactly one Complete"))
}

/// Command 14: a note swapped for a symlink after the walk is still in the
/// snapshot; the scan skips it instead of returning the outside file's lines.
#[test]
fn command_14_returns_no_hit_from_a_note_swapped_for_a_symlink() {
    let s = swap_fixture();
    let (v, _) = vault::open_at(&s.root, SortMode::default(), 1).unwrap();
    let snapshot = v.snapshot();
    swap_for_symlink(&s.root.join("Top.md"), &s.outside.join("secret.md"));

    let (lines, (scanned, skipped)) = search_lines(snapshot, "CONFINE");
    assert_eq!(
        lines,
        vec!["Other.md: CONFINE other".to_string()],
        "the scan followed a symlink out of the vault"
    );
    assert_eq!((scanned, skipped), (1, 1), "the swapped note is skipped");
}

/// Command 14: a note swapped for a FIFO after the walk must not park a worker;
/// the search completes and counts it as skipped.
#[test]
fn command_14_completes_over_a_note_swapped_for_a_fifo() {
    let s = swap_fixture();
    let (v, _) = vault::open_at(&s.root, SortMode::default(), 1).unwrap();
    let snapshot = v.snapshot();
    let fifo = s.root.join("Top.md");
    swap_for_fifo(&fifo);

    let r = within(3, move || search_lines(snapshot, "CONFINE"));
    if r.is_none() {
        unblock(&fifo);
    }
    let (lines, (scanned, skipped)) = r.expect("command 14 blocked on a FIFO");
    assert_eq!(lines, vec!["Other.md: CONFINE other".to_string()]);
    assert_eq!((scanned, skipped), (1, 1), "the FIFO is skipped");
}

/// Commands 8 and 28: an entry swapped for a FIFO after the walk is refused at
/// once, with command 30's kind for the same swap, and takes no claim.
#[test]
fn commands_8_and_28_refuse_an_entry_swapped_for_a_fifo_at_once() {
    let s = swap_fixture();
    let ctx = open_unwatched(&s.root);
    cairn_lib::app::read_note(&ctx.0, "Other.md").expect("a regular note opens");
    for rel in ["photo.png", "Top.md", "Book.epub"] {
        swap_for_fifo(&s.root.join(rel));
    }

    type Read = fn(&cairn_lib::AppState) -> Result<(), cairn_lib::error::VaultError>;
    let reads: [(&str, &str, Read); 3] = [
        ("command 30", "photo.png", |st| {
            cairn_lib::app::read_file(st, "photo.png", 1 << 20).map(|_| ())
        }),
        ("command 8", "Top.md", |st| {
            cairn_lib::app::read_note(st, "Top.md").map(|_| ())
        }),
        ("command 28", "Book.epub", |st| {
            cairn_lib::app::read_book(st, "Book.epub").map(|_| ())
        }),
    ];
    for (name, rel, read) in reads {
        let r = within(3, {
            let ctx = ctx.clone();
            move || read(&ctx.0)
        });
        if r.is_none() {
            unblock(&s.root.join(rel));
        }
        let r = r.unwrap_or_else(|| panic!("{name} blocked on a FIFO"));
        let err = r.expect_err(&format!("{name} read a FIFO"));
        assert_eq!(err.kind(), "notFound", "{name} refused as {err:?}");
    }
    assert_eq!(open_note_of(&ctx).as_deref(), Some("Other.md"));
}

/* ── the same swap for command 25 and Keep mine, and command 8's cap ──────── */

/// Command 25 reads the head of every note to mark the secret ones. A note
/// swapped for a symlink to a secrets file outside the vault is not marked:
/// the mark would tell the page what that outside file holds.
#[test]
fn command_25_does_not_read_a_note_swapped_for_a_symlink() {
    let s = swap_fixture();
    std::fs::write(s.root.join("Creds.md"), [SECRET, b"inner\n"].concat()).unwrap();
    std::fs::write(s.outside.join("creds.md"), [SECRET, b"outer\n"].concat()).unwrap();
    let ctx = open_unwatched(&s.root);
    swap_for_symlink(&s.root.join("Other.md"), &s.outside.join("creds.md"));
    assert_eq!(
        cairn_lib::app::secret_notes(&ctx.0),
        vec!["Creds.md".to_string()],
        "command 25 read the head of a file outside the vault"
    );
}

/// Keep mine over a note swapped for a symlink: the forced write replaces the
/// link with a regular note and leaves its target alone. The link's own mode
/// (0777 on Linux) is not a note's, so the note gets a new note's 0644, never
/// a world-writable mode.
#[test]
fn keep_mine_over_a_note_swapped_for_a_symlink_does_not_take_the_links_mode() {
    use std::os::unix::fs::PermissionsExt;
    let s = swap_fixture();
    let top = s.root.join("Top.md");
    std::fs::set_permissions(&top, std::fs::Permissions::from_mode(0o600)).unwrap();
    let ctx = open_unwatched(&s.root);
    let framed = cairn_lib::app::read_note(&ctx.0, "Top.md").unwrap();
    let (_, flags, _) = cairn_lib::note_frame::decode_note(&framed).unwrap();
    swap_for_symlink(&top, &s.outside.join("secret.md"));

    let forced = cairn_lib::note_frame::WriteArgs {
        rel: "Top.md".into(),
        flags,
        base_mtime_ms: None,
        create: false,
    };
    cairn_lib::app::write_note(&ctx, &ctx.0, &forced, b"mine\n").expect("Keep mine writes");
    let md = std::fs::symlink_metadata(&top).unwrap();
    assert!(md.file_type().is_file(), "the link is still there");
    assert_eq!(
        md.permissions().mode() & 0o7777,
        0o644,
        "Keep mine gave the note the symlink's mode"
    );
    assert_eq!(std::fs::read(&top).unwrap(), b"mine\n");
    assert_eq!(
        std::fs::read_to_string(s.outside.join("secret.md")).unwrap(),
        "CONFINE secret\n",
        "Keep mine wrote through the link"
    );
}

/// §7.3 case 15's cap is a footprint guard: a writer growing a note between
/// command 8's fstat and its read must not get more than the cap read into
/// memory. A refusal names how many bytes it saw, so a count past cap + 1
/// that is not the fstat's size can only come from having read them.
#[test]
fn command_8_reads_no_more_than_its_cap_while_a_writer_grows_the_note() {
    use std::sync::atomic::{AtomicBool, Ordering};
    const BIG: u64 = 64 << 20;
    let cap = cairn_lib::note_frame::MAX_NOTE_BYTES;
    let (_dir, root) = vault_dir();
    let abs = root.join("Grow.md");
    std::fs::write(&abs, "small\n").unwrap();
    let stop = std::sync::Arc::new(AtomicBool::new(false));
    let grower = {
        let (abs, stop) = (abs.clone(), stop.clone());
        std::thread::spawn(move || {
            let f = std::fs::OpenOptions::new().write(true).open(&abs).unwrap();
            // Big for long enough to read past the cap, small often enough
            // for reads to stat it small just before it grows.
            while !stop.load(Ordering::Relaxed) {
                f.set_len(6).unwrap();
                std::thread::sleep(Duration::from_millis(1));
                f.set_len(BIG).unwrap();
                std::thread::sleep(Duration::from_millis(10));
            }
            f.set_len(6).unwrap();
        })
    };
    let t0 = std::time::Instant::now();
    let (mut calls, mut over) = (0u32, Vec::new());
    while t0.elapsed() < Duration::from_secs(2) && over.len() < 3 {
        calls += 1;
        if let Err(cairn_lib::error::VaultError::TooLarge { bytes, .. }) =
            fsops::read_note(&abs, "Grow.md")
        {
            if bytes != BIG && bytes > cap + 1 {
                over.push(bytes);
            }
        }
    }
    stop.store(true, Ordering::Relaxed);
    grower.join().unwrap();
    assert!(
        over.is_empty(),
        "command 8 read {over:?} bytes of a note capped at {cap} ({calls} calls)"
    );
}
