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
}
