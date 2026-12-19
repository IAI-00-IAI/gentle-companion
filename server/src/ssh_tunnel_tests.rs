use super::*;

use crate::config::Settings;
use crate::ssh_tunnel::{SshError, SshManager, SshParams, ssh_args};
use crate::tests::tailcat_tests::isolated_fake_binary;
use crate::tests::{call, put_json, test_state};

fn scratch(label: &str) -> std::path::PathBuf {
    std::env::temp_dir().join(format!("pi-companion-ssh-{label}-{}", Uuid::new_v4().simple()))
}

/// An `ssh` symlink in the process's working directory, removed on drop — the finder looks there
/// after PATH, so a fake beats a real ssh installed on the machine. Guarded like tailcat's.
struct CwdSshLink {
    path: std::path::PathBuf,
}

impl CwdSshLink {
    fn to(fake: &std::path::Path) -> Self {
        let path = std::env::current_dir().expect("working directory").join("ssh");
        let _ = std::fs::remove_file(&path);
        std::os::unix::fs::symlink(fake, &path).expect("fake ssh link");
        Self { path }
    }
}

impl Drop for CwdSshLink {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
    }
}

fn params(host: &str, user: &str, bind: &str, target_port: u16) -> SshParams {
    SshParams {
        host: host.into(),
        user: user.into(),
        port: 2222,
        key_path: "/keys/id_ed25519".into(),
        remote_bind: bind.into(),
        target_host: "127.0.0.1".into(),
        target_port,
    }
}

#[test]
fn ssh_args_keep_the_safe_options_and_forward_to_the_decided_target() {
    let args = ssh_args(&params("vps.example", "ricardo", "0.0.0.0:443", 43723));

    for flag in ["-N", "-T"] {
        assert!(args.contains(&flag.to_string()), "{flag} missing: {args:?}");
    }
    for option in [
        "BatchMode=yes",
        "StrictHostKeyChecking=accept-new",
        "ExitOnForwardFailure=yes",
        "ServerAliveInterval=15",
        "ServerAliveCountMax=3",
        "ConnectTimeout=10",
    ] {
        assert!(args.contains(&option.to_string()), "option {option} missing: {args:?}");
    }
    let p = args.iter().position(|arg| arg == "-p").expect("-p");
    assert_eq!(args[p + 1], "2222");
    let i = args.iter().position(|arg| arg == "-i").expect("-i");
    assert_eq!(args[i + 1], "/keys/id_ed25519");
    let r = args.iter().position(|arg| arg == "-R").expect("-R");
    assert_eq!(args[r + 1], "0.0.0.0:443:127.0.0.1:43723", "the -R spec ends at the local target the daemon chose");
    assert_eq!(args.last().map(String::as_str), Some("ricardo@vps.example"), "destination is last");

    // Defaults: no -p for port 0, no -i for an empty key; port-only remote bind is kept as typed.
    let minimal = ssh_args(&SshParams {
        host: "vps.example".into(), user: "ricardo".into(), port: 0, key_path: "".into(),
        remote_bind: "443".into(), target_host: "127.0.0.1".into(), target_port: 43722,
    });
    assert!(!minimal.contains(&"-p".to_string()), "{minimal:?}");
    assert!(!minimal.contains(&"-i".to_string()), "{minimal:?}");
    let r = minimal.iter().position(|arg| arg == "-R").unwrap();
    assert_eq!(minimal[r + 1], "443:127.0.0.1:43722");
}

#[test]
fn settings_validate_the_ssh_fields_and_refuse_anything_that_could_be_an_option() {
    let mut settings = Settings { ssh_enabled: true, ..Settings::default() };
    assert!(settings.validate().is_err(), "enabled with no host must be refused");
    settings.ssh_host = "vps.example".into();
    assert!(settings.validate().is_err(), "no user");
    settings.ssh_user = "ricardo".into();
    assert!(settings.validate().is_err(), "no remote bind");
    settings.ssh_remote_bind = "0.0.0.0:443".into();
    assert!(settings.validate().is_ok());

    for bad_host in ["-oProxyCommand=x", "vps example", "vps\n.example"] {
        settings.ssh_host = bad_host.into();
        assert!(settings.validate().is_err(), "host {bad_host:?} must be refused");
    }
    settings.ssh_host = "vps.example".into();
    settings.ssh_user = "-oX".into();
    assert!(settings.validate().is_err(), "a user starting with - is an option");
    settings.ssh_user = "ricardo".into();

    for bad_bind in ["nonsense", "0.0.0.0:0", "0.0.0.0:99999", "-x:443"] {
        settings.ssh_remote_bind = bad_bind.into();
        assert!(settings.validate().is_err(), "remote bind {bad_bind:?} must be refused");
    }
    settings.ssh_remote_bind = "443".into();
    assert!(settings.validate().is_ok(), "port-only remote bind is valid ssh -R syntax");
    settings.ssh_remote_bind = "127.0.0.1:43723".into();
    assert!(settings.validate().is_ok());

    settings.ssh_key_path = "/keys/my key".into();
    assert!(settings.validate().is_err(), "a key path with a space must be refused");
    settings.ssh_key_path = "/keys/id".into();
    settings.ssh_port = 2222;
    assert!(settings.validate().is_ok());
}

#[tokio::test]
async fn ssh_manager_connects_with_a_fake_binary_and_reports_status() {
    let (_serial, _path) = isolated_fake_binary();
    let work = scratch("ready");
    std::fs::create_dir_all(&work).unwrap();
    let key = work.join("id");
    std::fs::write(&key, "fake").unwrap();
    let fake = work.join("ssh");
    std::fs::write(&fake, "#!/bin/sh\n/bin/sleep 10\n").unwrap();
    std::fs::set_permissions(&fake, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
    let _link = CwdSshLink::to(&fake);

    let mut manager = SshManager::new();
    let mut p = params("vps.example", "ricardo", "0.0.0.0:443", 43723);
    p.key_path = key.to_string_lossy().into_owned();
    manager.start(p).await.expect("a live ssh child is connected");
    assert!(manager.is_active());
    let status = manager.status(true);
    assert!(status.running);
    assert_eq!(status.host, "vps.example");
    assert!(status.error.is_empty());

    manager.stop().await.expect("stop");
    assert!(!manager.is_active());
    assert!(!manager.status(false).running);
    assert!(matches!(manager.stop().await, Err(SshError::NotRunning)));

    let _ = std::fs::remove_dir_all(&work);
}

#[tokio::test]
async fn ssh_manager_reports_the_stderr_line_when_ssh_exits_and_a_missing_key() {
    let (_serial, _path) = isolated_fake_binary();
    let work = scratch("fail");
    std::fs::create_dir_all(&work).unwrap();
    let key = work.join("id");
    std::fs::write(&key, "fake").unwrap();
    let fake = work.join("ssh");
    std::fs::write(&fake, "#!/bin/sh\necho 'Permission denied (publickey).' >&2\nexit 255\n").unwrap();
    std::fs::set_permissions(&fake, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
    let _link = CwdSshLink::to(&fake);

    let mut manager = SshManager::new();
    let mut p = params("vps.example", "ricardo", "0.0.0.0:443", 43723);
    p.key_path = key.to_string_lossy().into_owned();
    let error = manager.start(p).await.expect_err("ssh that exits must not look connected");
    let SshError::StartFailed(message) = error else { panic!("expected StartFailed, got {error:?}") };
    assert!(message.contains("Permission denied"), "the stderr line is the error: {message}");
    let status = manager.status(true);
    assert!(!status.running);
    assert!(status.error.contains("Permission denied"));
    // The supervisor kept retrying in the background; stopping it must work even though it never connected.
    manager.stop().await.expect("the supervisor is stopped");

    // A key path that does not exist fails before any ssh runs.
    let mut manager = SshManager::new();
    let mut p = params("vps.example", "ricardo", "0.0.0.0:443", 43723);
    p.key_path = "/nonexistent/key/path".into();
    let error = manager.start(p).await.expect_err("a missing key is an immediate failure");
    let SshError::StartFailed(message) = error else { panic!("expected StartFailed, got {error:?}") };
    assert!(message.contains("ssh key not found"), "{message}");
    assert!(!manager.is_active(), "no supervisor is left behind for a missing key");

    let _ = std::fs::remove_dir_all(&work);
}

#[tokio::test]
async fn put_settings_validates_ssh_and_turning_it_off_stops_the_child() {
    let (_serial, _path) = isolated_fake_binary();
    let work = scratch("put");
    std::fs::create_dir_all(&work).unwrap();
    let fake = work.join("ssh");
    std::fs::write(&fake, "#!/bin/sh\n/bin/sleep 10\n").unwrap();
    std::fs::set_permissions(&fake, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
    let _link = CwdSshLink::to(&fake);

    let state = test_state();
    let router = local_router(state.clone());

    // Enabling with no host is refused and changes nothing.
    let (status, _) = call(&router, put_json("/api/settings", Some(CONSOLE_ORIGIN), serde_json::json!({"sshEnabled": true}))).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert!(!state.settings.read().await.ssh_enabled);

    // Configure everything while off, then enable.
    let (status, body) = call(&router, put_json("/api/settings", Some(CONSOLE_ORIGIN), serde_json::json!({
        "sshHost": "vps.example",
        "sshUser": "ricardo",
        "sshPort": 2222,
        "sshRemoteBind": "0.0.0.0:443",
        "publicUrl": "https://companion.example.com",
    }))).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let (_, body) = call(&router, get("/api/settings", Some(CONSOLE_ORIGIN), None)).await;
    let value: Value = serde_json::from_str(&body).unwrap();
    assert_eq!(value["settings"]["sshHost"], "vps.example");
    assert_eq!(value["settings"]["sshUser"], "ricardo");
    assert_eq!(value["settings"]["sshPort"], 2222);
    assert_eq!(value["settings"]["sshRemoteBind"], "0.0.0.0:443");

    // Start it the way the daemon would, then turn it off through the settings route.
    assert!(start_ssh_if_enabled(&state).await.is_ok(), "disabled is not an error");
    assert!(!state.ssh.read().await.is_active(), "disabled: nothing starts");

    {
        let mut settings = state.settings.read().await.clone();
        settings.ssh_enabled = true;
        *state.settings.write().await = settings.validate().unwrap();
    }
    start_ssh_if_enabled(&state).await.expect("the fake ssh stays alive and is connected");
    assert!(state.ssh.read().await.is_active());

    let (status, body) = call(&router, put_json("/api/settings", Some(CONSOLE_ORIGIN), serde_json::json!({"sshEnabled": false}))).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert!(!state.settings.read().await.ssh_enabled);
    assert!(!state.ssh.read().await.is_active(), "turning ssh off stops the supervisor and its child");
    assert_eq!(state.settings.read().await.ssh_host, "vps.example", "the configuration is kept");
    assert_eq!(state.settings.read().await.public_url, "https://companion.example.com", "the operator's Public address is untouched");

    let _ = std::fs::remove_dir_all(&work);
    let _ = std::fs::remove_dir_all(&state.data_dir);
}

#[tokio::test]
async fn any_tunnel_including_ssh_keeps_the_loopback_mirror_needed() {
    let state = test_state();
    assert!(!any_tunnel_enabled(&state).await);
    state.settings.write().await.ssh_enabled = true;
    assert!(any_tunnel_enabled(&state).await, "ssh alone needs the loopback mirror too (it connects from 127.0.0.1)");
}

/// A settings page opened late has no `ssh.update` frame to wait for: the live status must
/// travel with GET /api/settings, like `tailcatStatus` does.
#[tokio::test]
async fn settings_report_the_live_ssh_status_for_a_page_opened_late() {
    let (_serial, _path) = isolated_fake_binary();
    let work = scratch("late");
    std::fs::create_dir_all(&work).unwrap();
    let fake = work.join("ssh");
    std::fs::write(&fake, "#!/bin/sh\n/bin/sleep 10\n").unwrap();
    std::fs::set_permissions(&fake, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
    let _link = CwdSshLink::to(&fake);

    let state = test_state();
    let router = local_router(state.clone());
    let (_, body) = call(&router, get("/api/settings", Some(CONSOLE_ORIGIN), None)).await;
    let value: Value = serde_json::from_str(&body).unwrap();
    assert_eq!(value["sshStatus"]["enabled"], false);
    assert_eq!(value["sshStatus"]["running"], false);

    {
        let mut settings = state.settings.read().await.clone();
        settings.ssh_enabled = true;
        settings.ssh_host = "vps.example".into();
        settings.ssh_user = "ricardo".into();
        settings.ssh_remote_bind = "0.0.0.0:443".into();
        *state.settings.write().await = settings.validate().unwrap();
    }
    start_ssh_if_enabled(&state).await.expect("the fake ssh is connected");

    let (_, body) = call(&router, get("/api/settings", Some(CONSOLE_ORIGIN), None)).await;
    let value: Value = serde_json::from_str(&body).unwrap();
    assert_eq!(value["sshStatus"]["enabled"], true);
    assert_eq!(value["sshStatus"]["running"], true, "a late-opened page must see green, not wait for a frame");
    assert_eq!(value["sshStatus"]["host"], "vps.example");
    assert_eq!(value["sshStatus"]["error"], "");

    stop_ssh(&state).await;
    let (_, body) = call(&router, get("/api/settings", Some(CONSOLE_ORIGIN), None)).await;
    let value: Value = serde_json::from_str(&body).unwrap();
    assert_eq!(value["sshStatus"]["running"], false);

    let _ = std::fs::remove_dir_all(&work);
    let _ = std::fs::remove_dir_all(&state.data_dir);
}
