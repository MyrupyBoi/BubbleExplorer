//! Shares file copies and cuts with other programs, in the formats File Explorer uses.
use crate::util::{text, texts, Failure, HiddenWindow, Outcome};
use serde_json::{json, Value};
use std::ffi::c_void;
use std::time::Duration;
use windows::core::{w, BOOL};
use windows::Win32::Foundation::{GlobalFree, HANDLE, HGLOBAL, POINT};
use windows::Win32::System::DataExchange::{
    CloseClipboard, EmptyClipboard, GetClipboardData, GetClipboardSequenceNumber,
    IsClipboardFormatAvailable, OpenClipboard, RegisterClipboardFormatW, SetClipboardData,
};
use windows::Win32::System::Memory::{GlobalAlloc, GlobalLock, GlobalSize, GlobalUnlock, GMEM_MOVEABLE};
use windows::Win32::System::Ole::{CF_DIB, CF_HDROP, DROPEFFECT_COPY, DROPEFFECT_LINK, DROPEFFECT_MOVE};
use windows::Win32::UI::Shell::{DragQueryFileW, DROPFILES, HDROP};

struct OpenedClipboard {
    _window: HiddenWindow,
}

impl OpenedClipboard {
    /// Another program may hold the clipboard for a moment, so this tries for about half a second.
    fn open() -> Outcome<Self> {
        let window = HiddenWindow::new(false)?;
        for attempt in 0..25 {
            if unsafe { OpenClipboard(Some(window.0)) }.is_ok() {
                return Ok(Self { _window: window });
            }
            if attempt < 24 {
                std::thread::sleep(Duration::from_millis(20));
            }
        }
        Err(Failure::new("Another program is using the clipboard. Try again."))
    }
}

impl Drop for OpenedClipboard {
    fn drop(&mut self) {
        unsafe {
            let _ = CloseClipboard();
        }
    }
}

fn drop_effect_format() -> u32 {
    unsafe { RegisterClipboardFormatW(w!("Preferred DropEffect")) }
}

fn read_paths() -> Vec<String> {
    unsafe {
        let Ok(handle) = GetClipboardData(CF_HDROP.0 as u32) else { return Vec::new() };
        let drop = HDROP(handle.0);
        let count = DragQueryFileW(drop, u32::MAX, None);
        (0..count)
            .map(|index| {
                let length = DragQueryFileW(drop, index, None) as usize;
                let mut buffer = vec![0u16; length + 1];
                let written = DragQueryFileW(drop, index, Some(&mut buffer)) as usize;
                String::from_utf16_lossy(&buffer[..written])
            })
            .collect()
    }
}

fn read_effect() -> u32 {
    unsafe {
        let Ok(handle) = GetClipboardData(drop_effect_format()) else { return DROPEFFECT_COPY.0 };
        let memory = HGLOBAL(handle.0);
        if GlobalSize(memory) < 4 {
            return DROPEFFECT_COPY.0;
        }
        let data = GlobalLock(memory) as *const u32;
        if data.is_null() {
            return DROPEFFECT_COPY.0;
        }
        let effect = data.read_unaligned();
        let _ = GlobalUnlock(memory);
        effect
    }
}

pub fn read() -> Outcome {
    let sequence = unsafe { GetClipboardSequenceNumber() };
    let has = |format: u32| unsafe { IsClipboardFormatAvailable(format) }.is_ok();
    if !has(CF_HDROP.0 as u32) {
        return Ok(json!({
            "sequence": sequence, "paths": [], "cut": false, "hasImage": has(CF_DIB.0 as u32)
        }));
    }
    let _clipboard = OpenedClipboard::open()?;
    let effect = read_effect();
    // Explorer offers "copy or link" for a copy and "move" alone for a cut.
    let cut = effect & DROPEFFECT_MOVE.0 != 0 && effect & DROPEFFECT_COPY.0 == 0;
    Ok(json!({ "sequence": sequence, "paths": read_paths(), "cut": cut, "hasImage": false }))
}

fn put(format: u32, bytes: &[u8]) -> Outcome<()> {
    unsafe {
        let memory = GlobalAlloc(GMEM_MOVEABLE, bytes.len())?;
        let target = GlobalLock(memory) as *mut u8;
        if target.is_null() {
            let _ = GlobalFree(Some(memory));
            return Err(Failure::last());
        }
        std::ptr::copy_nonoverlapping(bytes.as_ptr(), target, bytes.len());
        let _ = GlobalUnlock(memory);
        if let Err(err) = SetClipboardData(format, Some(HANDLE(memory.0 as *mut c_void))) {
            let _ = GlobalFree(Some(memory));
            return Err(err.into());
        }
        Ok(())
    }
}

fn file_list_bytes(paths: &[String]) -> Vec<u8> {
    let header = DROPFILES {
        pFiles: size_of::<DROPFILES>() as u32,
        pt: POINT::default(),
        fNC: BOOL(0),
        fWide: BOOL(1),
    };
    let header_bytes = unsafe {
        std::slice::from_raw_parts(&header as *const _ as *const u8, size_of::<DROPFILES>())
    };
    let mut bytes = header_bytes.to_vec();
    for path in paths {
        bytes.extend(path.encode_utf16().chain([0]).flat_map(u16::to_le_bytes));
    }
    bytes.extend([0, 0]);
    bytes
}

pub fn write(args: &Value) -> Outcome {
    let paths = texts(args, "paths")?;
    if paths.is_empty() {
        return Err(Failure::new("There is nothing to copy."));
    }
    let effect = match text(args, "mode")? {
        "cut" => DROPEFFECT_MOVE.0,
        _ => DROPEFFECT_COPY.0 | DROPEFFECT_LINK.0,
    };
    {
        let _clipboard = OpenedClipboard::open()?;
        unsafe { EmptyClipboard()? };
        put(CF_HDROP.0 as u32, &file_list_bytes(&paths))?;
        put(drop_effect_format(), &effect.to_le_bytes())?;
    }
    Ok(json!({ "sequence": unsafe { GetClipboardSequenceNumber() } }))
}

/// Empties the clipboard after a cut was pasted, unless something else has been copied since.
pub fn clear(args: &Value) -> Outcome {
    let expected = args["sequence"].as_u64();
    let _clipboard = OpenedClipboard::open()?;
    let current = unsafe { GetClipboardSequenceNumber() } as u64;
    if expected.is_some_and(|sequence| sequence != current) {
        return Ok(json!(false));
    }
    unsafe { EmptyClipboard()? };
    Ok(json!(true))
}
