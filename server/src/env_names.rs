//! The daemon's environment variables, and the names they used to have.
//!
//! Everything was `GENTLE_COMPANION_*` while this presented itself under Pi's name. The extension is
//! `gentle-companion` in every sense, so the variables are `GENTLE_COMPANION_*` now. **The new
//! name wins; the old one is still read, with one warning on stderr**, so an installed systemd
//! unit or a shell profile keeps working until someone updates it.

use std::collections::HashSet;
use std::ffi::OsString;
use std::sync::{Mutex, OnceLock};

fn warn_once(legacy: &str, name: &str) {
    static WARNED: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    let warned = WARNED.get_or_init(|| Mutex::new(HashSet::new()));
    let mut guard = warned.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if guard.insert(legacy.to_string()) {
        eprintln!("gentle-companion-server: {legacy} is the old name; use {name} instead.");
    }
}

fn legacy_name(name: &str) -> Option<String> {
    name.strip_prefix("GENTLE_COMPANION_")
        .map(|rest| format!("PI_COMPANION_{rest}"))
}

/// `std::env::var` with the old `GENTLE_COMPANION_*` name as a fallback (one stderr warning).
pub fn var(name: &str) -> Result<String, std::env::VarError> {
    match std::env::var(name) {
        Ok(value) => Ok(value),
        Err(primary) => match legacy_name(name).map(|legacy| (std::env::var(&legacy), legacy)) {
            Some((Ok(value), legacy)) => {
                let legacy_now = legacy;
                warn_once(&legacy_now, name);
                Ok(value)
            }
            _ => Err(primary),
        },
    }
}

/// `std::env::var_os` with the same fallback.
pub fn var_os(name: &str) -> Option<OsString> {
    if let Some(value) = std::env::var_os(name) {
        return Some(value);
    }
    let legacy = legacy_name(name)?;
    let value = std::env::var_os(&legacy)?;
    warn_once(&legacy, name);
    Some(value)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The old name is still read, and the new one wins when both are set.
    #[test]
    fn the_old_variable_name_is_still_read_and_the_new_one_wins() {
        let _guard = crate::tests::EnvGuard::lock(&[
            "GENTLE_COMPANION_RENAME_PROBE",
            "PI_COMPANION_RENAME_PROBE",
        ]);
        unsafe {
            std::env::remove_var("GENTLE_COMPANION_RENAME_PROBE");
            std::env::remove_var("PI_COMPANION_RENAME_PROBE");
        }
        assert!(var("GENTLE_COMPANION_RENAME_PROBE").is_err());
        unsafe { std::env::set_var("PI_COMPANION_RENAME_PROBE", "old"); }
        assert_eq!(var("GENTLE_COMPANION_RENAME_PROBE").unwrap(), "old");
        assert_eq!(var_os("GENTLE_COMPANION_RENAME_PROBE").unwrap(), "old");
        unsafe { std::env::set_var("GENTLE_COMPANION_RENAME_PROBE", "new"); }
        assert_eq!(var("GENTLE_COMPANION_RENAME_PROBE").unwrap(), "new");
        unsafe {
            std::env::remove_var("GENTLE_COMPANION_RENAME_PROBE");
            std::env::remove_var("PI_COMPANION_RENAME_PROBE");
        }
    }
}
