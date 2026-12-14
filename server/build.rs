//! Tells Cargo when the embedded interface has changed.
//!
//! `assets.rs` embeds `web-dist/` with `#[derive(RustEmbed)]`, and Cargo knows nothing about
//! it: a derive reads files at compile time, and no `rerun-if-changed` is declared by the
//! macro. So `npm run ui:build` replaced the whole interface, `cargo build` reported
//! `Finished` without recompiling, and the daemon kept serving the previous bundle.
//!
//! That is how a six-day-old interface was served from a freshly built binary: nothing
//! failed, the page loaded, and it was not the page anyone had just built.
//!
//! `rerun-if-changed` on the directory alone is not enough. Cargo compares the mtime of the
//! path it is given, and a directory's mtime changes when an entry is added or removed -- not
//! when a file inside is rewritten in place, which is what a rebuild does to most files. So
//! every file is named.
//!
//! The cost is a build-script run that walks 140 files on every `cargo build`, which is
//! microseconds next to compiling one Rust file.

use std::path::Path;

fn main() {
    let root = Path::new("web-dist");
    println!("cargo:rerun-if-changed=web-dist");

    // The directory may not exist on a clean checkout, before anyone ran `npm run ui:build`.
    // That is not an error: `assets.rs` is the one that fails if it is missing at compile
    // time, and it says so with a message naming the folder.
    if !root.is_dir() {
        return;
    }

    let mut stack = vec![root.to_path_buf()];
    let mut named = 0usize;
    while let Some(directory) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&directory) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            match entry.file_type() {
                Ok(kind) if kind.is_dir() => stack.push(path),
                Ok(_) => {
                    if let Some(text) = path.to_str() {
                        println!("cargo:rerun-if-changed={text}");
                        named += 1;
                    }
                }
                Err(_) => {}
            }
        }
    }

    // Printed so a build that seems not to notice a UI change can be checked by looking at
    // the build output instead of guessing.
    println!("cargo:warning=web-dist: {named} files watched for changes");

    report_source_identity();
}

/// **Which source this binary came from, asked of the process instead of inferred.**
///
/// Twice tonight a deployment verified a `HEAD` while running a binary built from something else: the
/// checkout aborted on one machine, the script swallowed the error, and the daemon that answered `--version`
/// had no opinion about its own origin. `strings` can say what a binary *contains*; it cannot say where it
/// *came from*.
///
/// **A build script that panics when `git` is missing would trade that datum for a broken build** — a tarball,
/// a CI checkout without `.git`, a vendored source drop all fail to compile for a question nobody asked. So
/// every failure here is silent: no `cargo:rustc-env`, and `option_env!("GIT_COMMIT")` is `None` in
/// `main.rs`, which then prints the version alone.
///
/// **A dirty tree is marked, because it is the same class one level down:** a binary built over uncommitted
/// changes is not the commit it claims, and it would otherwise look identical to a clean one.
fn report_source_identity() {
    use std::process::Command;

    let read = |args: &[&str]| -> Option<String> {
        let output = Command::new("git").args(args).current_dir("..").output().ok()?;
        if !output.status.success() {
            return None;
        }
        let text = String::from_utf8(output.stdout).ok()?;
        let text = text.trim().to_string();
        Some(text)
    };

    let Some(sha) = read(&["rev-parse", "--short=8", "HEAD"]) else {
        // Not a repository, or no git: the build proceeds without the datum rather than not at all.
        return;
    };
    if sha.is_empty() || sha.len() != 8 || !sha.chars().all(|c| c.is_ascii_hexdigit()) {
        return;
    }
    // **Tracked changes only.** An untracked scratch file does not change what the commit contains, and
    // counting it would mark almost every working copy dirty -- a marker that is always on stops being a
    // marker and becomes noise the reader learns to skip.
    let dirty = read(&["status", "--porcelain", "--untracked-files=no"])
        .is_some_and(|status| !status.is_empty());
    println!("cargo:rustc-env=GIT_COMMIT={}{}", sha, if dirty { "+" } else { "" });
    // A new commit must re-run this script, or the binary keeps reporting the old one -- which is the
    // defect it exists to make impossible.
    // **`HEAD` is not enough, and that was measured on the very first commit.** In a normal checkout
    // `HEAD` holds `ref: refs/heads/<branch>` and does not change when a commit moves the branch -- so the
    // script did not re-run, and the binary kept reporting the previous commit with a `+` that was no
    // longer true: **the exact defect this datum exists to prevent, reproduced by its own trigger.**
    // The index and the reflog are what a commit and a checkout touch.
    println!("cargo:rerun-if-changed=../.git/HEAD");
    println!("cargo:rerun-if-changed=../.git/index");
    println!("cargo:rerun-if-changed=../.git/logs/HEAD");
}
