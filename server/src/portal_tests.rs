use super::*;

use crate::config::{self, Persisted, Settings};
use crate::portal::{PortalError, PortalManager, expose_args, ready_url_from_line};
use crate::tests::tailcat_tests::isolated_fake_binary;
use crate::tests::{call, put_json, test_state};

fn scratch(label: &str) -> std::path::PathBuf {
    std::env::temp_dir().join(format!("pi-companion-portal-{label}-{}", Uuid::new_v4().simple()))
}

/// A `portal` symlink in the process's working directory, removed on drop. Same trick as the
/// tailcat tests: the finder looks in the working directory before system locations, so a fake
/// wins over a real `portal` installed on the machine, and the guard removes it on panic too.
struct CwdPortalLink {
    path: std::path::PathBuf,
}

impl CwdPortalLink {
    fn to(fake: &std::path::Path) -> Self {
        let path = std::env::current_dir().expect("working directory").join("portal");
        let _ = std::fs::remove_file(&path);
        std::os::unix::fs::symlink(fake, &path).expect("fake portal link");
        Self { path }
    }
}

impl Drop for CwdPortalLink {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
    }
}

#[test]
fn ready_url_comes_from_the_relay_status_record_preferring_the_granted_alias() {
    let alias = r#"{"level":"info","event":"relay_status","relay_url":"https://relay.example","state":"ready","public_url":"https://abc.identity.relay.example","alias_url":"https://companion.relay.example","deselected":false,"message":"service ready at x"}"#;
    assert_eq!(
        ready_url_from_line(alias).as_deref(),
        Some("https://companion.relay.example"),
        "the short URL the relay granted is what the QR should carry"
    );

    let without_alias = r#"{"event":"relay_status","state":"ready","public_url":"https://abc.identity.relay.example"}"#;
    assert_eq!(
        ready_url_from_line(without_alias).as_deref(),
        Some("https://abc.identity.relay.example"),
        "without a granted name the canonical URL is the answer"
    );

    for ignored in [
        r#"{"event":"relay_status","state":"connecting","public_url":"https://x"}"#,
        r#"{"event":"relay_status","state":"failed","failure":"terminal"}"#,
        r#"{"level":"info","event":"other","state":"ready","public_url":"https://x"}"#,
        r#"not json"#,
        r#"{"event":"relay_status","state":"ready","public_url":"not-a-url"}"#,
    ] {
        assert_eq!(ready_url_from_line(ignored), None, "must be ignored: {ignored}");
    }
}

#[test]
fn expose_args_pin_the_device_port_only_and_turn_discovery_off() {
    let identity = std::path::Path::new("/data/portal/identity.json");
    let args = expose_args(43722, "https://relay.example/", "companion", identity);

    assert_eq!(args[0], "expose");
    assert_eq!(args[1], "127.0.0.1:43722", "only the device port, on loopback");
    assert!(args.contains(&"--relays".to_string()));
    assert!(args.contains(&"https://relay.example".to_string()), "trailing slash trimmed: {args:?}");
    assert!(args.contains(&"--discovery=false".to_string()), "never the public bootstrap relays");
    assert!(args.contains(&"--name".to_string()));
    assert!(args.contains(&"companion".to_string()));
    assert!(args.contains(&"--log-format".to_string()));
    assert!(args.contains(&"json".to_string()));
    let identity_position = args.iter().position(|arg| arg == "--identity-path").expect("identity path is passed");
    assert_eq!(args[identity_position + 1], identity.to_string_lossy());
    assert!(!args.iter().any(|arg| arg == "43721"), "the admin console port is never passed: {args:?}");

    let unnamed = expose_args(43722, "https://relay.example", "", identity);
    assert!(!unnamed.contains(&"--name".to_string()), "no --name when no name is set: {unnamed:?}");
}

#[tokio::test]
async fn portal_manager_starts_and_reports_the_url_with_a_fake_binary() {
    let (_serial, _path) = isolated_fake_binary();
    let tmp = scratch("fake");
    std::fs::create_dir_all(&tmp).unwrap();
    let data_dir = scratch("fake-data");

    let fake = tmp.join("portal");
    std::fs::write(
        &fake,
        r#"#!/bin/sh
echo '{"event":"relay_status","state":"connecting"}'
echo '{"event":"relay_status","state":"ready","public_url":"https://abc.relay.example","alias_url":"https://companion.relay.example"}'
/bin/sleep 10
"#,
    )
    .unwrap();
    std::fs::set_permissions(&fake, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
    let _link = CwdPortalLink::to(&fake);

    let mut manager = PortalManager::new();
    let url = manager.start(43722, "https://relay.example", "companion", &data_dir).await.unwrap();
    assert_eq!(url, "https://companion.relay.example");
    assert!(manager.is_running());
    assert_eq!(manager.port(), 43722);

    manager.stop().await.unwrap();
    assert!(!manager.is_running());
    assert!(manager.url().is_empty());

    let _ = std::fs::remove_dir_all(&tmp);
    let _ = std::fs::remove_dir_all(&data_dir);
}

#[tokio::test]
async fn portal_manager_reports_a_relay_failure_and_keeps_retrying() {
    let (_serial, _path) = isolated_fake_binary();
    let tmp = scratch("error");
    std::fs::create_dir_all(&tmp).unwrap();
    let data_dir = scratch("error-data");

    let fake = tmp.join("portal");
    std::fs::write(
        &fake,
        "#!/bin/sh\necho '{\"event\":\"relay_status\",\"state\":\"failed\",\"failure\":\"terminal\"}'\n/bin/sleep 10\n",
    )
    .unwrap();
    std::fs::set_permissions(&fake, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
    let _link = CwdPortalLink::to(&fake);

    let mut manager = PortalManager::new();
    let error = manager
        .start(43722, "https://relay.example", "companion", &data_dir)
        .await
        .expect_err("a relay that reports failed must not look started");
    let PortalError::RelayFailed(message) = error else { panic!("expected RelayFailed, got {error:?}") };
    assert!(message.contains("relay failed"), "the reason names the relay failure: {message}");
    assert!(manager.is_running(), "the supervisor stays for retries");
    let status = manager.status(true, "https://relay.example", "companion");
    assert!(!status.running);
    assert!(status.error.contains("relay failed"));
    assert!(manager.url().is_empty());

    manager.stop().await.expect("the supervisor is stopped");
    assert!(!manager.is_running());

    let _ = std::fs::remove_dir_all(&tmp);
    let _ = std::fs::remove_dir_all(&data_dir);
}

/// A child that stays alive while its relay stops serving must not leave a green URL: the
/// supervisor reads the state change, marks the tunnel down, and after the grace replaces the
/// child so a fresh lease (a new URL) is attempted.
#[tokio::test]
async fn portal_manager_replaces_a_child_whose_relay_stops_serving() {
    let (_serial, _path) = isolated_fake_binary();
    let tmp = scratch("degrade");
    std::fs::create_dir_all(&tmp).unwrap();
    let data_dir = scratch("degrade-data");
    let count_file = tmp.join("runs");

    let fake = tmp.join("portal");
    std::fs::write(
        &fake,
        format!(
            "#!/bin/sh\nif [ ! -f {count} ]; then echo 1 > {count}; echo '{{\"event\":\"relay_status\",\"state\":\"ready\",\"public_url\":\"https://first.relay.example\"}}'; /bin/sleep 0.15; echo '{{\"event\":\"relay_status\",\"state\":\"connecting\"}}'; /bin/sleep 10; else echo '{{\"event\":\"relay_status\",\"state\":\"ready\",\"public_url\":\"https://second.relay.example\"}}'; /bin/sleep 10; fi\n",
            count = count_file.display()
        ),
    )
    .unwrap();
    std::fs::set_permissions(&fake, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
    let _link = CwdPortalLink::to(&fake);

    let mut manager = PortalManager::new();
    let first = manager.start(43722, "https://relay.example", "companion", &data_dir).await.unwrap();
    assert_eq!(first, "https://first.relay.example");

    let mut saw_down = false;
    let deadline = tokio::time::Instant::now() + Duration::from_secs(4);
    loop {
        let status = manager.status(true, "https://relay.example", "companion");
        if !status.running && !status.error.is_empty() {
            saw_down = true;
        }
        if status.running && status.url == "https://second.relay.example" {
            break;
        }
        if tokio::time::Instant::now() >= deadline {
            panic!("the supervisor never recovered with a new URL; last status: {status:?}");
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert!(saw_down, "the degraded state must be visible while the relay is gone");

    manager.stop().await.unwrap();
    let _ = std::fs::remove_dir_all(&tmp);
    let _ = std::fs::remove_dir_all(&data_dir);
}

/// The watcher mirrors the supervisor into settings: when the relay drops, portalUrl (and the
/// Public address when the portal set it) stops advertising the dead URL.
#[tokio::test]
async fn portal_watcher_stops_announcing_a_dead_url_when_the_relay_fails() {
    let (_serial, _path) = isolated_fake_binary();
    let tmp = scratch("watch");
    std::fs::create_dir_all(&tmp).unwrap();
    let fake = tmp.join("portal");
    std::fs::write(
        &fake,
        "#!/bin/sh\necho '{\"event\":\"relay_status\",\"state\":\"ready\",\"public_url\":\"https://dead.relay.example\"}'\n/bin/sleep 0.6\necho '{\"event\":\"relay_status\",\"state\":\"failed\",\"failure\":\"terminal\"}'\n/bin/sleep 10\n",
    )
    .unwrap();
    std::fs::set_permissions(&fake, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
    let _link = CwdPortalLink::to(&fake);

    let state = test_state();
    {
        let mut settings = state.settings.read().await.clone();
        settings.portal_enabled = true;
        settings.relay_url = "https://relay.example".into();
        settings.portal_name = "companion".into();
        *state.settings.write().await = settings.validate().unwrap();
    }
    start_portal_if_enabled(&state).await.expect("first ready URL is published");
    assert_eq!(state.settings.read().await.portal_url, "https://dead.relay.example");

    {
        let router = local_router(state.clone());
        let (status, body) = call(&router, get("/api/settings", Some(CONSOLE_ORIGIN), None)).await;
        assert_eq!(status, StatusCode::OK, "{body}");
        let value: Value = serde_json::from_str(&body).unwrap();
        assert_eq!(value["portalStatus"]["running"], true, "a late-opened page sees the live portal status: {body}");
        assert_eq!(value["portalStatus"]["url"], "https://dead.relay.example");
    }

    let deadline = tokio::time::Instant::now() + Duration::from_secs(3);
    loop {
        let settings = state.settings.read().await.clone();
        if settings.portal_url.is_empty() && settings.public_url.is_empty() {
            break;
        }
        if tokio::time::Instant::now() >= deadline {
            panic!("the dead URL stayed announced: portal_url={:?} public_url={:?}", settings.portal_url, settings.public_url);
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }

    state.portal.write().await.stop().await.expect("stop the supervisor");
    let _ = std::fs::remove_dir_all(&tmp);
    let _ = std::fs::remove_dir_all(&state.data_dir);
}

#[tokio::test]
async fn portal_manager_stop_when_not_running_is_error() {
    let mut manager = PortalManager::new();
    assert!(matches!(manager.stop().await, Err(PortalError::NotRunning)));
    assert!(matches!(manager.start(1, "", "", std::path::Path::new("/nonexistent")).await, Err(PortalError::Spawn(_))));
}

/// The portal's reported URL becomes the Public address (the QR and invites read it), and the
/// child is given the daemon's own data directory for its identity.
#[tokio::test]
async fn portal_startup_publishes_the_discovered_url_as_the_public_address() {
    let (_serial, _path) = isolated_fake_binary();
    let work = scratch("startup");
    std::fs::create_dir_all(&work).unwrap();
    let args_file = work.join("argv.txt");

    let fake = work.join("portal");
    std::fs::write(
        &fake,
        format!(
            "#!/bin/sh\nprintf '%s\\n' \"$@\" > {args}\necho '{{\"event\":\"relay_status\",\"state\":\"ready\",\"public_url\":\"https://abc.relay.example\",\"alias_url\":\"https://companion.relay.example\"}}'\n/bin/sleep 10\n",
            args = args_file.display()
        ),
    )
    .unwrap();
    std::fs::set_permissions(&fake, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
    let _link = CwdPortalLink::to(&fake);

    let state = test_state();
    {
        let mut settings = state.settings.write().await;
        settings.portal_enabled = true;
        settings.relay_url = "https://relay.example".into();
        settings.portal_name = "companion".into();
    }

    let started = start_portal_if_enabled(&state).await;
    assert!(started.is_ok(), "the startup outcome must be visible to the caller: {started:?}");
    {
        let settings = state.settings.read().await;
        assert_eq!(settings.portal_url, "https://companion.relay.example");
        assert_eq!(settings.public_url, "https://companion.relay.example");
    }
    assert_eq!(public_url(&state).await, "https://companion.relay.example");

    // The device-surface allow-list accepts the portal's origin (that is how the phone's
    // browser passes the origin check at all).
    let origins = device_origins(&state).await;
    assert!(origins.contains(&"https://companion.relay.example".to_string()), "{origins:?}");

    let argv = std::fs::read_to_string(&args_file).unwrap_or_else(|error| panic!("no argv recorded: {error}"));
    let expected_identity = state.data_dir.join("portal").join("identity.json");
    assert!(
        argv.contains(&*expected_identity.to_string_lossy()),
        "the child must use the daemon's own data dir for its identity: {argv}"
    );
    assert!(argv.contains(&"--discovery=false"), "{argv}");

    stop_portal_and_clear(&state).await;
    {
        let settings = state.settings.read().await;
        assert!(settings.portal_url.is_empty());
        assert!(settings.public_url.is_empty(), "the portal had set the Public address, so turning it off clears it");
    }

    let _ = std::fs::remove_dir_all(&work);
    let _ = std::fs::remove_dir_all(&state.data_dir);
}

#[test]
fn settings_validate_checks_the_relay_url_and_name_and_normalises_origins() {
    let mut settings = Settings::default();
    assert!(settings.validate().is_ok());

    settings.portal_enabled = true;
    assert!(settings.validate().is_err(), "enabling without a relay URL must be refused");
    settings.relay_url = "relay.example".into();
    assert!(settings.validate().is_err(), "the relay URL needs a scheme");
    settings.relay_url = "https://relay.example/".into();
    assert!(settings.validate().is_ok());
    let valid = settings.validate().unwrap();
    assert_eq!(valid.relay_url, "https://relay.example", "the trailing slash is normalised away");

    for bad in ["-bad", "bad-", "has_underscore", "has space", &"a".repeat(64)] {
        settings.portal_name = bad.to_string();
        assert!(settings.validate().is_err(), "portal name must be a DNS label: {bad:?}");
    }
    settings.portal_name = "companion-1".into();
    assert!(settings.validate().is_ok());

    settings.allowed_origins = vec!["https://app.example/".into(), "not an origin".into()];
    assert!(settings.validate().is_err());
    settings.allowed_origins = vec!["https://app.example/".into(), "https://app.example".into(), "".into()];
    let valid = settings.validate().unwrap();
    assert_eq!(valid.allowed_origins, vec!["https://app.example".to_string()], "trimmed and deduplicated");
}

#[tokio::test]
async fn settings_roundtrip_preserves_portal_fields() {
    let tmp = scratch("roundtrip");
    std::fs::create_dir_all(&tmp).unwrap();
    let settings = Settings {
        portal_enabled: true,
        relay_url: "https://relay.example".into(),
        portal_name: "companion".into(),
        portal_url: "https://companion.relay.example".into(),
        allowed_origins: vec!["https://app.example".into()],
        ..Settings::default()
    };
    assert!(settings.validate().is_ok());

    let persisted = Persisted { settings: settings.clone(), devices: Vec::new(), session_device_grants: Default::default() };
    let _ = config::save(&tmp, &persisted).await;
    let loaded = config::load(&tmp).await;
    assert!(loaded.settings.portal_enabled);
    assert_eq!(loaded.settings.relay_url, "https://relay.example");
    assert_eq!(loaded.settings.portal_name, "companion");
    assert_eq!(loaded.settings.portal_url, "https://companion.relay.example");
    assert_eq!(loaded.settings.allowed_origins, vec!["https://app.example".to_string()]);

    let _ = std::fs::remove_dir_all(&tmp);
}

#[tokio::test]
async fn put_settings_persists_allowed_origins_and_the_portal_fields() {
    let state = test_state();
    let router = local_router(state.clone());

    let body = serde_json::json!({
        "allowedOrigins": ["https://app.example"],
        "relayUrl": "https://relay.example",
        "portalName": "companion",
    });
    let (status, _) = call(&router, put_json("/api/settings", Some(CONSOLE_ORIGIN), body)).await;
    assert_eq!(status, StatusCode::OK);

    let (_, body) = call(&router, get("/api/settings", Some(CONSOLE_ORIGIN), None)).await;
    let value: Value = serde_json::from_str(&body).unwrap();
    assert_eq!(value["settings"]["allowedOrigins"], serde_json::json!(["https://app.example"]));
    assert_eq!(value["settings"]["relayUrl"], "https://relay.example");
    assert_eq!(value["settings"]["portalName"], "companion");
    assert_eq!(value["settings"]["portalEnabled"], false);

    // A relay URL without scheme is refused with 400 and changes nothing.
    let (status, _) = call(&router, put_json("/api/settings", Some(CONSOLE_ORIGIN), serde_json::json!({"relayUrl": "relay.example"}))).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (_, body) = call(&router, get("/api/settings", Some(CONSOLE_ORIGIN), None)).await;
    let value: Value = serde_json::from_str(&body).unwrap();
    assert_eq!(value["settings"]["relayUrl"], "https://relay.example", "a refused change must not persist");
}

#[tokio::test]
async fn device_origins_take_the_settings_allowed_origins_as_well_as_the_environment() {
    let state = test_state();
    state.settings.write().await.allowed_origins = vec!["https://app.example/".into()];
    let origins = device_origins(&state).await;
    assert!(origins.contains(&"https://app.example".to_string()), "settings origins join the allow-list: {origins:?}");

    // Console origins stay as before: the settings list is for the device surface.
    let console = call(&local_router(state.clone()), get("/api/context", Some("https://app.example"), None)).await;
    assert_eq!(console.0, StatusCode::FORBIDDEN, "a device-surface origin must not open the console");
}

#[tokio::test]
async fn settings_carry_a_portal_pairing_qr_when_the_portal_reports_a_url() {
    let state = test_state();
    let router = local_router(state.clone());

    // Before the portal runs there is no portal QR.
    let (_status, body) = call(&router, get("/api/settings", Some(CONSOLE_ORIGIN), None)).await;
    let value: Value = serde_json::from_str(&body).unwrap();
    assert!(value["portalQrSvg"].is_null(), "no portal URL, no portal QR: {body}");

    {
        let mut settings = state.settings.write().await;
        settings.portal_url = "https://companion.relay.example".into();
        settings.public_url = "https://companion.relay.example".into();
    }

    let (_status, body) = call(&router, get("/api/settings", Some(CONSOLE_ORIGIN), None)).await;
    let value: Value = serde_json::from_str(&body).unwrap();
    let svg = value["portalQrSvg"].as_str().expect("portalQrSvg must be an SVG string once the portal reports a URL");
    assert!(svg.contains("<svg"), "{svg}");
    assert!(svg.contains("</svg>"));

    // Each settings read mints one more invite: the QR is a pairing QR, not just the address.
    let minted = state.pairings.read().await.len();
    let (_status, _) = call(&router, get("/api/settings", Some(CONSOLE_ORIGIN), None)).await;
    assert_eq!(state.pairings.read().await.len(), minted + 1);

    // The URL the QR encodes is a fresh invite on the portal's own HTTPS base — the base the
    // pairing URLs use — with no tailcat fragment.
    let settings = state.settings.read().await.clone();
    let (url, _) = fresh_pairing_qr(&state, &settings, None).await.unwrap();
    assert!(url.starts_with("https://companion.relay.example/pair?invite="), "{url}");
    assert!(!url.contains('#'), "the portal QR carries no tunnel fragment: {url}");

    // And the tailcat QR keeps working through the same helper (address set → QR, with fragment).
    state.tailcat.write().await.set_running_for_test("tc-abc123", 43722);
    let (_status, body) = call(&router, get("/api/settings", Some(CONSOLE_ORIGIN), None)).await;
    let value: Value = serde_json::from_str(&body).unwrap();
    assert!(value["tailcatQrSvg"].as_str().is_some_and(|svg| svg.contains("<svg")));
}
