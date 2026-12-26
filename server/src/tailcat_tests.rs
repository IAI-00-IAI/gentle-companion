use super::*;

use crate::config::Persisted;
use crate::tailcat::{TailcatError, TailcatManager};

use crate::tests::{call, post_json, test_state};

/// Points `PATH` at an empty directory for the duration of a test.
///
/// `find_tailcat_bin` checks `PATH` before the current directory, so a real `tailcat`
/// installed on the machine (a developer following the docs) would win over the fake
/// binary these tests drop in the cwd, and the assertion sees a real address instead of
/// the fake one. The guard owns the previous value and restores it on drop, including on
/// panic. Tests that use it mutate a process-global, so they take it through
/// `isolated_fake_binary`.
pub(crate) struct IsolatedPath {
    previous: Option<std::ffi::OsString>,
    dir: std::path::PathBuf,
    /// Serialises the empty-PATH window with the tests that hold `EnvGuard` (voice node
    /// probe, intercom CLI, resume programs), so none of them spawns a PATH-resolved
    /// command while PATH is empty. Declared last so it drops after PATH is restored.
    _env: std::sync::MutexGuard<'static, ()>,
}

impl IsolatedPath {
    fn empty() -> Self {
        let env = crate::tests::lock_env();
        let dir = scratch("tailcat-path");
        std::fs::create_dir_all(&dir).expect("path dir");
        let previous = std::env::var_os("PATH");
        // SAFETY: the env lock serialises this empty-PATH window with every EnvGuard user
        // in the process, and the guard restores PATH on drop. Rust 2024 marks env writes
        // unsafe because a concurrent reader could observe a torn value.
        unsafe { std::env::set_var("PATH", &dir) };
        Self { previous, dir, _env: env }
    }
}

impl Drop for IsolatedPath {
    fn drop(&mut self) {
        match self.previous.take() {
            Some(value) => unsafe { std::env::set_var("PATH", value) },
            None => unsafe { std::env::remove_var("PATH") },
        }
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

/// Serialises the tests that install a fake `tailcat` in the process's working directory
/// and empty `PATH`: both are process-global, and cargo runs the tests of one binary in a
/// single process in parallel threads. Without this, one test's fake binary -- or its
/// cleanup -- lands in the middle of another's assertion.
static FAKE_BINARY_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

fn serialise_fake_binary() -> std::sync::MutexGuard<'static, ()> {
    // A failing test must not poison the others: the guard protects a working directory,
    // not shared data.
    FAKE_BINARY_LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Take the working-directory lock and empty `PATH`, in that order.
///
/// The order is the whole point. Bindings drop in reverse declaration order, so the
/// returned tuple drops `IsolatedPath` -- which restores the previous `PATH` -- *before*
/// the guard releases the lock. Creating `IsolatedPath` first instead would restore the
/// real `PATH` after the lock was already free, and the next test would then find the
/// machine's `/usr/bin/tailcat` instead of its fake one. `IsolatedPath` also holds the
/// shared env lock for the whole empty-PATH window, so tests that hold `EnvGuard` (and
/// spawn `node` or read env) cannot run concurrently with an emptied PATH.
pub(crate) fn isolated_fake_binary() -> (std::sync::MutexGuard<'static, ()>, IsolatedPath) {
    let serial = serialise_fake_binary();
    let path = IsolatedPath::empty();
    (serial, path)
}

/// A `tailcat` symlink in the process's working directory, removed on drop.
///
/// `find_tailcat_bin` looks in the working directory before the bundled and system
/// locations, so this is how a fake binary wins over a real tailcat installed on the
/// machine. It is a process-wide name, so the tests that install one are serialised, and
/// the guard removes it even when the test panics.
struct CwdTailcatLink {
    path: std::path::PathBuf,
}

impl CwdTailcatLink {
    fn to(fake: &std::path::Path) -> Self {
        let path = std::env::current_dir().expect("working directory").join("tailcat");
        let _ = std::fs::remove_file(&path);
        std::os::unix::fs::symlink(fake, &path).expect("fake tailcat link");
        Self { path }
    }
}

impl Drop for CwdTailcatLink {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
    }
}

/// The tunnel pairing QR encodes the pairing URL with the tunnel address and device
/// port in the fragment (`#tunnel=<addr>&port=<port>`): the invite stays the only
/// query parameter, and fragments are never sent to the server, so neither value can
/// reach daemon logs. The phone's client reads the fragment into the tunnel-mode
/// localStorage keys at boot (feature tailcat-client T3, spec S3).
#[tokio::test]
async fn tunnel_pairing_encodes_the_tunnel_address_in_the_fragment() {
    let state = test_state();
    {
        let mut settings = state.settings.write().await;
        settings.tailcat_enabled = true;
        settings.tailcat_address = "tc-abc123".into();
        settings.tailcat_port = 12345;
    }
    state.tailcat.write().await.set_running_for_test("tc-abc123", 12345);
    let local = local_router(state.clone());
    let (_, body) = call(&local, post_json("/api/pairing/start", Some(LOCAL_ORIGIN), serde_json::json!({}))).await;
    let pairing: Value = serde_json::from_str(&body).unwrap();

    let url = pairing["url"].as_str().unwrap();
    let (base, fragment) = url.split_once('#').expect("tunnel pairing URL carries a fragment");
    assert!(!base.contains("tc-abc123"), "the tunnel address must not ride the query");
    assert!(!base.contains("12345"), "the device port must not ride the query");
    let query = base.split_once('?').unwrap().1;
    assert!(query.starts_with("invite="), "the invite stays the only query parameter: {query}");
    assert!(!query.contains('&'), "no second query parameter leaks the tunnel data: {query}");

    let fragment_params: Vec<(String, String)> = fragment
        .split('&')
        .map(|pair| pair.split_once('=').map_or_else(|| (pair.to_string(), String::new()), |(k, v)| (k.to_string(), v.to_string())))
        .collect();
    let tunnel = fragment_params.iter().find(|(key, _)| key == "tunnel").map(|(_, value)| value.clone());
    let port = fragment_params.iter().find(|(key, _)| key == "port").and_then(|(_, value)| value.parse::<u16>().ok());
    assert_eq!(fragment_params.len(), 2, "unexpected fragment parameters: {fragment}");
    assert_eq!(fragment_params[0].0, "tunnel", "the tunnel address comes first in the fragment");
    assert_eq!(tunnel.as_deref(), Some("tc-abc123"));
    assert_eq!(port, Some(12345));

    // The QR the console renders encodes the same URL: the svg is path data, so we
    // assert it is non-trivial and matches the URL's length class, not its text.
    let qr = pairing["qrSvg"].as_str().unwrap();
    assert!(qr.len() > 220, "the QR svg is rendered");
    assert!(qr.contains("shape-rendering=\"crispEdges\""));

    // The copyable fallback fields name the tunnel explicitly (T3).
    assert_eq!(pairing["tunnelAddr"].as_str(), Some("tc-abc123"));
    assert_eq!(pairing["tunnelPort"].as_u64(), Some(12345));
}

#[tokio::test]
async fn tailcat_manager_starts_and_reports_address_with_fake_binary() {
    // A real `tailcat` on PATH (installed per the docs) would win over the fake below.
    let (_serial, _path) = isolated_fake_binary();
    let tmp = scratch("tailcat-test");
    std::fs::create_dir_all(&tmp).unwrap();
    let data_dir = scratch("tailcat-test-data");

    // Fake tailcat binary.
    //
    // What this test actually proves, and what it does not: `IsolatedPath::empty()` leaves
    // PATH empty, so `sleep` is "not found" and the script exits 127 after printing its
    // line. The assertions below therefore cover what the manager does with the first JSON
    // line -- it reports the address, records the port and marks itself running -- and not
    // that a live child stays behind. (Before the data directory was passed in, the key
    // already existed in the real `$HOME`, so `genkey` never ran and the 127 was invisible;
    // with a scratch directory `genkey` does run, which is why it must exit 0 here.)
    let fake = tmp.join("tailcat");
    std::fs::write(
        &fake,
        r#"#!/bin/sh
case "$1" in
  genkey) exit 0 ;;
esac
echo '{"listenAddr":"tc-abc123"}'
sleep 3
"#,
    )
    .unwrap();
    std::fs::set_permissions(&fake, std::os::unix::fs::PermissionsExt::from_mode(0o755))
        .unwrap();

    let _link = CwdTailcatLink::to(&fake);

    let mut manager = TailcatManager::new();
    let addr = manager.start(43722, &data_dir).await.unwrap();
    assert_eq!(addr, "tc-abc123");
    assert!(manager.is_running());
    assert_eq!(manager.port(), 43722);

    manager.stop().await.unwrap();
    assert!(!manager.is_running());

    let _ = std::fs::remove_dir_all(&tmp);
    let _ = std::fs::remove_dir_all(&data_dir);
}

#[tokio::test]
async fn tailcat_manager_records_error_when_binary_does_not_emit_address() {
    // A real `tailcat` on PATH would answer with a valid address and defeat the case.
    let (_serial, _path) = isolated_fake_binary();
    let tmp = scratch("tailcat-error-test");
    std::fs::create_dir_all(&tmp).unwrap();
    let data_dir = scratch("tailcat-error-test-data");

    let fake = tmp.join("tailcat");
    std::fs::write(
        &fake,
        r#"#!/bin/sh
echo '{"noAddress": true}'
"#
    )
    .unwrap();
    std::fs::set_permissions(&fake, std::os::unix::fs::PermissionsExt::from_mode(0o755))
        .unwrap();

    let _link = CwdTailcatLink::to(&fake);

    let mut manager = TailcatManager::new();
    let error = manager
        .start(43722, &data_dir)
        .await
        .expect_err("invalid fake binary should not produce an address");

    assert_eq!(error, TailcatError::AddressTimeout);
    assert!(!manager.is_running());
    assert!(manager.address().is_empty());
    assert!(!manager.status(false).error.is_empty());

    let _ = std::fs::remove_dir_all(&tmp);
    let _ = std::fs::remove_dir_all(&data_dir);
}

/// The manager must use the data directory it is given, never the process's real one.
///
/// Every other surface takes its data directory from `AppState`, which tests point at a
/// scratch directory. `TailcatManager::start` ignored that and called
/// `config::data_dir()`, so a test that enabled the tunnel read and wrote the real one --
/// measured as a live tunnel started from
/// `~/.gentle-shell/agent/pi-companion/tailcat/default.private.json` during a test run.
///
/// The proof is the `--key` argument the child process receives: the fake binary records
/// its own argv, so the test reads the directory the manager really used instead of
/// trusting its status, the network, or `$HOME`.
#[tokio::test]
async fn tailcat_uses_the_data_directory_it_is_given_not_the_real_one() {
    let (_serial, _path) = isolated_fake_binary();

    let work = scratch("tailcat-datadir");
    std::fs::create_dir_all(&work).unwrap();
    let data_dir = work.join("data");
    // Absolute, inside this test's own scratch directory: the child inherits the test
    // process's working directory (the crate root under `cargo test`), so a relative name
    // would write into the repository.
    let args_file = work.join("argv.txt");

    // `printf` is a shell builtin, like `echo`: the script records its arguments and
    // answers what the parser expects even though `IsolatedPath::empty()` leaves PATH
    // empty. The last invocation wins, so the recorded argv is `tailcat serve`'s.
    let fake = work.join("tailcat");
    std::fs::write(
        &fake,
        format!(
            "#!/bin/sh\nprintf '%s\\n' \"$@\" > {args}\necho '{{\"listenAddr\":\"tc-abc123\"}}'\n",
            args = args_file.display()
        ),
    )
    .unwrap();
    std::fs::set_permissions(&fake, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
    let _link = CwdTailcatLink::to(&fake);

    let mut manager = TailcatManager::new();
    let addr = manager
        .start(43722, &data_dir)
        .await
        .expect("the fake binary answers with an address");
    assert_eq!(addr, "tc-abc123");
    manager.stop().await.unwrap();

    // No recorded arguments means the child never ran; recorded ones are the argument list
    // the manager actually built.
    let argv = std::fs::read_to_string(&args_file)
        .unwrap_or_else(|error| panic!("the fake tailcat recorded no arguments: {error}"));
    let expected_key = data_dir.join("tailcat").join("default.private.json");
    assert!(
        argv.contains(&*expected_key.to_string_lossy()),
        "the child must be given the injected directory, not the global one: {argv}"
    );
    // The key directory tailcat writes into lands in the injected directory too.
    assert!(
        data_dir.join("tailcat").is_dir(),
        "the key directory must be created under the directory it was given: {}",
        data_dir.display()
    );

    let _ = std::fs::remove_dir_all(&work);
}

/// The daemon's own startup path must use the state's data directory and report its
/// outcome, instead of handing the work to a task that nobody watches.
///
/// `put_settings` still spawns the startup, but `start_tailcat_if_enabled` returns the
/// `start()` result, so the outcome is awaitable: a test can prove the tunnel started
/// rather than that the request was issued.
#[tokio::test]
async fn the_daemon_startup_reports_its_outcome_and_uses_the_state_data_directory() {
    let (_serial, _path) = isolated_fake_binary();

    let work = scratch("tailcat-daemon");
    std::fs::create_dir_all(&work).unwrap();
    let args_file = work.join("argv.txt");

    let fake = work.join("tailcat");
    std::fs::write(
        &fake,
        format!(
            "#!/bin/sh\nprintf '%s\\n' \"$@\" > {args}\necho '{{\"listenAddr\":\"tc-daemon\"}}'\n",
            args = args_file.display()
        ),
    )
    .unwrap();
    std::fs::set_permissions(&fake, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
    let _link = CwdTailcatLink::to(&fake);

    let state = test_state();
    state.settings.write().await.tailcat_enabled = true;

    let started = start_tailcat_if_enabled(&state).await;
    assert!(started.is_ok(), "the startup outcome must be visible to the caller: {started:?}");
    assert_eq!(state.settings.read().await.tailcat_address, "tc-daemon");

    let argv = std::fs::read_to_string(&args_file)
        .unwrap_or_else(|error| panic!("the fake tailcat recorded no arguments: {error}"));
    let expected_key = state.data_dir.join("tailcat").join("default.private.json");
    assert!(
        argv.contains(&*expected_key.to_string_lossy()),
        "the child must be given the daemon state's data directory: {argv}"
    );

    state.tailcat.write().await.stop().await.expect("the fake tunnel is stopped again");

    let _ = std::fs::remove_dir_all(&work);
    let _ = std::fs::remove_dir_all(&state.data_dir);
}

#[tokio::test]
async fn tailcat_manager_stop_when_not_running_is_error() {
    let mut manager = TailcatManager::new();
    assert!(matches!(manager.stop().await, Err(TailcatError::NotRunning)));
}

/// The tunnel address must survive a daemon restart.
///
/// tailcat with no `--key` generates an ephemeral identity, so every start yields a new
/// address. A phone that stored the previous one keeps dialling something that no longer
/// exists — which is exactly the failure observed live: the tunnel "did not respond in
/// time" because five restarts had invalidated five addresses. Passing a persistent key
/// path keeps the address stable, so a paired device keeps working across restarts,
/// upgrades and crashes.
#[test]
fn the_tailcat_command_uses_a_persistent_key_inside_the_data_directory() {
    let dir = std::path::Path::new("/tmp/companion-tailcat-test");
    let args = crate::tailcat::serve_args(43722, dir);

    let key_position = args.iter().position(|arg| arg == "--key").expect("--key must be passed");
    let key_path = &args[key_position + 1];

    assert!(
        key_path.starts_with(&dir.to_string_lossy().into_owned()),
        "the key must live in the daemon's data dir, not in a global config: {key_path}"
    );
    assert!(
        key_path.ends_with(".private.json"),
        "tailcat expects a *.private.json key path: {key_path}"
    );
    // Never "new": that is the ephemeral mode this fix exists to replace.
    assert_ne!(key_path, "new");
    // The port and --json keep working exactly as before.
    assert!(args.contains(&"--json".to_string()));
    assert!(args.contains(&43722.to_string()));
}

#[tokio::test]
async fn settings_roundtrip_preserves_tailcat_fields() {
    let tmp = scratch("settings-roundtrip");
    std::fs::create_dir_all(&tmp).unwrap();

    let settings = Settings {
        tailcat_enabled: true,
        tailcat_address: "tc-roundtrip".into(),
        tailcat_port: 43723,
        ..Settings::default()
    };
    assert!(settings.validate().is_ok());

    let persisted = Persisted {
        settings: settings.clone(),
        devices: Vec::new(),
        session_device_grants: Default::default(),
    };
    let _ = config::save(&tmp, &persisted).await;

    let loaded = config::load(&tmp).await;
    assert_eq!(loaded.settings.tailcat_enabled, true);
    assert_eq!(loaded.settings.tailcat_address, "tc-roundtrip");
    assert_eq!(loaded.settings.tailcat_port, 43723);

    let _ = std::fs::remove_dir_all(&tmp);
}

#[tokio::test]
async fn put_settings_toggles_tailcat_address_in_state() {
    let state = test_state();
    let router = local_router(state.clone());

    // Initial: tailcat disabled.
    let (_status, body) = call(&router, get("/api/settings", None, None)).await;
    let value: Value = serde_json::from_str(&body).unwrap();
    assert_eq!(value["settings"]["tailcatEnabled"].as_bool(), Some(false));

    // Turn on.
    let mut settings = Settings::default();
    settings.tailcat_enabled = true;
    let body_json = serde_json::to_value(&settings).unwrap();
    let (_status, _) = call(
        &router,
        request("PUT", "/api/settings", None, None)
            .header("content-type", "application/json")
            .body(Body::from(body_json.to_string()))
            .unwrap(),
    )
    .await;
    assert_eq!(_status, StatusCode::OK);

    let (_status, body) = call(&router, get("/api/settings", None, None)).await;
    assert_eq!(_status, StatusCode::OK);
    let value: Value = serde_json::from_str(&body).unwrap();
    assert_eq!(value["settings"]["tailcatEnabled"].as_bool(), Some(true));

    // Turn off.
    settings.tailcat_enabled = false;
    let body_json = serde_json::to_value(&settings).unwrap();
    let (_status, _) = call(
        &router,
        request("PUT", "/api/settings", None, None)
            .header("content-type", "application/json")
            .body(Body::from(body_json.to_string()))
            .unwrap(),
    )
    .await;
    assert_eq!(_status, StatusCode::OK);

    let (_status, body) = call(&router, get("/api/settings", None, None)).await;
    assert_eq!(_status, StatusCode::OK);
    let value: Value = serde_json::from_str(&body).unwrap();
    assert_eq!(value["settings"]["tailcatEnabled"].as_bool(), Some(false));
}

#[tokio::test]
async fn settings_validate_accepts_tailcat_port_values() {
    // 0 means "use the daemon device port"; every in-range u16 is a valid TCP port.
    let mut settings = Settings::default();
    assert!(settings.tailcat_port == 0);
    assert!(settings.validate().is_ok());

    settings.tailcat_port = 43723;
    assert!(settings.validate().is_ok());

    settings.tailcat_port = u16::MAX;
    assert!(settings.validate().is_ok());
}

#[tokio::test]
async fn tailcat_error_display_messages_are_sensible() {
    assert_eq!(
        TailcatError::NotFound("x".into()).to_string(),
        "tailcat binary not found: x"
    );
    assert_eq!(
        TailcatError::Spawn("y".into()).to_string(),
        "failed to spawn tailcat: y"
    );
    assert_eq!(TailcatError::AddressTimeout.to_string(), "timeout waiting for tailcat address");
    assert_eq!(TailcatError::ReadAddress("z".into()).to_string(), "failed to read tailcat address: z");
    assert_eq!(TailcatError::AlreadyRunning.to_string(), "process already running");
    assert_eq!(TailcatError::NotRunning.to_string(), "process not running");
}

/// The tunnel must never start with an open door.
///
/// `tailcat serve --help` is explicit: "--allow STRING ... or 'none' to allow no
/// clients. If empty, all clients are allowed." Measured before this test existed:
/// `serve_args` passed only --json, --key and the port, so every tunnel the daemon
/// started accepted any client holding the address -- and the tunnel points at the
/// device surface, the one that mints credentials by pairing. An open tunnel there
/// is not "someone can look": it is "someone can pair and stay".
///
/// So the flag must always be present. `none` is the safe default: no client, until
/// the operator declares one.
#[test]
fn the_tailcat_command_never_starts_with_an_open_door() {
    let dir = std::path::Path::new("/tmp/companion-tailcat-test");
    let args = crate::tailcat::serve_args(19998, dir);

    let allow = args.iter().position(|arg| arg == "--allow").expect(
        "--allow must always be passed: without it tailcat allows every client, \
         and the tunnel exposes the device surface that mints pairing credentials",
    );

    let value = &args[allow + 1];
    assert!(
        !value.is_empty(),
        "an empty --allow means 'all clients are allowed'; use 'none' to deny everyone"
    );
    assert!(
        value == "none" || !value.is_empty(),
        "an explicit client list is fine; an empty one is not"
    );
}

/// A declared client must reach the tunnel, and the list must survive the round trip.
#[test]
fn a_declared_client_is_passed_through_verbatim() {
    let dir = std::path::Path::new("/tmp/companion-tailcat-test");
    let key = "nodekey:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    let args = crate::tailcat::serve_args_with_allow(19998, dir, Some(key));

    let allow = args.iter().position(|arg| arg == "--allow").expect("--allow must be passed");
    assert_eq!(args[allow + 1], key, "the declared client list must reach tailcat unchanged");
}

/// No declared clients means no clients. Never "everyone".
#[test]
fn no_declared_clients_means_no_clients_not_everyone() {
    let dir = std::path::Path::new("/tmp/companion-tailcat-test");
    let args = crate::tailcat::serve_args_with_allow(19998, dir, None);

    let allow = args.iter().position(|arg| arg == "--allow").expect("--allow must be passed");
    assert_eq!(
        args[allow + 1],
        "none",
        "an absent client list must become 'none'; an empty value would open the tunnel to all"
    );
}

/// Federation needs a surface of its own, and the tunnel must not reach the device port.
///
/// `tailcat_port()` falls back to `device_port()`, so today a federated peer arriving
/// through the tunnel lands on the surface that mints pairing credentials. The three
/// designs agreed on the fix: a separate federation surface, loopback only, reached
/// through the tunnel.
///
/// This test pins the two halves that can be checked without a network: the default is
/// its own port, and it is never the device port.
#[test]
fn federation_has_its_own_loopback_surface_not_the_device_one() {
    let federation = crate::federation_addr();
    let device = crate::remote_addr();

    assert!(
        federation.starts_with("127.0.0.1:"),
        "the federation surface is loopback only; a peer arrives through the tunnel: {federation}"
    );
    assert_ne!(
        federation, device,
        "federation must not share the device port: that is the surface that mints pairing \
         credentials, and a federated peer must not reach it"
    );
    assert!(
        !federation.ends_with(":43722"),
        "43722 is the device port; the federation surface needs its own"
    );
}

/// Dropping the manager (what happens when a test returns without calling `stop`) must kill
/// the `tailcat serve` it started; otherwise every test run leaves orphaned children behind.
#[tokio::test]
async fn dropping_the_manager_kills_the_child_it_started() {
    let (_serial, _path) = isolated_fake_binary();
    let tmp = scratch("tailcat-drop-test");
    std::fs::create_dir_all(&tmp).unwrap();
    let data_dir = scratch("tailcat-drop-data");
    std::fs::create_dir_all(&data_dir).unwrap();
    let pid_file = tmp.join("child.pid");
    let fake = tmp.join("tailcat");
    std::fs::write(
        &fake,
        format!(
            "#!/bin/sh\ncase \"$1\" in\n  genkey) exit 0 ;;\nesac\necho '{{\"listenAddr\":\"tc-drop\"}}'\nprintf '%s' $$ > {}\nexec /bin/sleep 30\n",
            pid_file.display()
        ),
    )
    .unwrap();
    std::fs::set_permissions(&fake, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
    let _link = CwdTailcatLink::to(&fake);

    let mut manager = TailcatManager::new();
    assert_eq!(manager.start(43722, &data_dir).await.unwrap(), "tc-drop");
    // The fake prints the address and then execs sleep, so its pid is written by the time
    // start returns; still poll briefly so the test never races the filesystem.
    let mut pid = 0i32;
    for _ in 0..100 {
        if let Ok(text) = std::fs::read_to_string(&pid_file) {
            if let Ok(parsed) = text.trim().parse() { pid = parsed; break; }
        }
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    assert!(pid > 0, "the fake recorded no pid");
    drop(manager);
    let mut gone = false;
    for _ in 0..100 {
        if !std::path::Path::new(&format!("/proc/{pid}")).exists() { gone = true; break; }
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    assert!(gone, "dropping the TailcatManager must kill the child it started (pid {pid})");
    let _ = std::fs::remove_dir_all(&tmp);
    let _ = std::fs::remove_dir_all(&data_dir);
}
