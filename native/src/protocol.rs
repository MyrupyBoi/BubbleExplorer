use crate::util::Failure;
use crate::{clipboard, files, operations, shell_menu, shell_window, volumes};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, Write};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use windows::Win32::System::Com::{
    CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE,
};
use windows::Win32::System::Diagnostics::Debug::{
    SetErrorMode, SEM_FAILCRITICALERRORS, SEM_NOOPENFILEERRORBOX,
};
use windows::Win32::UI::HiDpi::{
    SetProcessDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
};

/// What a running command can use to report back.
pub struct Context {
    id: Value,
    flags: Arc<Flags>,
}

#[derive(Default)]
struct Flags {
    cancelled: AtomicBool,
    paused: AtomicBool,
}

impl Context {
    pub fn emit(&self, event: Value) {
        write_line(&json!({ "id": self.id, "event": event }));
    }

    pub fn is_cancelled(&self) -> bool {
        self.flags.cancelled.load(Ordering::Relaxed)
    }

    pub fn is_paused(&self) -> bool {
        self.flags.paused.load(Ordering::Relaxed)
    }

    /// Answers before the command has finished, for work that outlives the answer.
    pub fn answer(&self, data: Value) {
        write_line(&json!({ "id": self.id, "ok": true, "data": data }));
    }
}

fn write_line(value: &Value) {
    let mut line = value.to_string();
    line.push('\n');
    let mut out = std::io::stdout().lock();
    // A closed pipe means the app is gone, and then nobody needs the answer.
    let _ = out.write_all(line.as_bytes());
    let _ = out.flush();
}

/// `None` means the command already answered through `Context::answer`.
fn dispatch(cmd: &str, args: &Value, ctx: &Context) -> Result<Option<Value>, Failure> {
    let data = match cmd {
        "ping" => json!("pong"),
        "drives" => volumes::drives(),
        "eject" => volumes::eject(args)?,
        "format" => volumes::format(args)?,
        "volumeLabel" => volumes::set_label(args)?,
        "connectShare" => volumes::connect_share(args)?,
        "mapDrive" => volumes::map_drive(args)?,
        "disconnectDrive" => volumes::disconnect_drive(args)?,
        "shares" => volumes::shares(args)?,
        "computers" => volumes::computers()?,
        "list" => files::list(args)?,
        "attributes" => files::attributes(args)?,
        "setAttributes" => files::set_attributes(args)?,
        "copyFile" => files::copy_file(args, ctx)?,
        "lockers" => files::lockers(args)?,
        "details" => files::details(args)?,
        "userSid" => files::user_sid()?,
        "trash" => operations::trash(args, ctx)?,
        "emptyTrash" => operations::empty_trash(args)?,
        "fileOperation" => operations::with_windows_ui(args)?,
        "clipboardRead" => clipboard::read()?,
        "clipboardWrite" => clipboard::write(args)?,
        "clipboardClear" => clipboard::clear(args)?,
        "shellMenu" => {
            shell_menu::show(args, ctx)?;
            return Ok(None);
        }
        "verb" => {
            shell_menu::run_verb(args, ctx)?;
            return Ok(None);
        }
        "shellWindow" => shell_window::wait_for_selection(args, ctx)?,
        "shellProbe" => shell_window::probe(args)?,
        _ => return Err(Failure::new(format!("Unknown command: {cmd}"))),
    };
    Ok(Some(data))
}

fn handle(request: Value, flags: Arc<Flags>) {
    let id = request["id"].clone();
    let cmd = request["cmd"].as_str().unwrap_or_default().to_string();
    let ctx = Context { id: id.clone(), flags };
    let result = catch_unwind(AssertUnwindSafe(|| dispatch(&cmd, &request["args"], &ctx)))
        .unwrap_or_else(|_| Err(Failure::new("The Windows helper failed unexpectedly.")));
    match result {
        Ok(Some(data)) => ctx.answer(data),
        Ok(None) => {}
        Err(failure) => write_line(&json!({
            "id": id, "ok": false, "error": failure.message, "code": failure.code
        })),
    }
}

pub fn run() {
    unsafe {
        // "Insert a disk" boxes would block forever without a visible owner.
        SetErrorMode(SEM_FAILCRITICALERRORS | SEM_NOOPENFILEERRORBOX);
        let _ = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    }
    let running: Arc<Mutex<HashMap<String, Arc<Flags>>>> = Arc::default();
    let mut threads = Vec::new();

    for line in std::io::stdin().lock().lines() {
        let Ok(line) = line else { break };
        if line.trim().is_empty() {
            continue;
        }
        let Ok(request) = serde_json::from_str::<Value>(&line) else {
            write_line(&json!({ "id": null, "ok": false, "error": "Malformed request." }));
            continue;
        };
        if !request["cancel"].is_null() {
            if let Some(flags) = running.lock().unwrap().get(&request["cancel"].to_string()) {
                flags.cancelled.store(true, Ordering::Relaxed);
            }
            continue;
        }
        if !request["pause"].is_null() {
            if let Some(flags) = running.lock().unwrap().get(&request["pause"].to_string()) {
                flags.paused.store(request["paused"] == true, Ordering::Relaxed);
            }
            continue;
        }
        let key = request["id"].to_string();
        let flags = Arc::new(Flags::default());
        running.lock().unwrap().insert(key.clone(), flags.clone());
        let running = running.clone();
        threads.retain(|thread: &std::thread::JoinHandle<()>| !thread.is_finished());
        threads.push(std::thread::spawn(move || {
            // The shell needs a single-threaded apartment.
            let com = unsafe {
                CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE)
            };
            handle(request, flags);
            running.lock().unwrap().remove(&key);
            if com.is_ok() {
                unsafe { CoUninitialize() };
            }
        }));
    }
    for thread in threads {
        let _ = thread.join();
    }
}
