//! Gives BubbleExplorer the Windows shell features that Electron can't reach.
//!
//! It reads one JSON request per line on stdin and answers on stdout:
//!   request   {"id": 1, "cmd": "drives", "args": {}}        cancel   {"cancel": 1}
//!   event     {"id": 1, "event": {...}}
//!   answer    {"id": 1, "ok": true, "data": ...}   or   {"id": 1, "ok": false, "error": "...", "code": 5}
//! When stdin closes, it finishes what is running and exits. Calls that load third-party shell
//! extensions get a process of their own, so a crash there can't affect anything else.
#![windows_subsystem = "windows"]

#[cfg(windows)]
mod clipboard;
#[cfg(windows)]
mod files;
#[cfg(windows)]
mod operations;
#[cfg(windows)]
mod protocol;
#[cfg(windows)]
mod shell_menu;
#[cfg(windows)]
mod shell_window;
#[cfg(windows)]
mod util;
#[cfg(windows)]
mod volumes;

#[cfg(windows)]
fn main() {
    util::expose_cloud_files();
    protocol::run();
}

#[cfg(not(windows))]
fn main() {
    eprintln!("bubble-helper only runs on Windows.");
    std::process::exit(1);
}
